import assert from "node:assert/strict";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

const origin = "https://security.example.test";
const policy = "/api/quality/security-policy";
const reports = "/api/quality/security-reports";
const activity = "/api/navbar/activity";

await withHostedAuth("production", async ({ prisma }) => {
  Object.assign(process.env, {
    RUN_QUEUE_WORKER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", PUBLIC_APP_URL: origin,
  });
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const member = async (name, role, team) => {
    const { id: userId } = await prisma.user.create({
      data: { name, workspace: "Fixture", email: name + "@example.test", emailVerified: new Date(), password: "" },
    });
    const workspaceId = team ?? (await prisma.workspace.create({
      data: { name, slug: name, ownerId: userId },
    })).id;
    await prisma.workspaceMember.create({ data: { role, workspaceId, userId } });
    return { workspaceId, userId, token: await createSessionToken(userId, workspaceId) };
  };
  const owner = await member("first", "owner");
  const { workspaceId } = owner;
  const foreign = await member("second", "owner");
  const editor = await member("staff", "editor", workspaceId);
  const viewer = await member("guest", "viewer", workspaceId);
  const writer = { token: "qvk_fixture_ci_writer" };
  await prisma.apiKey.create({ data: {
    name: "CI", userId: owner.userId, workspaceId, tokenHash: hashOpaqueToken(writer.token),
    prefix: writer.token.slice(0, 10), scopes: '["write"]',
  } });

  async function request(path, { as = owner, method = "GET", body, status = 200, headers } = {}) {
    const response = await app.request(origin + path, {
      method, body: JSON.stringify(body),
      headers: {
        "Content-Type": "application/json", Origin: origin,
        ...(as && { Authorization: "Bearer " + as.token }), ...headers,
      },
    });
    assert.equal(response.status, status, method + " " + path + " returned " + response.status);
    if (status < 300) assert.match(response.headers.get("Cache-Control") || "", /no-store/);
    return response.json();
  }

  // Security controls cannot be used to manage unrelated gates or enable external jobs.
  const valid = { securityMode: "report", securityChecks: ["https", "hsts"], vulnerabilityThreshold: "high" };
  await request("/api/quality-lab", { status: 403 });
  await request("/api/quality-lab/jobs", { method: "POST", body: {}, status: 403 });
  await request("/api/quality/security-scans", { status: 403 });
  await request("/api/quality/security-scans/capabilities", { status: 403 });
  await request("/api/quality/security-scans", { method: "POST", body: { targetId: "any", authorized: true }, status: 403 });
  await request("/api/quality/security-schedules", { status: 403 });
  await request("/api/quality/policy", { method: "PUT", body: valid, status: 403 });
  await request(policy, { method: "PUT", body: valid, as: null, status: 401 });
  for (const as of [editor, viewer, writer]) {
    await request(policy, { method: "PUT", body: valid, as, status: 403 });
  }
  await request(policy, { method: "PUT", body: valid, headers: { Origin: "https://other.example.test" }, status: 403 });
  await request(policy, { method: "PUT", body: valid, headers: { "X-Workspace": foreign.workspaceId }, status: 409 });
  for (const body of [
    {}, { ...valid, retentionDays: 30 }, { ...valid, retryLimit: 0 }, { securityMode: "on" },
    { securityChecks: [] }, { securityChecks: ["https", "https"] }, { securityChecks: ["not-a-check"] },
    { vulnerabilityThreshold: "always" },
  ]) {
    await request(policy, { method: "PUT", body, status: 400 });
  }
  const first = await request(policy, { method: "PUT", body: valid });
  assert.deepEqual(first.securityChecks, valid.securityChecks);
  assert.equal(first.securityMode, valid.securityMode);
  assert.equal(first.vulnerabilityThreshold, valid.vulnerabilityThreshold);
  assert.equal((await request("/api/quality/policy", { as: foreign })).securityMode, "off");
  assert.deepEqual((await request("/api/quality/security-runs", { as: viewer })).runs, []);

  const report = (name, severity) => ({
    name, format: "npm-audit", commitSha: "1234567890abcdef", report: {
      auditReportVersion: 2,
      vulnerabilities: { example: { name: "example", severity, via: ["private-fixture-detail"] } },
      metadata: { vulnerabilities: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, [severity]: 1, total: 1 } },
    },
  });
  const submit = (name, severity, as) => request(reports, { method: "POST", as, status: 201, body: report(name, severity) });
  await request(reports, { method: "POST", as: viewer, body: report("Viewer", "low"), status: 403 });
  const failed = await submit("Dependencies", "high", writer);
  await request("/api/security-advisories/" + failed.id + "/0", { status: 400 });
  const other = await submit("Second workspace", "critical", foreign);
  const passed = await submit("Dependencies", "moderate", editor);
  assert.equal(failed.status, "failed");
  assert.equal(passed.status, "passed");
  assert.equal(other.status, "failed");
  assert.notEqual(failed.findings[0].fingerprint, other.findings[0].fingerprint);
  assert.equal(failed.findings[0].fingerprint, passed.findings[0].fingerprint);
  const next = await request(policy, { method: "PUT", body: { vulnerabilityThreshold: "report" } });
  assert.deepEqual(next.securityChecks, valid.securityChecks);
  assert.equal(next.securityMode, valid.securityMode);
  assert.equal((await submit("Advisory", "critical", owner)).status, "reported");

  const pinned = reports + "?report=" + failed.id;
  await request(pinned, { as: foreign, status: 404 });
  await request(reports + "?report=unknown", { status: 404 });
  await request(reports + "?report=invalid%20identifier", { status: 400 });
  const recent = await request(pinned);
  assert.equal(recent.reports.length, 3, "Pinning a recent report must not duplicate it");
  const row = await prisma.labRecord.findUniqueOrThrow({ where: { id: passed.id } });
  await prisma.labRecord.createMany({ data: Array.from({ length: 20 }, (_, i) => ({
    workspaceId, name: row.name, kind: row.kind, data: row.data, status: row.status,
    createdAt: new Date(row.createdAt.getTime() + i + 1000),
  })) });
  const latest = (await request(reports)).reports;
  assert.equal(latest.length, 20);
  assert(!latest.some(item => item.id === failed.id));
  const withPin = (await request(pinned, { as: viewer })).reports;
  assert.deepEqual(withPin, [...latest, failed], "A pinned historical verdict must retain its original threshold");

  const feed = await request(activity, { as: viewer });
  assert.deepEqual(feed.notifications.map(item => item.id), ["security:" + failed.id]);
  assert.equal(feed.notifications[0].kind, "security");
  assert.equal(feed.notifications[0].href, "/dashboard/security?report=" + failed.id);
  assert(!JSON.stringify(feed).includes("private-fixture-detail"));
  assert(!JSON.stringify(feed).includes(other.id));
  assert.deepEqual((await request(activity, { as: foreign })).notifications.map(item => item.id), ["security:" + other.id]);
  assert.equal((await request(activity + "?runsOnly=1")).notifications, undefined);
  await prisma.labRecord.update({ where: { id: failed.id }, data: { createdAt: new Date(Date.now() - 8 * 86400000) } });
  assert.deepEqual((await request(activity)).notifications, []);
  const defects = "/api/security-defects/" + failed.id;
  const defect = await request(defects, { method: "POST", status: 201, body: { index: 0, assigneeId: editor.userId } });
  const assigned = async as => (await request(activity, { as })).notifications.filter(item => item.kind === "assignment");
  assert.deepEqual((await assigned(editor)).map(item => item.href), ["/dashboard/security?report=" + failed.id + "&finding=0"]);
  for (const member of [owner, viewer, foreign]) assert.deepEqual(await assigned(member), []);
  await request(defects + "/0", { method: "PATCH", body: {
    version: defect.version, status: "resolved", assigneeId: editor.userId,
  } });
  assert.deepEqual(await assigned(editor), []);
});

console.log("Hosted security policy, isolated report imports, history pins and workspace failure notifications passed.");
