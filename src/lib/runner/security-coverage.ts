import { createHash } from "node:crypto";
import { createSecurityCollector, RESPONSE_SCOPE_VERSION, type SecurityCollector } from "../security-policy";

// Match only the responses actually observed. Keep this in the runner so the
// browser-side HAR reader never needs Node APIs or access to test-run data.
export function createRunSecurityCollector(
  policy: Parameters<typeof createSecurityCollector>[0],
  flowId: string,
): SecurityCollector | undefined {
  const collector = createSecurityCollector(policy);
  if (!collector) return;
  const responses: string[] = [];
  let comparable = true;
  return {
    observe(kind, rawUrl, headers, request) {
      collector.observe(kind, rawUrl, headers);
      if (!comparable) return;
      // Require positive evidence of a bodyless request. An unknown body can
      // select a different operation even for the same flow, step and URL.
      if (responses.length >= 20_000 || !request?.method || request.bodyless !== true || !URL.canParse(rawUrl)) {
        comparable = false;
        return;
      }
      const url = new URL(rawUrl);
      // A query can select different data. Count the checks, but never retain
      // query values or treat two such responses as interchangeable.
      if (url.search || (url.protocol !== "https:" && url.protocol !== "http:")) {
        comparable = false;
        return;
      }
      // Omit credentials, query values, fragments, headers and bodies. Retain
      // only a digest for each observation until the final aggregate is built.
      responses.push(createHash("sha256").update(JSON.stringify([
        kind, request.method.toUpperCase(), request.stepId ?? null, url.origin, url.pathname,
      ])).digest("hex"));
    },
    unavailable(kind) {
      comparable = false;
      collector.unavailable(kind);
    },
    report() {
      const report = collector.report();
      if (!comparable || !responses.length || responses.length !== report.documents + report.apiResponses) return report;
      const observedScope = createHash("sha256")
        .update(JSON.stringify([`run-responses-v${RESPONSE_SCOPE_VERSION}`, flowId, responses.slice().sort()])).digest("hex");
      return { ...report, observedScope, scopeVersion: RESPONSE_SCOPE_VERSION };
    },
  };
}
