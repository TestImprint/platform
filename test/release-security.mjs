import assert from "node:assert/strict";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

// Disposable migrated SQLite and real routes; all reports use synthetic data.
await withHostedAuth("test", async ({ prisma }) => {
  const { releaseRoutes, testPlanRoutes } = await import("../src/server/routes/releases.ts");
  const { qualityRoutes } = await import("../src/server/routes/quality.ts");
  const { createDesktopToken, createSessionToken } = await import("../src/server/auth.ts");
  const app = new Hono().route("/api/releases", releaseRoutes)
    .route("/api/test-plans", testPlanRoutes).route("/api/quality", qualityRoutes);
  app.onError((error, c) => {
    if (!(error instanceof HTTPException)) throw error;
    return c.json({ error: error.message }, error.status);
  });

  const member = name => prisma.user.create({ data: {
    email: name + "@security-release.example", password: "", workspace: name, emailVerified: new Date(),
  } });
  const owner = await member("owner"), editor = await member("editor");
  const team = slug => prisma.workspace.create({ data: {
    slug, name: slug, ownerId: owner.id, members: { create: { userId: owner.id, role: "owner" } },
  } });
  const { id: workspaceId } = await team("security");
  const other = await team("other");
  await prisma.workspaceMember.create({ data: { workspaceId, userId: editor.id, role: "editor" } });
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const ci = "qvk_disposable_release_fixture";
  await prisma.apiKey.create({ data: {
    workspaceId, userId: owner.id, prefix: ci.slice(0, 12), name: "CI",
    tokenHash: hashOpaqueToken(ci), scopes: JSON.stringify(["write"]),
  } });
  const token = await createSessionToken(owner.id, workspaceId);
  const limited = await createSessionToken(editor.id, workspaceId);
  const outsider = await createSessionToken(owner.id, other.id);
  async function call(path, method, body, status = 200, identity = token) {
    const response = await app.request("/api/" + path, {
      method, headers: { Authorization: "Bearer " + identity, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json();
    assert.equal(response.status, status, method + " " + path + " " + JSON.stringify(data));
    return data;
  }

  const { id } = await call("releases", "POST", { name: "Candidate" }, 201);
  const path = "releases/" + id;
  const patch = (body, status, identity) => call(path, "PATCH", body, status, identity);
  const approve = status => patch({ status: "released" }, status);
  const get = () => call(path, "GET");
  const test = await prisma.testCase.create({ data: {
    workspaceId, userId: owner.id, title: "Example", status: "active",
    steps: { create: [{ position: 0, instruction: "Review", expectedResult: "OK" }] },
  } });
  const plan = await call("test-plans", "POST", { name: "Manual", testCaseIds: [test.id], releaseId: id }, 201);
  const casePath = "test-plans/" + plan.id + "/cases/" + plan.cases[0].id;
  const pass = () => call(casePath, "PATCH", { status: "passed", stepResults: [{ index: 0, status: "passed" }] });
  await pass();
  const initial = await get();
  assert.equal(initial.securityGate, null);
  assert.equal(initial.readiness.ready, true);

  const commitSha = "ab01ef2324321";
  const gate = reportId => ({ securityGate: { commitSha: commitSha.toUpperCase(), reportId } });
  const submit = (results, commit = commitSha, identity) => call("quality/security-reports", "POST", {
    name: "CI", format: "sarif", commitSha: commit,
    report: { version: "2.1.0", runs: [{ tool: { driver: { name: "Fixture" } }, automationDetails: { id: "ci/" }, results }] },
  }, 201, identity);
  const failed = await submit([{ ruleId: "TEST-01", level: "error", message: { text: "private fixture" } }]);
  const passed = await submit([], commitSha, ci);
  const wrong = await submit([], commitSha.slice(0, 8));
  const foreign = await submit([], commitSha, outsider);
  const unrelated = await prisma.labRecord.create({ data: {
    workspaceId, kind: "other", name: "Other", status: "passed", data: JSON.stringify(passed),
  } });
  // Even a key issued by the workspace owner can only submit evidence.
  await patch(gate(null), 403, limited);
  await patch(gate(passed.id), 403, ci);
  const recorder = await createDesktopToken(owner.id, workspaceId);
  await patch(gate(passed.id), 401, recorder);
  const hostedMode = process.env.TESTIMPRINT_DEPLOYMENT_MODE;
  try {
    process.env.TESTIMPRINT_DEPLOYMENT_MODE = "self-hosted";
    await patch(gate(passed.id), 403, recorder);
    await patch({ status: "released" }, 403, recorder);
  } finally {
    process.env.TESTIMPRINT_DEPLOYMENT_MODE = hostedMode;
  }
  await patch({ status: "released" }, 403, ci);
  await patch({ securityCommitSha: commitSha }, 400);
  await patch({ securityGate: { commitSha: "bad", reportId: null } }, 400);
  const draft = await call("releases", "POST", { name: "Empty" }, 201);
  const draftPath = "releases/" + draft.id;
  await call(draftPath, "PATCH", gate(null));
  await call(draftPath, "DELETE", undefined, 409);
  await call(draftPath, "PATCH", { securityGate: null });
  await call(draftPath, "DELETE", undefined, 204);
  const pending = await patch(gate(null));
  assert.equal(pending.securityGate.status, "missing");
  assert.equal(pending.readiness.ready, false);
  await approve(409);
  await patch({ securityGate: null }, 403, limited);
  await patch({ securityGate: null }, 403, ci);
  await patch({ securityGate: null, status: "released" }, 400);
  for (const invalid of [wrong.id, foreign.id, unrelated.id, "missing"]) await patch(gate(invalid), 400);
  assert.equal((await get()).securityGate.reportId, null);
  const blocked = await patch({ ...gate(failed.id), expectedUpdatedAt: pending.updatedAt });
  await patch({ securityGate: null, expectedUpdatedAt: pending.updatedAt }, 409);
  assert.equal(blocked.securityGate.status, "failed");
  assert.equal(blocked.securityGate.report.blocking, 1);
  assert(!JSON.stringify(blocked.securityGate).includes("private fixture"));
  await approve(409);

  // An invocation can elevate the driver's warning even when the individual
  // result omits level. Its pin must block a release with otherwise passing tests.
  const elevated = await call("quality/security-reports", "POST", {
    name: "Elevated", format: "sarif", commitSha,
    report: { version: "2.1.0", runs: [{
      tool: { driver: { name: "Fixture", rules: [{ id: "X1", defaultConfiguration: { level: "warning" } }] } },
      invocations: [{ executionSuccessful: true, ruleConfigurationOverrides: [
        { descriptor: { id: "X1" }, configuration: { level: "error" } },
      ] }],
      results: [{ ruleId: "X1", message: { text: "Fixture" }, provenance: { invocationIndex: 0 } }],
    }] },
  }, 201, ci);
  assert.equal(elevated.sarifParserVersion, 2);
  assert.equal(elevated.counts.high, 1);
  assert.equal(elevated.status, "failed");
  assert.equal((await patch(gate(elevated.id))).readiness.ready, false);
  await approve(409);
  const fixed = await submit([{ ruleId: "X1", level: "error", baselineState: "absent", message: { text: "Fixed" } }]);
  assert.equal(fixed.total, 0);
  assert.equal((await patch(gate(fixed.id))).readiness.ready, true);

  // Unversioned evidence from non-SARIF importers remains usable.
  const npm = await call("quality/security-reports", "POST", {
    name: "Dependencies", format: "npm-audit", commitSha,
    report: { auditReportVersion: 2, vulnerabilities: {}, metadata: {
      vulnerabilities: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 },
    } },
  }, 201, ci);
  assert(!("sarifParserVersion" in npm));
  assert.equal((await patch(gate(npm.id))).readiness.ready, true);
  const nessus = await call("quality/security-reports", "POST", {
    name: "Infrastructure", format: "nessus", commitSha,
    report: '<NessusClientData_v2><Report name="test"><ReportHost name="fixture">' +
      '<ReportItem pluginID="101" severity="1"/></ReportHost></Report></NessusClientData_v2>',
  }, 201, ci);
  assert(!("sarifParserVersion" in nessus));
  assert.equal((await patch(gate(nessus.id))).readiness.ready, true);

  await prisma.qualityPolicy.update({ where: { workspaceId }, data: { vulnerabilityThreshold: "report" } });
  const ungraded = await submit([]);
  assert.equal((await patch(gate(ungraded.id))).securityGate.status, "reported");
  await approve(409);
  const ready = await patch(gate(passed.id));
  await patch({ status: "released", expectedUpdatedAt: blocked.updatedAt }, 409);
  assert.equal(ready.readiness.ready, true);
  assert.equal(ready.securityGate.report.threshold, "high");
  assert.equal(ready.securityGate.commitSha, commitSha);
  await call(casePath, "PATCH", { status: "blocked", notes: "Fixture unavailable" });
  await approve(409);
  await pass();
  await patch({ status: "released" }, 403, ci);
  assert.equal((await patch({ status: "released", expectedUpdatedAt: (await get()).updatedAt })).status, "released");
  const { createReleasePack } = await import("../src/server/team-lab.ts");
  const pack = JSON.parse((await createReleasePack(workspaceId, owner.id, id)).data);
  assert.equal(pack.snapshot.readiness.securityGate.reportId, passed.id);
  assert.equal(pack.snapshot.readiness.securityGate.status, "passed");
  assert(!pack.html.includes("private fixture"));
  assert(pack.html.includes(commitSha));
  await patch({ securityGate: null }, 409);
  await patch({ status: "active" }, 403, ci);
  await patch({ status: "active" });

  // Older release pins have valid threshold counts. Their job identity was
  // absent or omitted from occurrences, so withhold comparisons only.
  const where = { id: passed.id };
  const saved = await prisma.labRecord.findUniqueOrThrow({ where });
  const previous = JSON.parse(saved.data);
  assert.equal(previous.sarifScopeVersion, 2);
  assert.ok(previous.coverageKey);
  for (const sarifScopeVersion of [undefined, 1]) {
    await prisma.labRecord.update({ where, data: { data: JSON.stringify({ ...previous, sarifScopeVersion }) } });
    assert.equal((await get()).securityGate.status, "passed");
    const list = await call("quality/security-reports?report=" + passed.id, "GET");
    const legacy = list.reports.find(item => item.id === passed.id);
    assert.equal(legacy.sarifParserVersion, 2);
    assert.equal(legacy.coverageKey, undefined);
    assert.ok(list.reports.find(item => item.id === failed.id).coverageKey);
  }

  // A missing or corrupted pinned record fails closed, even after reopening.
  for (const [data, expected] of [
    ["{", "invalid"],
    [JSON.stringify({ ...JSON.parse(saved.data), sarifParserVersion: undefined }), "invalid"],
    [JSON.stringify({ ...JSON.parse(saved.data), sarifParserVersion: 1 }), "invalid"],
    [JSON.stringify({ ...JSON.parse(saved.data), sarifParserVersion: 3 }), "invalid"],
    [JSON.stringify({ ...JSON.parse(saved.data), total: 1 }), "invalid"],
    [JSON.stringify({ ...JSON.parse(saved.data), commitSha: "1234567" }), "mismatch"],
  ]) {
    await prisma.labRecord.update({ where, data: { data } });
    assert.equal((await get()).securityGate.status, expected);
    await patch(gate(passed.id), 400);
    await approve(409);
  }
  await prisma.labRecord.delete({ where });
  assert.equal((await get()).securityGate.status, "missing");
  await approve(409);
  assert.equal((await patch({ securityGate: null })).readiness.ready, true);
  const audit = await prisma.auditEvent.findMany({ where: { workspaceId, targetId: id, action: "release.security.approved" } });
  assert.equal(audit.length, 1);
  assert.deepEqual(JSON.parse(audit[0].metadata), { commitSha, reportId: passed.id });
  await approve(200);
});
console.log("Release security gate passed for pinned commits, roles, isolation, approvals and invalid evidence.");
