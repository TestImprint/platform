import assert from "node:assert/strict";
import { Hono } from "hono";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

await withHostedAuth("test", async ({ prisma }) => {
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { hostedPolicy } = await import("../src/server/hosted-policy.ts");
  const { securityDefectRoutes } = await import("../src/server/routes/security-defects.ts");
  const { qualityRoutes } = await import("../src/server/routes/quality.ts");
  const app = new Hono().use("/api/*", hostedPolicy)
    .route("/api/quality", qualityRoutes)
    .route("/api/security-defects", securityDefectRoutes);
  const [owner, editor, viewer, outsider] = await Promise.all(["owner", "editor", "viewer", "outsider"].map(name =>
    prisma.user.create({ data: { email: name + "@example.test", password: "unused", workspace: "Test", emailVerified: new Date() } })));
  const makeWorkspace = (name, user) => prisma.workspace.create({
    data: { name, slug: name, ownerId: user.id, members: { create: { role: "owner", userId: user.id } } },
  });
  const { id: workspaceId } = await makeWorkspace("alpha", owner);
  const second = await makeWorkspace("beta", outsider);
  await prisma.workspaceMember.createMany({ data: [
    { workspaceId, role: "editor", userId: editor.id },
    { workspaceId, role: "viewer", userId: viewer.id },
  ] });
  const tokens = await Promise.all([owner, editor, viewer, outsider].map(user =>
    createSessionToken(user.id, user === outsider ? second.id : workspaceId)));
  const [admin, member, read, foreign] = tokens;
  const readKey = "qvk_demo_read_only";
  await prisma.apiKey.create({ data: {
    name: "Read", userId: owner.id, workspaceId, scopes: '["read"]', prefix: "qvk_demo", tokenHash: hashOpaqueToken(readKey),
  } });
  const request = (path, method = "GET", body, token = admin) => app.request("/api/" + path, {
    method,
    headers: { ...(token && { Authorization: "Bearer " + token }), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const secret = "never-keep-raw-secret-id";
  const importReport = async (name, identifiers, token = admin, job = "frontend/1") => {
    const res = await request("quality/security-reports", "POST", {
      name, format: "sarif",
      report: { version: "2.1.0", runs: [{
        tool: { driver: { name: "Example" } },
        ...(job && { automationDetails: { id: job } }),
        results: identifiers.map(ruleId => ({ ruleId, level: "error", message: { text: secret } })),
      }] },
    }, token);
    assert.equal(res.status, 201);
    return (await res.json()).id;
  };
  const report = await importReport("Dependencies", [secret, "S100"]);
  const path = "security-defects/" + report;
  const create = { index: 0, assigneeId: editor.id };
  const change = { status: "resolved", assigneeId: owner.id, version: 1 };
  assert.equal((await request(path, "GET", undefined, null)).status, 401);
  assert.equal((await request(path, "GET", undefined, foreign)).status, 404);
  assert.equal((await request(path, "POST", create, foreign)).status, 404);
  assert.equal((await request(path, "POST", create, read)).status, 403);
  assert.equal((await request(path, "POST", create, readKey)).status, 403);
  assert.equal((await request(path, "POST", { ...create, assigneeId: outsider.id })).status, 400);
  assert.equal((await request(path, "POST", { ...create, index: -1 })).status, 400);
  assert.equal((await request(path, "POST", { ...create, index: 2 })).status, 404);
  assert.equal((await request(path, "POST", { ...create, title: secret })).status, 400);
  assert.equal((await request(path + "/0", "PATCH", change)).status, 404);
  const responses = await Promise.all([member, admin].map(token => request(path, "POST", create, token)));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 201]);
  const [first, repeat] = await Promise.all(responses.map(r => r.json()));
  assert.deepEqual(first, repeat);
  assert.deepEqual(first, { id: first.id, index: 0, status: "open", version: 1, assigneeId: editor.id });
  assert.deepEqual(await (await request(path, "GET", undefined, read)).json(), { defects: [first] });

  const next = "security-defects/" + await importReport("Dependencies", ["S100", secret], admin, "frontend/2");
  assert.deepEqual(await (await request(next, "POST", { index: 1, assigneeId: owner.id })).json(), { ...first, index: 1 });
  const moved = "security-defects/" + await importReport("Dependencies", [secret], admin, "backend/2");
  assert.deepEqual(await (await request(moved)).json(), { defects: [] }, "a different job must not inherit the assignment");
  const other = "security-defects/" + await importReport("Other", [secret]);
  assert.deepEqual(await (await request(other)).json(), { defects: [] });
  const foreignReport = "security-defects/" + await importReport("Dependencies", [secret], foreign);
  assert.deepEqual(await (await request(foreignReport, "GET", undefined, foreign)).json(), { defects: [] });
  assert.equal((await request(next + "/1", "PATCH", change, read)).status, 403);
  assert.equal((await request(next + "/1", "PATCH", change, foreign)).status, 404);
  assert.equal((await request(next + "/1", "PATCH", { ...change, assigneeId: outsider.id })).status, 400);
  assert.equal((await request(next + "/1", "PATCH", { ...change, status: "unrecognized" })).status, 400);
  const updated = await request(next + "/1", "PATCH", change, member);
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ...first, ...change, index: 1, version: 2 });
  assert.equal((await request(path + "/0", "PATCH", change)).status, 409);
  assert.deepEqual(await (await request(path)).json(), { defects: [{ ...first, ...change, version: 2 }] });
  const reopened = await request(path + "/0", "PATCH", { ...change, status: "in_progress", version: 2 });
  assert.equal(reopened.status, 200);
  const records = await prisma.labRecord.findMany({ where: { kind: "defect_draft" }, include: { events: true } });
  assert.equal(records.length, 1);
  assert.equal(records[0].parentId, report);
  assert.equal(records[0].events.length, 3);
  assert.equal(records[0].status, "in_progress");
  assert.equal(JSON.parse(records[0].data).externalWrite, false);
  assert(!JSON.stringify(records).includes(secret));
  assert.equal((await prisma.labRecord.findUniqueOrThrow({ where: { id: report } })).status, "failed");

  // Reports with no stable job evidence can still be triaged individually.
  const unscoped = async () => "security-defects/" + await importReport("Dependencies", [secret], admin, null);
  const local = await unscoped();
  assert.equal((await request(local, "POST", create)).status, 201);
  assert.equal((await request(local, "POST", create)).status, 200);
  assert.deepEqual(await (await request(await unscoped())).json(), { defects: [] });

  // Older summaries have no stable identifier and must not inherit other assignments.
  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "self-hosted";
  const legacy = async () => (await prisma.labRecord.create({ data: {
    workspaceId, name: "Dependencies", kind: "security-report",
    data: JSON.stringify({ format: "sarif", findings: [{ id: "Rule 1", severity: "high" }] }),
  } })).id;
  const oldPath = "security-defects/" + await legacy();
  const old = await request(oldPath, "POST", create);
  assert.equal(old.status, 201);
  assert.equal((await request(oldPath, "POST", create)).status, 200);
  assert.deepEqual(await (await request("security-defects/" + await legacy())).json(), { defects: [] });
  assert.equal((await request("security-defects/" + first.id)).status, 404);
  await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId, userId: editor.id } },
    data: { permissionOverrides: JSON.stringify({ "defects:manage": false }) } });
  assert.equal((await request(other, "POST", create, member)).status, 403);
});
console.log("Security defect assignment, workspace isolation, deduplication, editing and report privacy passed.");
