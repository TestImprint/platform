import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { can, PERMISSION_CATALOG, workspacePermissions } from "../src/lib/permissions.ts";
import { memberAccess } from "../src/server/authorization.ts";

const editor = workspacePermissions("editor");
const owner = workspacePermissions("owner");
const admin = workspacePermissions("admin");
assert.deepEqual(workspacePermissions("viewer"), ["read"]);
assert.deepEqual(memberAccess({ role: "member", permissionOverrides: "{}" }).permissions, editor);
assert.deepEqual(memberAccess({ role: "invalid", permissionOverrides: '{"flows:write":true}' }).permissions, ["read"]);
assert.deepEqual(memberAccess({ role: "admin", permissionOverrides: "{" }).permissions, ["read"]);
assert.deepEqual(memberAccess({ role: "owner", permissionOverrides: '{"flows:write":false}' }).permissions, owner);
assert.deepEqual(owner.filter(key => !admin.includes(key)), ["workspace:manage", "members:manage"]);
assert.equal(new Set(admin).size, PERMISSION_CATALOG.length + 1);
for (const { key, from } of PERMISSION_CATALOG) {
  assert(admin.includes(key));
  assert.equal(editor.includes(key), from === "editor");
  assert.equal(can({ role: "admin", permissions: workspacePermissions("admin", { [key]: false }) }, key), false);
  assert.deepEqual(workspacePermissions("viewer", { [key]: true }), ["read", key]);
}

const directory = await mkdtemp(join(tmpdir(), "testimprint-permissions-"));
const database = join(directory, "test.db");
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, CHECKPOINT_DISABLE: "1",
  AUTH_SECRET: "temporary-permissions-session-secret",
  ENVIRONMENT_SECRET_KEY: "temporary-permissions-encryption-key",
  RUN_QUEUE_WORKER_DISABLED: "1", REDIS_URL: "",
});
let prisma;
try {
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    env: process.env, encoding: "utf8",
  });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { resolveSocketWorkspace } = await import("../src/server/middleware.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { processDueSchedules } = await import("../src/server/suite-scheduler.ts");

  async function person(name) {
    return prisma.user.create({ data: { email: name + "@example.test", password: "", workspace: name } });
  }
  const alice = await person("owner"), bob = await person("reviewer"), carol = await person("admin");
  const team = await prisma.workspace.create({ data: { name: "Team", slug: "team", ownerId: alice.id } });
  const other = await prisma.workspace.create({ data: { name: "Other", slug: "other", ownerId: alice.id } });
  const workspaceId = team.id;
  async function joinTeam(user, role, target = team) {
    return prisma.workspaceMember.create({ data: { workspaceId: target.id, userId: user.id, role } });
  }
  const ownerRow = await joinTeam(alice, "owner");
  const member = await joinTeam(bob, "viewer");
  await joinTeam(carol, "admin");
  await joinTeam(alice, "owner", other);
  const foreign = await joinTeam(bob, "viewer", other);
  const aliceToken = await createSessionToken(alice.id, workspaceId);
  const bobToken = await createSessionToken(bob.id, workspaceId);
  const carolToken = await createSessionToken(carol.id, workspaceId);
  const otherToken = await createSessionToken(bob.id, other.id);

  async function key(user, scope) {
    const token = "qvk_" + user.id + scope;
    await prisma.apiKey.create({ data: {
      name: scope, prefix: token.slice(0, 12), userId: user.id, workspaceId,
      tokenHash: hashOpaqueToken(token), scopes: JSON.stringify([scope]),
    } });
    return token;
  }
  const readKey = await key(alice, "read"), adminKey = await key(alice, "admin");
  const writeKey = await key(bob, "write"), runKey = await key(bob, "run");

  async function request(token, path, status, method = "GET", body) {
    const response = await app.request("/api" + path, {
      method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json();
    assert.equal(response.status, status, method + " " + path + " " + JSON.stringify(data));
    return data;
  }
  const members = "/workspaces/" + workspaceId + "/members";
  const path = members + "/" + member.id;
  const patch = (body, status = 200, token = aliceToken) => request(token, path, status, "PATCH", body);
  const set = permissionOverrides => patch({ permissionOverrides });

  await patch({ role: "admin" }, 403, bobToken);
  await patch({ role: "editor" }, 403, carolToken);
  await patch({ role: "editor" }, 403, readKey);
  await request(aliceToken, members + "/" + ownerRow.id, 400, "PATCH", { role: "viewer" });
  await request(aliceToken, members + "/" + foreign.id, 404, "PATCH", { role: "admin" });
  await request(adminKey, "/workspaces/" + other.id + "/members/" + foreign.id, 404, "PATCH", { role: "admin" });
  await request(readKey, "/workspaces/" + other.id + "/members", 404);
  assert.deepEqual((await request(readKey, "/workspaces", 200)).map(item => item.id), [workspaceId]);
  await request(adminKey, "/workspaces/switch", 403, "POST", { workspaceId: other.id });
  await request(writeKey, "/auth/desktop-handoff", 403, "POST", {});
  await request(adminKey, "/auth/api-keys", 403, "POST", { name: "broader" });
  for (const scopes of ["read", null, ["read", 1], [], ["unknown"]]) {
    await request(aliceToken, "/auth/api-keys", 400, "POST", { name: "invalid", scopes });
  }
  await request(readKey, "/integrations/events", 200);
  await request(readKey, "/integrations", 403);
  for (const body of [{}, { role: "owner" }, { role: "member" }, { role: null }, { permissions: ["flows:write"] }]) {
    await patch(body, 400);
  }
  for (const permissionOverrides of [null, [], true, { "read": false }, { "workspace:manage": true },
    { "members:manage": true }, { "*": true }, { "flows:write": "false" }, { "runs:execute": true, typo: false }]) {
    await patch({ permissionOverrides, role: "admin" }, 400);
  }
  assert.deepEqual((await request(bobToken, "/auth/me", 200)).activeWorkspace.permissions, ["read"]);
  assert.equal(await prisma.auditEvent.count({ where: { action: "member.access.updated" } }), 0);

  for (const [method, route] of [
    ["POST", "/flows"], ["POST", "/suites"], ["POST", "/test-cases"], ["POST", "/releases"],
    ["POST", "/environments"], ["POST", "/locations"], ["POST", "/suites/a/schedules"],
    ["POST", "/runs/a/share"], ["GET", "/runs/a/share"], ["POST", "/runs/a/analyze"],
    ["POST", "/defects/links/a/refresh"], ["GET", "/integrations"], ["PUT", "/quality/policy"],
    ["POST", "/addons"], ["POST", "/platform-ops/backups"], ["PUT", "/workspaces/dashboard"],
    ["POST", "/definitions/test-case/a/restore"], ["POST", "/import"],
  ]) {
    await request(bobToken, route, 403, method, method === "GET" ? undefined : {});
  }

  const flow = await request(aliceToken, "/flows", 201, "POST", { name: "Checkout", steps: [
    { id: "open", action: "navigate", selector: "body", value: "https://example.test", tag_name: "body", timestamp: 0, url: "https://example.test", source: "test" },
  ] });
  const runPath = "/flows/" + flow.id + "/run";
  const launch = { targetUrl: "https://example.test" };
  await request(runKey, runPath, 403, "POST", launch);
  const grant = { "runs:execute": true, "cases:write": true };
  const saved = await set(grant);
  assert.deepEqual(saved.permissionOverrides, grant);
  assert.equal(saved.role, "viewer");
  const audit = await prisma.auditEvent.findFirstOrThrow({ where: { workspaceId, actorId: alice.id, action: "member.access.updated", targetId: member.id } });
  assert.deepEqual((await request(readKey, "/quality/overview", 200)).recentAudits, []);
  assert.deepEqual((await request(carolToken, "/quality/overview", 200)).recentAudits, []);
  assert.deepEqual(JSON.parse(audit.metadata).previous.permissions, ["read"]);
  assert.deepEqual(JSON.parse(audit.metadata).current.permissionOverrides, grant);
  assert.equal(await prisma.auditEvent.count({ where: { workspaceId, action: "patch.workspaces" } }), 0);
  assert.deepEqual((await request(bobToken, "/auth/me", 200)).activeWorkspace.permissions, saved.permissions);
  assert.deepEqual((await request(bobToken, "/auth/whoami", 200)).workspace.permissions, saved.permissions);
  assert.deepEqual((await request(otherToken, "/auth/me", 200)).activeWorkspace.permissions, ["read"]);
  assert.deepEqual((await request(aliceToken, members, 200)).find(row => row.id === member.id).permissionOverrides, grant);
  assert.equal((await request(carolToken, members, 200)).find(row => row.id === member.id).permissionOverrides, undefined);
  await request(writeKey, runPath, 403, "POST", launch);
  const run = await request(runKey, runPath, 201, "POST", launch);
  await request(bobToken, "/runs/" + run.id + "/share", 403, "POST", {});
  await request(bobToken, "/flows/" + flow.id, 403, "PATCH", { name: "Forbidden" });
  const manual = await request(writeKey, "/test-cases", 201, "POST", { title: "Check basket" });
  const casePath = "/test-cases/" + manual.id;
  await request(bobToken, casePath, 403, "DELETE");
  await request(bobToken, casePath + "/results", 403, "POST", { status: "passed" });
  await set({ "runs:review": true, "runs:share": true });
  await request(writeKey, "/test-cases", 403, "POST", { title: "Revoked" });
  await request(runKey, runPath, 403, "POST", launch);
  await request(bobToken, casePath + "/results", 201, "POST", { status: "passed" });
  await request(bobToken, "/runs/" + run.id + "/share", 201, "POST", { expirationDays: 1 });

  await patch({ role: "editor", permissionOverrides: { "flows:write": false, "suites:delete": false, "quality:manage": true } });
  assert(!(await resolveSocketWorkspace("session=" + bobToken)).permissions.includes("flows:write"));
  await request(bobToken, "/quality/policy", 200, "PUT", { retryLimit: 1 });
  await request(bobToken, "/quality/admin/audit", 403);
  await request(bobToken, "/flows/" + flow.id, 403, "DELETE");
  const suite = await request(bobToken, "/suites", 201, "POST", { name: "Regression" });
  await request(bobToken, "/suites/" + suite.id, 403, "DELETE");
  assert.deepEqual((await patch({ role: "editor" })).permissionOverrides["flows:write"], false);
  assert.deepEqual((await set({})).permissions, editor);
  assert((await resolveSocketWorkspace("session=" + bobToken)).permissions.includes("flows:write"));

  const webhookUrl = "https://example.test/hook/private-schedule-token";
  const schedule = await prisma.suiteSchedule.create({ data: {
    webhookUrl,
    workspaceId, userId: bob.id, suiteId: suite.id, targetUrl: launch.targetUrl, intervalMinutes: 15, nextRunAt: new Date(0),
  } });
  await prisma.run.update({ where: { id: run.id }, data: { alertWebhookUrl: webhookUrl, suiteId: suite.id } });
  assert.equal((await request(bobToken, "/schedules", 200))[0].webhookUrl, webhookUrl);
  await set({ "schedules:manage": false });
  for (const route of ["/schedules", "/suites/" + suite.id, "/suites/" + suite.id + "/schedules", "/runs", "/runs/" + run.id]) {
    for (const token of [readKey, bobToken]) {
      assert(!JSON.stringify(await request(token, route, 200)).includes("private-schedule-token"), route);
    }
  }
  await request(bobToken, "/suites/" + suite.id, 403, "DELETE");
  await processDueSchedules();
  assert.equal((await prisma.suiteSchedule.findUniqueOrThrow({ where: { id: schedule.id } })).active, false);
  await set({ "operations:manage": true });
  assert.deepEqual((await patch({ role: "viewer" })).permissions, ["read"]);

  // Provisioning cannot downgrade an owner or carry old grants into a new role.
  const scim = "qvscim_permissions";
  await prisma.ssoConnection.create({ data: { workspaceId, name: "Directory", kind: "oidc", enabled: true, scimTokenHash: hashOpaqueToken(scim) } });
  await request(scim, "/scim/v2/Users", 400, "POST", { userName: alice.email });
  await set({ "quality:manage": true });
  await request(scim, "/scim/v2/Users/" + bob.id, 200, "PATCH", {
    Operations: [{ op: "replace", path: "roles", value: [{ value: "editor" }] }],
  });
  assert.deepEqual((await request(bobToken, "/auth/me", 200)).activeWorkspace.permissions, editor);
  await request(aliceToken, path, 204, "DELETE");
  await request(writeKey, "/test-cases", 401, "POST", { title: "Removed" });
  assert.deepEqual((await request(bobToken, "/auth/me", 200)).activeWorkspace.permissions, ["read"]);
  console.log("Workspace permission defaults, grants, denials, isolation, key scopes, scheduler, SCIM and audit passed.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
