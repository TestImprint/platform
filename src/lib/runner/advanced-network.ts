import type { BrowserContext, Route } from "playwright";
import { isDeepStrictEqual } from "node:util";
import { jsonPathValue, interpolateRuntime } from "./api-steps";

export type MockResponse = { status?: number; headers?: Record<string, string>; body?: unknown; bodyBase64?: string; delayMs?: number };
export type NetworkMock = MockResponse & { id?: string; url: string; method?: string; operationName?: string; responses?: MockResponse[]; repeatLast?: boolean; expectedCount?: number; requestAssertions?: { headers?: Record<string, string>; bodyContains?: string; json?: Array<{ path: string; equals: unknown }> } };
export type NetworkMockController = { attach(context: BrowserContext): Promise<void>; count(id: string): number; assertAll(): void };
const MAX_BODY = 1024 * 1024;
const forbiddenHeader = /^(content-length|transfer-encoding|connection|proxy-authorization|proxy-authenticate|set-cookie|authorization|cookie)$/i;
const sensitive = /token|secret|password|credential|session|api[-_]?key|signature|authorization|cookie/i;
function responseBounds(response: MockResponse) {
  if (!response || typeof response !== "object" || Array.isArray(response)) throw new Error("Mock responses must be objects.");
  if (response.status !== undefined && (!Number.isInteger(response.status) || response.status < 100 || response.status > 599)) throw new Error("Invalid mock HTTP status.");
  if (response.delayMs !== undefined && (!Number.isInteger(response.delayMs) || response.delayMs < 0 || response.delayMs > 10000)) throw new Error("Mock delays are limited to 10000ms.");
  if (response.bodyBase64 !== undefined && (typeof response.bodyBase64 !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(response.bodyBase64) || Buffer.from(response.bodyBase64, "base64").length > MAX_BODY)) throw new Error("Mock binary body exceeds 1MB or is invalid base64.");
  if (response.body !== undefined && Buffer.byteLength(typeof response.body === "string" ? response.body : JSON.stringify(response.body)) > MAX_BODY) throw new Error("Mock body exceeds 1MB.");
  if (response.headers && (typeof response.headers !== "object" || Array.isArray(response.headers) || Object.keys(response.headers).length > 50)) throw new Error("Invalid mock headers.");
  for (const [key, value] of Object.entries(response.headers || {})) if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(key) || typeof value !== "string" || /[\r\n]/.test(value) || value.length > 8192) throw new Error("Invalid mock header.");
}
export function validateNetworkMocks(mocks: NetworkMock[]): void {
  if (!Array.isArray(mocks) || mocks.length > 100) throw new Error("At most 100 network mocks are supported.");
  const ids = new Set<string>();
  for (const [index, mock] of mocks.entries()) {
    if (!mock || typeof mock.url !== "string" || !mock.url || mock.url.length > 8192 || mock.method && !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(mock.method) || mock.operationName && (typeof mock.operationName !== "string" || mock.operationName.length > 200)) throw new Error("Invalid network mock matcher.");
    const id = mock.id || `mock-${index + 1}`;
    if (!/^[A-Za-z][\w.-]{0,63}$/.test(id) || ids.has(id)) throw new Error("Network mock IDs must be safe and unique."); ids.add(id);
    if (mock.expectedCount !== undefined && (!Number.isInteger(mock.expectedCount) || mock.expectedCount < 0 || mock.expectedCount > 100000)) throw new Error("Mock request count must be between 0 and 100000.");
    if (mock.requestAssertions) {
      if (!Number.isInteger(mock.expectedCount) || !mock.expectedCount) throw new Error("Request assertions require a positive expectedCount so missing requests cannot pass.");
      const assertions = mock.requestAssertions;
      if (!assertions || typeof assertions !== "object" || Array.isArray(assertions) || assertions.bodyContains !== undefined && (typeof assertions.bodyContains !== "string" || assertions.bodyContains.length > 20000) || assertions.headers && (typeof assertions.headers !== "object" || Array.isArray(assertions.headers) || Object.keys(assertions.headers).length > 50 || Object.entries(assertions.headers).some(([name, value]) => typeof value !== "string" || value.length > 8192 || /[\r\n]/.test(name + value))) || assertions.json && (!Array.isArray(assertions.json) || assertions.json.length > 50)) throw new Error("Invalid request assertions.");
      for (const check of assertions.json || []) { if (!check || typeof check.path !== "string" || check.path.length > 512 || JSON.stringify(check.equals)?.length > 20000) throw new Error("Invalid request JSON assertion."); jsonPathValue({}, check.path); }
    }
    if (mock.responses && (!Array.isArray(mock.responses) || !mock.responses.length || mock.responses.length > 100)) throw new Error("Response sequences need 1–100 responses.");
    for (const response of mock.responses || [mock]) responseBounds(response);
  }
}
function matcher(pattern: string): RegExp {
  // Use Playwright-compatible * / ** URL globs; no user-provided regular expressions.
  let result = "";
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === "*") { if (pattern[index + 1] === "*") { result += ".*"; index++; } else result += "[^/]*"; }
    else result += char.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
  }
  return new RegExp(`^${result}$`);
}
export function createNetworkMockController(mocks: NetworkMock[]): NetworkMockController {
  validateNetworkMocks(mocks);
  const states = mocks.map((mock, index) => ({ mock: structuredClone(mock), id: mock.id || `mock-${index + 1}`, match: matcher(mock.url), count: 0 }));
  const errors: string[] = [];
  const attached = new WeakSet<BrowserContext>();
  const handle = async (route: Route) => {
    const request = route.request();
    const state = states.find(({ mock, match }) => {
      if (!match.test(request.url()) || mock.method && request.method() !== mock.method.toUpperCase()) return false;
      if (!mock.operationName) return true;
      try { return request.postDataJSON()?.operationName === mock.operationName; } catch { return false; }
    });
    if (!state) { await route.continue(); return; }
    const ordinal = state.count++;
    const { mock } = state;
    if (mock.requestAssertions) {
      const checks = mock.requestAssertions; let matches = true;
      for (const [name, expected] of Object.entries(checks.headers || {})) if (request.headers()[name.toLowerCase()] !== expected) matches = false;
      if (checks.bodyContains !== undefined && !request.postData()?.includes(checks.bodyContains)) matches = false;
      for (const check of checks.json || []) { try { if (!isDeepStrictEqual(jsonPathValue(request.postDataJSON(), check.path), check.equals)) matches = false; } catch { matches = false; } }
      if (!matches) { errors.push(`Mock ${state.id} request payload/header assertion failed.`); await route.abort("failed"); return; }
    }
    const response = mock.responses ? mock.responses[Math.min(ordinal, mock.responses.length - 1)] : mock;
    if (mock.responses && ordinal >= mock.responses.length && !mock.repeatLast) {
      errors.push(`Mock ${state.id} response sequence exhausted at request ${ordinal + 1}.`);
      await route.abort("failed"); return;
    }
    if (response.delayMs) await new Promise((resolve) => setTimeout(resolve, response.delayMs));
    const headers = Object.fromEntries(Object.entries(response.headers || {}).filter(([key]) => !/^(content-length|transfer-encoding|connection)$/i.test(key)));
    await route.fulfill({ status: response.status ?? 200, headers, contentType: headers["content-type"] ?? "application/json", body: response.bodyBase64 !== undefined ? Buffer.from(response.bodyBase64, "base64") : typeof response.body === "string" ? response.body : JSON.stringify(response.body ?? {}) });
  };
  return {
    async attach(context) { if (!attached.has(context) && states.length) { await context.route("**/*", handle); attached.add(context); } },
    count(id) { const state = states.find((item) => item.id === id); if (!state) throw new Error(`Unknown mock ID: ${id}`); return state.count; },
    assertAll() { const failures = [...errors, ...states.filter(({ mock, count }) => mock.expectedCount !== undefined && count !== mock.expectedCount).map(({ id, mock, count }) => `Mock ${id}: expected ${mock.expectedCount} requests, received ${count}.`)]; if (failures.length) throw new Error(failures.join(" ")); },
  };
}

/** Import embedded HAR bodies only. Credentials and sensitive URLs require explicit editing. */
export function importHarMocks(raw: unknown): NetworkMock[] {
  if (!raw || typeof raw !== "object" || Buffer.byteLength(JSON.stringify(raw)) > 12 * 1024 * 1024) throw new Error("HAR must be a JSON object up to 12MB.");
  const entries = (raw as { log?: { entries?: unknown[] } }).log?.entries;
  if (!Array.isArray(entries) || !entries.length || entries.length > 1000) throw new Error("HAR requires 1–1000 entries.");
  const groups = new Map<string, NetworkMock>();
  for (const entry of entries) {
    const item = entry as { request?: { method?: string; url?: string }; response?: { status?: number; headers?: Array<{ name: string; value: string }>; content?: { text?: string; encoding?: string; mimeType?: string; _file?: string } } };
    if (!item.request?.url || !item.request.method || !item.response) throw new Error("HAR request/response entry is missing.");
    const url = new URL(item.request.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || [...url.searchParams.keys()].some((key) => sensitive.test(key))) throw new Error("Remove credentials and sensitive query parameters from HAR URLs before importing.");
    const content = item.response.content;
    if (content?._file || content?.encoding && content.encoding !== "base64") throw new Error("HAR import supports embedded text/base64 content only, without external files.");
    const headers = Object.fromEntries((item.response.headers || []).filter(({ name }) => !forbiddenHeader.test(name) && !sensitive.test(name)).map(({ name, value }) => [name.toLowerCase(), value]));
    if (content?.mimeType && !headers["content-type"]) headers["content-type"] = content.mimeType;
    const rawBody = content?.encoding === "base64" ? Buffer.from(content.text || "", "base64").toString("utf8") : content?.text || "";
    let parsedBody: unknown; try { parsedBody = JSON.parse(rawBody); } catch { /* Text/binary bodies do not have JSON keys. */ }
    const hasCredentials = (body: unknown, depth = 0): boolean => depth < 20 && !!body && typeof body === "object" && Object.entries(body).some(([key, value]) => sensitive.test(key) && typeof value === "string" && value !== "[REDACTED]" && !!value || hasCredentials(value, depth + 1));
    if (hasCredentials(parsedBody) || /(?:password|access[_-]?token|refresh[_-]?token|authorization|api[_-]?key)\s*[=:]\s*["']?(?!\[REDACTED\])[^\s<>"',}]+/i.test(rawBody)) throw new Error("Remove credentials from HAR response bodies before importing.");
    const response: MockResponse = { status: item.response.status, headers, ...(content?.encoding === "base64" ? { bodyBase64: content.text || "" } : { body: content?.text || "" }) };
    const key = `${item.request.method.toUpperCase()} ${url.toString()}`;
    let group = groups.get(key);
    if (!group) { group = { id: `har-${groups.size + 1}`, method: item.request.method.toUpperCase(), url: url.toString(), responses: [], expectedCount: 0 }; groups.set(key, group); }
    group.responses!.push(response); group.expectedCount!++;
  }
  const result = [...groups.values()]; validateNetworkMocks(result); return result;
}

export function resolveNetworkMockVariables(mocks: NetworkMock[], variables: Record<string, string>): NetworkMock[] {
  const replace = (item: unknown): unknown => typeof item === "string" ? interpolateRuntime(item, variables) : Array.isArray(item) ? item.map(replace) : item && typeof item === "object" ? Object.fromEntries(Object.entries(item).map(([key, child]) => [key, replace(child)])) : item;
  return replace(mocks) as NetworkMock[];
}
