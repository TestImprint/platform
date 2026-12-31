import assert from "node:assert/strict";
import { readHarCapture } from "../src/lib/security-har.ts";
import { createRunSecurityCollector } from "../src/lib/runner/security-coverage.ts";
import { compareReports } from "../src/lib/security-center.ts";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

const site = "https://testimprint.example.test";
const reports = "/api/quality/security-reports";
const runs = "/api/quality/security-runs";
const privateData = /private-fixture|secret-cookie|scopeKey|example\.test|\"headers\"|\"metrics\"/i;

await withHostedAuth("production", async ({ prisma }) => {
  Object.assign(process.env, { PUBLIC_APP_URL: site, RUN_QUEUE_WORKER_DISABLED: "1", HEALTH_TICK_DISABLED: "1" });
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { freezeFlowDefinition } = await import("../src/server/definitions.ts");

  async function account(name, team) {
    const { id: userId } = await prisma.user.create({ data: {
      name, email: name + "@example.test", emailVerified: new Date(), password: "", workspace: name,
    } });
    const workspaceId = team ?? (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role: team ? "viewer" : "owner" } });
    return { workspaceId, userId, token: await createSessionToken(userId, workspaceId) };
  }
  const owner = await account("owner");
  const viewer = await account("viewer", owner.workspaceId);
  const foreign = await account("foreign");
  async function request(path, { as = owner, method = "GET", body, status = 200 } = {}) {
    const response = await app.request(site + path, {
      method, body: JSON.stringify(body),
      headers: { Authorization: "Bearer " + as.token, Origin: site, "Content-Type": "application/json" },
    });
    const result = await response.json();
    assert.equal(response.status, status, method + " " + path + " returned " + response.status);
    assert.doesNotMatch(JSON.stringify(result), privateData);
    return result;
  }
  const submit = (body, status = 201, as = owner) => request(reports, { as, method: "POST", body, status });
  const threshold = vulnerabilityThreshold =>
    request("/api/quality/security-policy", { method: "PUT", body: { vulnerabilityThreshold } });

  const origin = "https://private-fixture.example.test";
  const response = (id, pass = false) => ({
    _resourceType: "fetch", request: { method: "GET", url: origin + "/checkout/" + id },
    response: { status: 200, headers: [
      { name: "Strict-Transport-Security", value: "max-age=300" },
      ...(pass ? [{ name: "X-Content-Type-Options", value: "nosniff" }] : []),
      { name: "Set-Cookie", value: "secret-cookie" },
      { name: "Cache-Control", value: "no-store" },
    ] },
  });
  const captureOf = entries => readHarCapture(JSON.stringify({ log: { version: "1.2", entries } }));
  const capture = captureOf([response(1), response(2)]);
  const report = await capture.assess(origin, "api");
  const har = { name: "Checkout", format: "har", commitSha: "DEADBEEF", report };
  const { checks } = report;
  await submit(har, 403, viewer);
  await submit({ ...har, status: "passed" }, 400);
  await submit({ ...har, threshold: "report" }, 400);
  for (const patch of [
    { profile: "web" }, { profile: "unknown" }, { scopeKey: "abc" }, { scopeVersion: 5 }, { status: "passed" },
    { headers: { cookie: "secret-cookie" } }, { checks: checks.slice(1) },
    { checks: [checks[0], checks[0], checks[2]] }, { checks: [{ ...checks[0], severity: "low" }, ...checks.slice(1)] },
    { checks: [{ ...checks[0], passed: 1, unavailable: 1 }, ...checks.slice(1)] },
    { apiResponses: 3 }, { documents: 1, apiResponses: 1 },
    { apiResponses: 0, checks: checks.map(row => ({ ...row, passed: 0, failed: 0 })) },
  ]) await submit({ ...har, report: { ...report, ...patch } }, 400);
  assert.deepEqual((await request(reports)).reports, []);

  // Two affected responses produce one finding. Only workspace policy decides whether it blocks.
  const first = await submit(har);
  assert.equal(first.status, "passed");
  assert.equal(first.commitSha, "deadbeef");
  assert.equal(first.total, 1);
  assert.equal(first.counts.moderate, 1);
  assert.equal(first.findings[0].failedResponses, 2);
  assert.equal(first.blocking, 0);
  assert.deepEqual(first.assessment, { profile: "api", documents: 0, apiResponses: 2, checkedRules: 3, passedRules: 2 });
  assert.notEqual(first.coverageKey, report.scopeKey);
  assert.match(first.coverageKey, /^[a-f0-9]{64}$/);
  assert.equal(first.harScopeVersion, 4);
  const unscoped = await submit({ ...har, report: { ...report, scopeKey: null } });
  assert.equal(unscoped.coverageKey, undefined);
  assert.equal(unscoped.total, first.total);
  for (const scopeVersion of [undefined, 2, 3]) {
    const oldCapture = await submit({ ...har, report: { ...report, scopeVersion } });
    assert.equal(oldCapture.coverageKey, undefined);
    assert.equal(oldCapture.harScopeVersion, undefined);
    assert.equal(oldCapture.total, first.total);
  }

  // Dropping the failing repetition cannot establish a resolution.
  const repeated = await captureOf([response(1), response(1, true)]).assess(origin, "api");
  const onePass = await captureOf([response(1, true)]).assess(origin, "api");
  const twoPasses = await captureOf([response(1, true), response(1, true)]).assess(origin, "api");
  const mixed = await submit({ ...har, report: repeated });
  assert.equal(mixed.findings[0].failedResponses, 1);
  for (const reduced of [onePass, { ...onePass, scopeKey: repeated.scopeKey }]) {
    const partial = await submit({ ...har, report: reduced });
    assert.notEqual(partial.coverageKey, mixed.coverageKey);
    assert(compareReports(partial, mixed).reason);
    assert(!compareReports(partial, mixed).items.some(row => row.change === "resolved"));
  }
  const corrected = await submit({ ...har, report: twoPasses });
  assert.deepEqual(compareReports(corrected, mixed).items.map(row => row.change), ["resolved"]);
  await threshold("moderate");
  const blocked = await submit(har);
  assert.equal(blocked.status, "failed");
  assert.equal(blocked.blocking, 1);
  assert.equal(blocked.coverageKey, first.coverageKey);
  assert.equal(blocked.findings[0].fingerprint, first.findings[0].fingerprint);
  const sensitive = await submit({ ...har, report: await capture.assess(origin, "sensitive") });
  assert.equal(sensitive.assessment.checkedRules, 4);
  assert.equal(sensitive.assessment.passedRules, 3);
  assert.notEqual(sensitive.coverageKey, blocked.coverageKey);
  const elsewhere = await submit(har, 201, foreign);
  assert.equal(elsewhere.status, "passed");
  assert.notEqual(elsewhere.coverageKey, blocked.coverageKey);
  assert.notEqual(elsewhere.findings[0].fingerprint, blocked.findings[0].fingerprint);
  await request(reports + "?report=" + blocked.id, { as: foreign, status: 404 });

  const { userId, workspaceId } = owner;
  const flow = await prisma.flow.create({ data: { workspaceId, userId, name: "Checkout flow", steps: "[]" } });
  await request("/api/quality/security-policy", {
    method: "PUT", body: { securityMode: "report", securityChecks: ["https", "nosniff"] },
  });
  const frozen = await freezeFlowDefinition(prisma, workspaceId, flow.id, userId);
  const observations = (apiPath, pass = false, reverse = false, request = { method: "GET", comparable: true }) => {
    const collector = createRunSecurityCollector({ securityMode: "report", securityChecks: ["https", "nosniff"] }, flow.id);
    const document = () => collector.observe("document", origin + "/private-fixture",
      { "x-content-type-options": "nosniff" }, { method: "GET", comparable: true });
    const api = () => collector.observe("api", origin + apiPath, pass ? {"x-content-type-options":"nosniff"} : {},
      { ...request, stepId: "step" });
    if (!reverse) document();
    if (apiPath) api();
    if (reverse) document();
    return collector.report();
  };
  const security = {
    ...observations(),
    mode: "report", status: "passed", documents: 1, apiResponses: 0,
    checks: [{ id: "https", passed: 1, failed: 0, unavailable: 0 }, { id: "nosniff", passed: 0, failed: 1, unavailable: 0 }],
  };
  const metrics = value => JSON.stringify({ security: value, private: "private-fixture" });
  const run = extra => prisma.run.create({ data: {
    workspaceId, userId, flowId: flow.id, status: "passed", qualityFinalizedAt: new Date(),
    targetUrl: origin + "/private-fixture", metrics: metrics(security), commitSha: "A123BCDEF",
    ...frozen, ...extra,
  } });
  const assessRun = runId => ({ name: "Recorded checkout", format: "run-checks", report: { runId } });
  const complete = await run({});
  const incomplete = await run({ metrics: metrics({ ...security, checks: [
    { id: "https", passed: 0, failed: 0, unavailable: 1 }, security.checks[1],
  ] }) });
  const recent = (await request(runs)).runs;
  assert.equal(recent.find(row => row.id === complete.id).eligible, true);
  assert.equal(recent.find(row => row.id === incomplete.id).eligible, false);
  assert.deepEqual((await request(runs, { as: foreign })).runs, []);
  await submit(assessRun(complete.id), 403, viewer);
  await submit(assessRun(complete.id), 400, foreign);
  await submit(assessRun("unknown"), 400);
  await submit(assessRun(incomplete.id), 400);
  const findRun = prisma.run.findFirst;
  try {
    prisma.run.findFirst = async () => { throw new Error("private-fixture database failure"); };
    const invalid = await submit({ ...assessRun(complete.id), commitSha: "cafe012" }, 400);
    assert.match(invalid.error, /commitSha.*recorded run/);
    assert.equal((await submit(assessRun(complete.id), 500)).error, "Internal server error");
  } finally {
    prisma.run.findFirst = findRun;
  }
  await submit({ ...assessRun(complete.id), report: { runId: complete.id, checks } }, 400);
  for (const extra of [
    { status: "failed" }, { qualityFinalizedAt: null }, { mobileTarget: "{}" }, { externalTestId: "external" },
    { metrics: "{}" }, { executionDefinition: null }, { targetUrl: "file:///private-fixture" },
    { metrics: metrics({ ...security, checks: security.checks.slice(0, 1) }) },
  ]) await submit(assessRun((await run(extra)).id), 400);

  const recorded = await submit(assessRun(complete.id));
  assert.equal(recorded.runScopeVersion, 4);
  assert.equal(recorded.commitSha, "a123bcdef");
  assert.equal(recorded.status, "failed", "Recompute the result from observations even when metrics claim a pass");
  assert.equal(recorded.findings[0].failedResponses, 1);
  assert.equal(recorded.blocking, 1);
  assert.deepEqual(recorded.assessment, { profile: "run", documents: 1, apiResponses: 0, checkedRules: 2, passedRules: 1 });
  const measured = async value => submit(assessRun((await run({ metrics: metrics(value) })).id));

  // One endpoint can serve different operations. Both sources must preserve
  // threshold decisions without claiming a later operation fixed the first.
  async function postedCapture(pass) {
    const entry = response(1, pass);
    entry.request = { url: origin + "/graphql", method: "POST",
      postData: { text: pass ? "private-fixture-catalog" : "private-fixture-orders" } };
    const summary = await captureOf([entry]).assess(origin, "api");
    assert.doesNotMatch(JSON.stringify(summary), /private-fixture/);
    return submit({ ...har, report: summary });
  }
  const postedRun = pass => measured(observations("/graphql", pass, false, { method: "POST", comparable: false }));
  const redirectedRun = pass => measured(observations("/result", pass, false, { method: "GET", comparable: false }));
  for (const assess of [postedCapture, postedRun, redirectedRun]) {
    const previous = await assess(false);
    const current = await assess(true);
    assert.equal(previous.blocking, 1);
    assert.equal(current.blocking, 0);
    assert.equal(previous.coverageKey, undefined);
    assert.equal(current.coverageKey, undefined);
    assert.equal(previous.findings[0].fingerprint, undefined);
    const comparison = compareReports(current, previous);
    assert(comparison.reason);
    assert.deepEqual(comparison.items, []);
  }
  assert.equal(observations("/graphql", true, false, { method: "POST" }).observedScope, undefined);

  await threshold("report");
  const replay = await submit(assessRun(complete.id));
  assert.equal(replay.status, "reported");
  assert.equal(replay.blocking, 0);
  assert.equal(replay.coverageKey, recorded.coverageKey);
  const changed = await run({ targetUrl: origin + "/different-path" });
  assert.notEqual((await submit(assessRun(changed.id))).coverageKey, recorded.coverageKey);
  const before = await measured(observations("/checkout"));
  const admin = await measured(observations("/checkout?view=admin&token=secret-cookie"));
  const customer = await measured(observations("/checkout?view=public", true));
  assert.equal(admin.coverageKey, undefined);
  assert.equal(customer.coverageKey, undefined);
  assert.equal(admin.total, 1);
  assert.equal(customer.total, 0);
  assert(compareReports(customer, admin).reason);
  assert(!compareReports(customer, admin).items.some(item => item.change === "resolved"));
  const queryTarget = await run({ targetUrl: origin + "/private-fixture?view=admin" });
  assert.equal((await submit(assessRun(queryTarget.id))).coverageKey, undefined);
  const skipped = await measured(observations());
  const switched = await measured(observations("/billing", true));
  const verified = await measured(observations("/checkout", true, true));
  for (const current of [skipped, switched]) {
    assert.notEqual(current.coverageKey, before.coverageKey);
    assert(compareReports(current, before).reason);
    assert(!compareReports(current, before).items.some(item => item.change === "resolved"));
  }
  assert.equal(verified.coverageKey, before.coverageKey);
  assert.equal(compareReports(verified, before).items[0].change, "resolved");
  const legacy = await measured({ ...security, observedScope: undefined });
  assert.equal(legacy.coverageKey, undefined);
  for (const scopeVersion of [undefined, 2, 3]) {
    const prior = await measured({ ...security, scopeVersion });
    assert.equal(prior.coverageKey, undefined);
    assert.equal(prior.total, recorded.total);
  }
  assert(compareReports(legacy, before).reason);
  assert(!JSON.stringify(before).includes("observedScope"));
  const rows = await prisma.labRecord.findMany({ where: { workspaceId, kind: "security-report" }, select: { data: true } });
  assert.equal(rows.length, 31);
  assert.doesNotMatch(JSON.stringify(rows), privateData);
  assert(!JSON.stringify(rows).includes(report.scopeKey));
  assert.equal((await request(reports + "?report=" + first.id, { as: viewer })).reports.find(row => row.id === first.id).status, "passed");

  // Legacy keys omit query variants, redirect history, request counts or body presence.
  for (const [saved, version, oldVersion] of [
    [first, "harScopeVersion", 1], [first, "harScopeVersion", 2], [first, "harScopeVersion", 3],
    [recorded, "runScopeVersion", 1], [recorded, "runScopeVersion", 2], [recorded, "runScopeVersion", 3],
  ]) {
    const original = await prisma.labRecord.findUniqueOrThrow({ where: { id: saved.id } });
    const old = { ...JSON.parse(original.data), [version]: oldVersion };
    assert(compareReports({ ...saved, [version]: oldVersion }, { ...saved, id: "prior" }).reason);
    await prisma.labRecord.update({ where: { id: saved.id }, data: { data: JSON.stringify(old) } });
    const restored = (await request(reports + "?report=" + saved.id)).reports.find(row => row.id === saved.id);
    assert.equal(restored.coverageKey, undefined);
    assert.equal(restored.total, saved.total);
    assert.equal(restored.status, saved.status);
  }
});
console.log("Security assessments passed HAR and run validation, policy thresholds, privacy, scope and workspace isolation.");
