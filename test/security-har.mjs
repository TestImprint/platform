import assert from "node:assert/strict";
import { readHarCapture } from "../src/lib/security-har.ts";
import { assessmentProfiles } from "../src/lib/security-assessment.ts";

const origin = "https://checkout.example.test";
const other = "http://shop.example.test:8900";
const har = entries => JSON.stringify({ log: { version: "1.2", entries } });
const field = (name, value) => ({ name, value });
const common = [
  field("X-Content-Type-Options", "nosniff"), field("strict-transport-security", "max-age=3600"),
  field("Set-Cookie", "secret-session=fixture"), field("Set-Cookie", "private-cookie=fixture"),
];
function entry(type, url, headers = common, mimeType = "", method = "GET") {
  return {
    _resourceType: type,
    request: { url, method, headers: [field("Authorization", "private-credential")] },
    response: { status: 200, headers, content: { mimeType, text: "private-body" } },
  };
}

const page = entry("document", origin + "/private-cart#private-id", [
  ...common, field("Content-Security-Policy", "default-src 'self'"), field("content-security-policy", "frame-ancestors 'none'"),
  field("referrer-policy", "no-referrer"), field("Cross-Origin-Opener-Policy", "same-origin"),
  field("Cache-Control", "private"), field("cache-control", "no-store"),
]);
const api = entry("xhr", origin + "/private-total");
const otherApi = entry("fetch", other + "/private-other", []);
const ignored = [
  entry("script", origin + "/app.js", [], "application/json"), entry("fetch", origin + "/logo.png", [], "image/png"),
  entry("image", origin + "/logo.png"), entry("document", "data:text/html,summary"),
  entry("document", "file:///local/private"), entry("preflight", origin + "/private-total"),
  { ...api, _error: "private-error" }, { ...api, response: { ...api.response, _failureText: "private-error" } },
  { ...page, response: { ...page.response, redirectURL: "/private-other" } },
  ...[0, -1, 101, 302, 304, 404, 503].map(status => ({ ...page, response: { ...page.response, status } })),
];
const capture = readHarCapture("\uFEFF" + har([page, api, ...ignored, otherApi]));
assert.deepEqual(capture.origins, [
  { origin, documents: 1, apiResponses: 1 }, { origin: other, documents: 0, apiResponses: 1 },
]);
assert.doesNotMatch(JSON.stringify(capture), /private-|secret-/);
const web = await capture.assess(origin, "web");
assert.deepEqual(Object.keys(web).sort(), ["apiResponses", "checks", "documents", "profile", "scopeKey", "scopeVersion"]);
assert.equal(web.scopeVersion, 3);
assert.equal(web.profile, "web");
assert.equal(web.documents, 1);
assert.equal(web.apiResponses, 1);
assert.match(web.scopeKey, /^[a-f0-9]{64}$/);
assert.deepEqual(web.checks.map(check => check.id), assessmentProfiles.web.checks);
assert(web.checks.every(check => check.failed === 0 && check.passed > 0));
const sensitive = await capture.assess(origin, "sensitive");
assert.equal(sensitive.scopeKey, web.scopeKey);
assert.deepEqual(sensitive.checks.find(check => check.id === "no-store"), { id: "no-store", passed: 1, failed: 1, unavailable: 0 });
const apiOnly = await capture.assess(origin, "api");
assert.deepEqual(apiOnly.checks.map(check => check.id), assessmentProfiles.api.checks);
assert.equal(apiOnly.documents, 0);
assert.equal(apiOnly.apiResponses, 1);
assert.notEqual(apiOnly.scopeKey, web.scopeKey);
const http = await capture.assess(other, "sensitive");
assert.equal(http.checks.find(check => check.id === "https").failed, 1);
assert.equal(http.documents, 0);
assert.doesNotMatch(JSON.stringify([web, sensitive, apiOnly, http]), /example\.test|secret-|private-|fixture|default-src/);
await assert.rejects(capture.assess(other, "web"), /page response/);
await assert.rejects(readHarCapture(har([page])).assess(origin, "api"), /API response/);
await assert.rejects(capture.assess("https://private-unknown.test", "web"), /Select an origin/);
await assert.rejects(capture.assess(origin, "__proto__"), /profile/);

// A query prevents comparison only for profiles that include its response.
for (const view of ["admin", "public"]) {
  const variant = entry("document", origin + "/private-cart?view=" + view + "&token=private-query");
  const captured = readHarCapture(har([variant, api]));
  const selected = await captured.assess(origin, "web");
  assert.equal(selected.scopeKey, null);
  assert.doesNotMatch(JSON.stringify(selected), /private-query|view=|token=/);
  assert.equal((await captured.assess(origin, "api")).scopeKey, apiOnly.scopeKey);
}
const redacted = entry("fetch", origin + "/private-total");
redacted.request.queryString = [{ name: "view", value: "private-query" }];
assert.equal((await readHarCapture(har([redacted])).assess(origin, "api")).scopeKey, null);

// Reordering and fragments do not change the request scope.
const changed = entry(undefined, origin + "/private-cart", [field("Content-Type", "text/html; charset=UTF-8")]);
const json = entry(undefined, origin + "/private-total#changed", [], "application/problem+json");
const reordered = readHarCapture(har([json, changed]));
assert.equal((await reordered.assess(origin, "web")).scopeKey, web.scopeKey);
assert.equal((await reordered.assess(origin, "api")).scopeKey, apiOnly.scopeKey);

// Repetitions belong to the individual request and selected profile.
const repeated = await readHarCapture(har([json, changed, json])).assess(origin, "web");
assert.notEqual(repeated.scopeKey, web.scopeKey);
assert.equal((await readHarCapture(har([page, api, api])).assess(origin, "web")).scopeKey, repeated.scopeKey);
assert.equal(repeated.apiResponses, 2);
assert.equal(repeated.checks.find(check => check.id === "nosniff").failed, 3);
const second = entry("fetch", origin + "/another");
const apiScope = async entries => (await readHarCapture(har(entries)).assess(origin, "api")).scopeKey;
assert.equal(await apiScope([page, page, api]), apiOnly.scopeKey);
assert.notEqual(await apiScope([api, api, second]), await apiScope([api, second, second]));
for (const [site, item] of [
  [origin, entry("fetch", origin + "/private-total", common, "", "POST")],
  [origin, entry("xhr", origin + "/another")],
  [origin, entry("document", origin + "/private-total")],
  [other, entry("xhr", other + "/private-total")],
]) {
  assert.notEqual((await readHarCapture(har([item])).assess(site, "sensitive")).scopeKey, apiOnly.scopeKey);
}

assert.throws(() => readHarCapture(har(ignored)), /No successful/);
assert.throws(() => readHarCapture(har(Array(20_001).fill({}))), /20,000/);
assert.throws(() => readHarCapture("é".repeat(16 * 1024 * 1024 + 1)), /32 MiB/);
for (const malformed of [
  "private-invalid-json", '{"log":{"version":"1.1","entries":[]}}', har([page, null]),
  har([page, entry("xhr", "https://private-invalid origin/")]),
  har([page, { ...api, response: { status: 200 } }]), har([page, { ...api, response: { status: "200" } }]),
  ...[
    [field("private- name", "ok")], [field("X-Example", "private-line\r\nother")], [field("x", 2)],
    [field("X-Content-Type-Options", "nosniff"), field("x-content-type-options", "private-conflict")],
    [field("Content-Type", "text/html"), field("Content-Type", "application/json")],
  ].map(fields => har([page, entry("fetch", origin + "/private-route", fields)])),
]) {
  assert.throws(() => readHarCapture(malformed), error => {
    assert.doesNotMatch(error.message, /private-|example\.test|secret-/);
    return true;
  });
}
console.log("Local HAR review passed profile, privacy, response scope, repeated header and input limit checks.");
