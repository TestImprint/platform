import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecurityCollector, securityForPolicy } from "../src/lib/security-policy.ts";
import { createRunSecurityCollector } from "../src/lib/runner/security-coverage.ts";
import { observeSecurityDocuments } from "../src/lib/runner/security-documents.ts";

const all = ["https", "nosniff", "csp", "referrer", "hsts", "framing", "coop", "no-store"];
const policy = { securityMode: "enforce", securityChecks: all };
const targetUrl = "https://fixture.example.test/never-store-this?token=fixture-private";
const compliant = {
  "x-content-type-options": "nosniff",
  "strict-transport-security": "max-age=300; includeSubDomains",
  "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": 'same-origin; report-to="fixture-private"',
  "cache-control": "private, no-store",
  "set-cookie": "session=fixture-private",
};
const check = (report, id) => report.checks.find(entry => entry.id === id);
assert.equal(createSecurityCollector({}), undefined);
assert.equal(createSecurityCollector({ ...policy, securityMode: "off" }), undefined);
assert.deepEqual(createSecurityCollector({ securityMode: "report" }).report().checks.map(row => row.id),
  ["https", "nosniff", "csp"], "strict response checks are opt-in");
const collector = createSecurityCollector(policy);
assert.equal(collector.report().status, "unavailable");
collector.observe("document", targetUrl, compliant);
collector.observe("api", targetUrl, compliant);
const passed = collector.report();
assert.equal(passed.status, "passed");
assert.equal(passed.documents, 1);
assert.equal(passed.apiResponses, 1);
assert.equal(check(passed, "nosniff").passed, 2);
assert.equal(check(passed, "csp").passed, 1);
assert.equal(check(passed, "referrer").passed, 1);
assert.equal(check(passed, "framing").passed, 1);
assert.equal(check(passed, "coop").passed, 1);
assert.equal(check(passed, "no-store").passed, 2);
assert.doesNotMatch(JSON.stringify(passed), /fixture|never-store|default-src|session|no-referrer|max-age|same-origin|private/);

function expectHeader(id, headers, expected, kind = "document") {
  const probe = createSecurityCollector({ securityMode: "report", securityChecks: [id] });
  probe.observe(kind, targetUrl, headers);
  assert.equal(probe.report().status, expected, id + " " + JSON.stringify(headers));
}
for (const headers of [
  { "X-Frame-Options": "deny" },
  { "X-Frame-Options": "SAMEORIGIN", "Content-Security-Policy": "default-src 'self'" },
  { "Content-Security-Policy": "default-src 'self'; FRAME-ANCESTORS 'self'; frame-ancestors *" },
  { "Content-Security-Policy": "frame-ancestors *, frame-ancestors 'none'" },
]) expectHeader("framing", headers, "passed");
for (const headers of [
  { "Content-Security-Policy-Report-Only": "frame-ancestors 'none'" },
  { "Content-Security-Policy": "default-src 'none'; frame-src 'none'" },
  { "Content-Security-Policy": "frame-ancestors 'self' https://example.test", "X-Frame-Options": "DENY" },
  { "Content-Security-Policy": "frame-ancestors *; frame-ancestors 'none'" },
  { "X-Frame-Options": "ALLOW-FROM https://example.test" },
]) expectHeader("framing", headers, "failed");
expectHeader("coop", { "Cross-Origin-Opener-Policy": "same-origin" }, "passed");
for (const value of ["unsafe-none", "same-origin-allow-popups", "same-origin, unsafe-none", "same-origin; invalid="]) {
  expectHeader("coop", { "Cross-Origin-Opener-Policy": value }, "failed");
}
expectHeader("coop", { "Cross-Origin-Opener-Policy-Report-Only": "same-origin" }, "failed");
for (const id of ["framing", "coop"]) expectHeader(id, compliant, "unavailable", "api");
expectHeader("no-store", { "Cache-Control": 'private="x-a,x-b", NO-STORE, max-age=0' }, "passed", "api");
for (const value of ["private, no-cache", "x-no-store", "no-store=true", 'private="a,no-store,b"', "must-understand, no-store"]) {
  expectHeader("no-store", { "Cache-Control": value }, "failed", "api");
}
const incomplete = createSecurityCollector(policy);
incomplete.unavailable("document");
assert.equal(incomplete.report().status, "unavailable");
const inapplicable = createSecurityCollector({ securityMode: "enforce", securityChecks: ["csp"] });
inapplicable.observe("api", targetUrl, compliant);
assert.equal(inapplicable.report().status, "unavailable", "an API-only run cannot verify document headers");
const bad = createSecurityCollector(policy);
bad.observe("document", targetUrl, {
  "x-content-type-options": "invalid", "strict-transport-security": "max-age=0",
  "content-security-policy-report-only": "default-src 'self'", "referrer-policy": " ",
});
const failed = bad.report();
assert.equal(failed.status, "failed");
for (const id of all.slice(1)) assert.equal(check(failed, id).failed, 1, id);
// The server uses the frozen controls and recomputes totals from known fields.
assert.deepEqual(securityForPolicy(policy, {
  ...failed, status: "passed", mode: "report", headers: compliant,
  checks: failed.checks.map(row => ({ ...row, url: targetUrl })),
}), failed);
for (const invalid of [
  { ...passed, checks: passed.checks.slice(1) },
  { ...passed, apiResponses: 70 },
  { ...passed, checks: passed.checks.map(() => passed.checks[0]) },
]) assert.equal(securityForPolicy(policy, invalid).status, "unavailable");

// A form or query can redirect to the same URL as an ordinary page navigation.
const navigation = (method, prior = null, path = "/page") => ({
  method: () => method, redirectedFrom: () => prior, postDataBuffer: () => null,
  isNavigationRequest: () => true, resourceType: () => "document",
  frame: () => ({ parentFrame: () => null }), url: () => "https://fixture.example.test" + path,
});
async function documentScope(request) {
  const context = new EventEmitter();
  const security = createRunSecurityCollector(policy, "fixture-flow");
  const finish = observeSecurityDocuments(context, security);
  context.emit("response", {
    request: () => request, url: request.url, status: () => 200, allHeaders: async () => compliant,
  });
  await finish();
  const report = security.report();
  assert.equal(report.documents, 1);
  assert.equal(report.status, "passed");
  assert.doesNotMatch(JSON.stringify(report), /fixture-private/);
  return report.observedScope;
}
assert.match(await documentScope(navigation("GET", navigation("GET"))), /^[0-9a-f]{64}$/);
const selection = navigation("GET", null, "/select?view=fixture-private");
for (const request of [
  navigation("POST"), navigation("GET", navigation("POST")),
  navigation("GET", selection),
  navigation("GET", navigation("GET", navigation("GET"), "/middle?view=fixture-private")),
  navigation("GET", navigation("GET", selection)),
  { ...navigation("GET"), postDataBuffer: () => Buffer.from("fixture-private") },
  { ...navigation("GET"), postDataBuffer: () => { throw new Error("Missing metadata"); } },
]) assert.equal(await documentScope(request), undefined);

const directory = await mkdtemp(join(tmpdir(), "testimprint-security-policy-"));
const database = join(directory, "test.db");
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, CHECKPOINT_DISABLE: "1",
  AUTH_SECRET: "temporary-policy-session-secret-for-tests",
  ENVIRONMENT_SECRET_KEY: "temporary-policy-encryption-key-for-tests",
  RUN_QUEUE_WORKER_DISABLED: "1", REDIS_URL: "",
});
let prisma;
const visits = [];
const fixture = createServer((req, res) => {
  visits.push(req.url);
  if (req.url === "/middle") res.writeHead(302, { Location: "/select?view=fixture-private" });
  else if (req.url.startsWith("/select?")) res.writeHead(303, { Location: "/data" });
  else if (req.url === "/start") res.writeHead(302, { Location: "/data" });
  else if (req.url === "/redirect") res.writeHead(303, { Location: "/data" });
  else res.writeHead(200, { ...compliant, "content-type": "application/json" });
  res.end("{}");
});
try {
  await writeFile(database, "");
  const migrations = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    env: process.env, encoding: "utf8",
  });
  assert.equal(migrations.status, 0, migrations.stderr || migrations.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { freezeFlowDefinition } = await import("../src/server/definitions.ts");
  const { getQualityVerdict } = await import("../src/server/quality-verdict.ts");
  const { createRunnerContext } = await import("../src/lib/runner/step-executor.ts");
  const { executeApiStep } = await import("../src/lib/runner/api-steps.ts");

  await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + fixture.address().port;
  const security = createSecurityCollector({ securityMode: "report", securityChecks: ["https", "nosniff"] });
  const context = createRunnerContext({ targetUrl: url, allowPrivateApi: true, security });
  await executeApiStep({ id: "read", action: "api", api: { method: "GET", url: "/start" } }, context);
  const observed = security.report();
  assert.deepEqual(visits, ["/start", "/data"], "check the normal response without extra traffic");
  assert.equal(observed.apiResponses, 1);
  assert.equal(observed.documents, 0);
  assert.equal(observed.status, "failed");
  assert.equal(check(observed, "https").failed, 1);
  assert.equal(check(observed, "nosniff").passed, 1);
  assert.doesNotMatch(JSON.stringify(observed), /127\.0\.0\.1|fixture-private|\/data/);

  async function recordedScope(method, path, operation) {
    const security = createRunSecurityCollector({ securityMode: "report" }, "fixture-flow");
    const execution = createRunnerContext({ targetUrl: url, allowPrivateApi: true, security });
    if (operation) execution.vars.operation = operation;
    const api = { method, url: path, body: operation ? '{"operation":"{{operation}}"}' : undefined };
    await executeApiStep({ id: "read", action: "api", api }, execution);
    const report = security.report();
    assert.equal(report.apiResponses, 1);
    assert.doesNotMatch(JSON.stringify(report), /fixture-private|operation/);
    return report.observedScope;
  }
  const redirected = await recordedScope("POST", "/redirect");
  assert.match(redirected, /^[0-9a-f]{64}$/);
  assert.equal(redirected, await recordedScope("GET", "/data"));
  assert.equal(redirected, await recordedScope("GET", "/start"));
  for (const path of ["/select?view=fixture-private", "/middle"]) {
    assert.equal(await recordedScope("GET", path), undefined, "A redirect must not hide a query");
  }
  const bodylessPost = await recordedScope("POST", "/data");
  assert.match(bodylessPost, /^[0-9a-f]{64}$/);
  assert.notEqual(redirected, bodylessPost);
  for (const operation of ["fixture-private-orders", "fixture-private-catalog"]) {
    assert.equal(await recordedScope("POST", "/data", operation), undefined);
    assert.equal(await recordedScope("POST", "/redirect", operation), undefined);
  }

  const user = name => prisma.user.create({ data: { email: name + "@policy.test", workspace: name, password: "" } });
  const owner = await user("owner"), editor = await user("editor");
  const team = slug => prisma.workspace.create({
    data: { name: slug, slug, ownerId: owner.id, members: { create: { userId: owner.id, role: "owner" } } },
  });
  const workspace = await team("contract"), other = await team("other");
  const workspaceId = workspace.id;
  const membership = await prisma.workspaceMember.create({ data: { userId: editor.id, workspaceId, role: "editor" } });
  const alice = await createSessionToken(owner.id, workspaceId);
  const bob = await createSessionToken(editor.id, workspaceId);
  const outside = await createSessionToken(owner.id, other.id);
  async function key(scope) {
    const token = "qvk_policy_test_" + scope;
    await prisma.apiKey.create({ data: {
      workspaceId, userId: owner.id, prefix: token.slice(0, 12), name: scope,
      tokenHash: hashOpaqueToken(token), scopes: JSON.stringify([scope]),
    } });
    return token;
  }
  async function call(token, body, expected = 200, path = "/api/quality/policy", method = body ? "PUT" : "GET") {
    const res = await app.request(path, {
      method, body: JSON.stringify(body),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    });
    const result = await res.json();
    assert.equal(res.status, expected, path + " " + JSON.stringify(result));
    return result;
  }
  assert.equal((await call(alice)).securityMode, "off");
  await call(bob, policy, 403);
  const writeKey = await key("write");
  await call(writeKey, policy, 403);
  for (const invalid of [{ securityMode: "other" }, { securityChecks: [] }, { securityChecks: ["other"] },
    { securityChecks: ["csp", "csp"] }, { securityChecks: "csp" }]) await call(alice, invalid, 400);
  assert.equal((await call(bob)).securityMode, "off");
  const permissions = enabled => prisma.workspaceMember.update({
    where: { id: membership.id }, data: { permissionOverrides: JSON.stringify({ "quality:manage": enabled }) },
  });
  await permissions(true);
  await call(bob, { securityMode: "report", securityChecks: ["https", "nosniff"] });
  await permissions(false);
  await call(bob, policy, 403);
  const flow = await prisma.flow.create({ data: {
    workspaceId, userId: owner.id, name: "Policy", source: "web", steps: "[]",
  } });
  const freeze = () => freezeFlowDefinition(prisma, workspaceId, flow.id, owner.id);
  const advisory = await freeze();
  const saved = await call(await key("admin"), policy);
  assert.deepEqual(saved.securityChecks, all);
  assert.equal(saved.securityMode, "enforce");
  const overview = await call(alice, undefined, 200, "/api/quality/overview");
  assert.deepEqual(overview.policy.securityChecks, all);
  assert.equal(overview.policy.securityMode, "enforce");
  assert.equal((await call(outside)).securityMode, "off");
  const frozen = await freeze();
  assert.deepEqual(JSON.parse(JSON.parse(frozen.executionDefinition).qualityPolicy.securityChecks), all);

  // A submission can publish CI evidence but cannot set its own severity gate.
  const reportsPath = "/api/quality/security-reports";
  const reports = token => call(token, undefined, 200, reportsPath);
  const submit = (token, body, expected = 201) => call(token, body, expected, reportsPath, "POST");
  const submission = {
    name: "Build dependencies", format: "npm-audit", commitSha: "abc0123",
    report: {
      auditReportVersion: 2,
      vulnerabilities: {
        "demo-lib": { name: "demo-lib", severity: "high", via: [], nodes: ["private-fixture-path"] },
        "demo-helper": { name: "demo-helper", severity: "moderate", via: [] },
      },
      metadata: { vulnerabilities: { critical: 0, high: 1, moderate: 1, low: 0, info: 0, total: 2 } },
    },
  };
  const sarif = {
    name: "CI review", format: "sarif",
    report: { version: "2.1.0", runs: [{
      tool: { driver: { name: "Fixture" } },
      results: [{ ruleId: "TEST-001", level: "error", message: { text: "private-fixture-message" } }],
    }] },
  };
  assert.equal((await reports(alice)).threshold, "high");
  await call(bob, { vulnerabilityThreshold: "report" }, 403);
  await call(alice, { vulnerabilityThreshold: "any" }, 400);
  await submit(await key("read"), submission, 403);
  for (const invalid of [{ report: {} }, { name: "" }, { commitSha: "not-a-sha" }, { threshold: "report" }]) {
    await submit(alice, { ...submission, ...invalid }, 400);
  }
  assert.deepEqual((await reports(bob)).reports, []);
  const initial = await submit(writeKey, submission);
  assert.equal(initial.commitSha, submission.commitSha);
  assert.equal(initial.total, 2);
  assert.equal(initial.counts.high, 1);
  assert.equal(initial.blocking, 1);
  assert.equal(initial.status, "failed");
  assert.equal(initial.threshold, "high");
  await prisma.workspaceMember.update({ where: { id: membership.id }, data: { permissionOverrides: '{"runs:execute":false}' } });
  await submit(bob, sarif, 403);
  await permissions(false);
  await call(alice, { vulnerabilityThreshold: "critical" });
  assert.equal((await submit(bob, submission)).status, "passed");
  await call(alice, { vulnerabilityThreshold: "report" });
  const review = await submit(bob, sarif);
  assert.equal(review.status, "reported");
  assert.equal(review.total, 1);
  const history = await reports(bob);
  assert.equal(history.threshold, "report");
  assert.equal(history.reports.length, 3);
  assert.equal(history.reports.find(report => report.id === initial.id).status, "failed");
  assert.equal(history.reports.find(report => report.id === initial.id).threshold, "high");
  const stored = await prisma.labRecord.findMany({
    where: { workspaceId, kind: "security-report" }, select: { data: true },
  });
  assert.equal(stored.length, history.reports.length);
  assert.doesNotMatch(JSON.stringify([initial, review, history, stored]), /private-fixture|auditReportVersion|"message"/);
  assert.deepEqual((await reports(outside)).reports, []);
  assert.equal((await reports(outside)).threshold, "high");
  assert.equal((await call(alice)).securityMode, "enforce", "changing severity keeps existing response controls");

  async function run(snapshot, report, extra = {}) {
    return prisma.run.create({ data: {
      ...snapshot, workspaceId, userId: owner.id, flowId: flow.id, targetUrl, status: "passed",
      qualityFinalizedAt: new Date(), metrics: JSON.stringify({ security: report }), ...extra,
    } });
  }
  const informational = await run(advisory, observed);
  assert.equal((await getQualityVerdict(workspaceId, informational.id)).status, "passed");
  const legacy = await run({}, undefined);
  assert.equal((await getQualityVerdict(workspaceId, legacy.id)).status, "passed", "a new gate does not change historical outcomes");
  for (const unsupported of [{ mobileTarget: "{}" }, { externalTestId: "fixture-external" }]) {
    const row = await run(frozen, undefined, unsupported);
    assert.equal((await getQualityVerdict(workspaceId, row.id)).status, "passed");
  }
  await call(alice, { securityMode: "off" });
  const blocked = await run(frozen, failed);
  const verdict = await getQualityVerdict(workspaceId, blocked.id);
  assert.equal(verdict.status, "failed");
  assert.deepEqual(verdict.reasons, ["security_policy_failed"]);
  assert.equal(await getQualityVerdict(other.id, blocked.id), null);
  await call(outside, undefined, 404, "/api/runs/" + blocked.id);
  const detail = await call(alice, undefined, 200, "/api/runs/" + blocked.id);
  assert.equal(detail.status, "passed", "the security verdict must preserve the functional result");
  assert.equal(detail.qualityVerdict.status, "failed");
  const list = "/api/quality/security-runs";
  const recent = await call(bob, undefined, 200, list);
  assert(recent.runs.some(row => row.id === blocked.id && row.flowName === flow.name && row.security.status === "failed"));
  assert.doesNotMatch(JSON.stringify(recent), /fixture-private|never-store-this/);
  assert.deepEqual((await call(outside, undefined, 200, list)).runs, []);
  for (const missing of [undefined, {}, incomplete.report()]) {
    const attempt = await run(frozen, missing);
    assert.deepEqual((await getQualityVerdict(workspaceId, attempt.id)).reasons, ["security_unavailable"]);
  }
  const retry = await run(frozen, passed, { retryOfId: blocked.id, attempt: 2 });
  const resolved = await getQualityVerdict(workspaceId, blocked.id);
  assert.equal(resolved.effectiveRunId, retry.id);
  assert.equal(resolved.status, "passed");
  console.log("Security policy permissions, report imports, snapshot privacy, API collection, retries and verdicts passed.");
} finally {
  if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
