import type { BrowserContext, Request, Response } from "playwright";
import type { SecurityCollector } from "../security-policy";

// A form submission can redirect to a GET. Withhold comparisons for the
// entire navigation if any hop could have carried data, even if redacted.
function bodylessNavigation(request: Request) {
  try {
    for (let hop: Request | null = request; hop; hop = hop.redirectedFrom()) {
      if (!["GET", "HEAD"].includes(hop.method()) || hop.postDataBuffer() !== null) return false;
    }
    return true;
  } catch {
    // Missing request metadata does not invalidate the response checks.
    return false;
  }
}

// Observe only responses produced by normal top-level navigations. Keep
// Playwright objects out of the report, including on a failed header read.
export function observeSecurityDocuments(context: BrowserContext, security: SecurityCollector) {
  const pending = new Set<Promise<void>>();
  const answered = new WeakSet<Request>();
  let stopped = false;

  function isDocument(request: Request) {
    if (request.resourceType() !== "document" || !request.isNavigationRequest() ||
        !/^https?:\/\//i.test(request.url())) return false;
    try {
      return request.frame().parentFrame() === null;
    } catch {
      // A popup may disappear before its frame becomes available.
      security.unavailable("document");
      return false;
    }
  }

  function onFailed(request: Request) {
    if (!answered.has(request) && isDocument(request)) security.unavailable("document");
  }

  function onResponse(response: Response) {
    const request = response.request();
    if (!isDocument(request)) return;
    answered.add(request);
    if ([301, 302, 303, 307, 308].includes(response.status())) return;
    if (pending.size >= 32) {
      security.unavailable("document");
      return;
    }
    // headers() can omit security headers. allHeaders() reads the intercepted
    // response without replaying the request.
    const read = response.allHeaders().then(headers => {
      if (!stopped) security.observe("document", response.url(), headers, {
        method: request.method(), bodyless: bodylessNavigation(request),
      });
    }).catch(() => {
      if (!stopped) security.unavailable("document");
    }).finally(() => pending.delete(read));
    pending.add(read);
  }

  context.on("response", onResponse);
  context.on("requestfailed", onFailed);
  return async () => {
    context.off("response", onResponse);
    context.off("requestfailed", onFailed);
    if (!pending.size) return;
    // Do not let a disconnected remote browser hold up run finalization.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(pending),
      new Promise<void>(resolve => { timeout = setTimeout(resolve, 2000); }),
    ]);
    clearTimeout(timeout);
    stopped = true;
    for (const _ of pending) security.unavailable("document");
    pending.clear();
  };
}
