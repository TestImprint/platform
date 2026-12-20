import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { operatorId, ownershipFixture } from "./fixtures/workspace-ownership-fixture.mjs";

const directory = await mkdtemp(join(tmpdir(), "testimprint-ownership-"));
const database = join(directory, "test.db");
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, CHECKPOINT_DISABLE: "1",
  AUTH_SECRET: "temporary-ownership-session-secret",
  ENVIRONMENT_SECRET_KEY: "temporary-ownership-encryption-key",
  TESTIMPRINT_SUPER_ADMIN_IDS: "another-operator, " + operatorId,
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
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { owner, admin, operator, team, other } = await ownershipFixture(prisma);
  const workspaceId = team.id;
  const member = user => ({ workspaceId_userId: { workspaceId, userId: user.id } });
  const peerPassword = "disposable-bystander-pass";
  async function teammate(role) {
    return prisma.user.create({ data: {
      email: role + "@team.test", workspace: team.name, password: await bcrypt.hash(peerPassword, 4),
      memberships: { create: { workspaceId, role } },
    } });
  }
  const editor = await teammate("editor"), bystander = await teammate("admin");
  await prisma.workspaceMember.create({ data: { workspaceId: other.id, userId: owner.id, role: "admin" } });
  const cookie = async (user, workspace = team) => ({ Cookie: "session=" + await createSessionToken(user.id, workspace.id) });
  const current = await cookie(owner), recipient = await cookie(admin), recovery = await cookie(operator, other);
  const peer = await cookie(bystander), writer = await cookie(editor);
  async function issueKey(user, workspace = team) {
    const token = "qvk_" + workspace.id + user.id;
    await prisma.apiKey.create({ data: {
      name: "fixture", prefix: token.slice(0, 12), tokenHash: hashOpaqueToken(token),
      workspaceId: workspace.id, userId: user.id,
    } });
    return { Authorization: "Bearer " + token };
  }
  const operatorKey = await issueKey(operator, other), otherKey = await issueKey(owner, other);
  const ownerKey = await issueKey(owner), adminKey = await issueKey(admin);

  // A rejected mutation must not partially update either role, ownership or any key.
  async function state() {
    const orderBy = { id: "asc" };
    return Promise.all([
      prisma.workspace.findMany({ orderBy, select: { id: true, ownerId: true } }),
      prisma.workspaceMember.findMany({ orderBy }),
      prisma.apiKey.findMany({ orderBy, select: { id: true } }),
    ]);
  }
  async function request(headers, path, status, body, method = body ? "POST" : "GET") {
    const before = body && status >= 400 ? await state() : undefined;
    const response = await app.request("/api" + path, {
      method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, method + " " + path + " " + JSON.stringify(data));
    if (before) assert.deepEqual(await state(), before, "Rejected " + path + " changed access");
    if (method === "POST" && status === 200) assert.equal(data.ok, true);
    if (status === 200 && (path.includes("ownership") || path.startsWith("/admin/"))) {
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    }
    return data;
  }
  const path = "/workspaces/" + workspaceId + "/ownership";
  const directoryPath = "/admin/workspaces";
  const recover = directoryPath + "/" + workspaceId + "/recover-owner";
  const initiate = { recipientId: admin.id, password: owner.password, confirmation: team.slug };
  const accept = { password: admin.password, confirmation: team.slug };
  const restore = {
    recipientId: owner.id, ownerId: admin.id, password: operator.password,
    confirmation: team.slug, reason: "Approved recovery for departing team lead",
  };
  const pending = async headers => (await request(headers, path, 200)).pending;
  const start = async () => {
    await request(current, path, 200, initiate);
    const handoff = await pending(current);
    assert.equal(handoff.ownerId, owner.id);
    assert.equal(handoff.recipientId, admin.id);
    return path + "/" + handoff.id;
  };
  async function verifyOwner(next, previous) {
    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    assert.equal(workspace.ownerId, next.id);
    const owners = await prisma.workspaceMember.findMany({ where: { workspaceId, role: "owner" } });
    assert.deepEqual(owners.map(row => row.userId), [next.id]);
    const demoted = await prisma.workspaceMember.findUniqueOrThrow({ where: member(previous) });
    assert.equal(demoted.role, "admin");
    assert.equal(demoted.permissionOverrides, "{}");
    assert.equal(owners[0].permissionOverrides, "{}");
    assert.equal(await prisma.workspaceOwnershipTransfer.count({ where: { workspaceId } }), 0);
  }

  assert.equal((await request(current, "/auth/me", 200)).isSuperAdmin, false);
  assert.equal((await request(recovery, "/auth/me", 200)).isSuperAdmin, true);
  await request({}, path, 401);
  await request(writer, path, 403);
  await request(ownerKey, path, 403);
  await request(ownerKey, path, 403, initiate);
  await request({ ...current, "Sec-Fetch-Site": "cross-site" }, path, 403, initiate);
  await request({ ...current, "Content-Type": "text/plain" }, path, 415, initiate);
  await request(await cookie(owner, other), path, 404, initiate);
  await request(recipient, path, 403, initiate);
  await request(current, path, 403, { ...initiate, password: undefined });
  await request(current, path, 403, { ...initiate, password: admin.password });
  await request(current, path, 400, { ...initiate, confirmation: other.slug });
  for (const recipientId of [editor.id, operator.id]) {
    await request(current, path, 409, { ...initiate, recipientId });
  }
  assert.equal(await pending(current), null);
  const first = await start();
  const offered = await pending(recipient);
  assert.equal(offered.ownerEmail, owner.email);
  assert.equal(offered.recipientEmail, admin.email);
  assert(Math.abs(Date.parse(offered.expiresAt) - Date.now() - 86_400_000) < 60_000);
  assert.equal(await pending(peer), null);
  assert.equal((await request(current, "/auth/me", 200)).activeWorkspace.role, "owner");
  await request(current, path, 409, initiate);
  await request(peer, first + "/accept", 403, { ...accept, password: peerPassword });
  await request(recipient, first + "/cancel", 403, {});
  await request(adminKey, first + "/accept", 403, accept);
  await request(recipient, first + "/accept", 403, { ...accept, password: owner.password });
  await request(recipient, first + "/accept", 400, { ...accept, confirmation: other.slug });
  await request(current, first + "/cancel", 200, {});
  assert.equal(await pending(recipient), null);
  const second = await start();
  assert.notEqual(first, second);
  await request(recipient, first + "/accept", 404, accept);
  await request(recipient, second + "/decline", 200, {});
  assert.equal(await pending(current), null);

  const expired = await start();
  await prisma.workspaceOwnershipTransfer.update({ where: { workspaceId }, data: { expiresAt: new Date(0) } });
  assert.equal(await pending(current), null);
  await request(recipient, expired + "/accept", 410, accept);
  const reverted = await start();
  const adminRow = await prisma.workspaceMember.findUniqueOrThrow({ where: member(admin) });
  const accessPath = "/workspaces/" + workspaceId + "/members/" + adminRow.id;
  for (const role of ["editor", "admin"]) {
    await request(current, accessPath, 200, { role }, "PATCH");
    assert.equal(await pending(current), null, "Restoring the admin role must not restore the transfer");
  }
  await request(recipient, reverted + "/accept", 404, accept);
  const scim = "qvscim_ownership";
  await prisma.ssoConnection.create({ data: {
    workspaceId, name: "Directory", kind: "oidc", enabled: true, enforce: true, scimTokenHash: hashOpaqueToken(scim),
  } });
  const scimTransfer = await start();
  assert.equal((await request(current, path, 200)).ssoEnforced, true);
  for (const value of ["viewer", "admin"]) {
    await request({ Authorization: "Bearer " + scim }, "/scim/v2/Users/" + admin.id, 200, {
      Operations: [{ op: "replace", path: "roles", value: [{ value }] }],
    }, "PATCH");
    assert.equal(await pending(current), null, "A directory role change must invalidate a pending transfer");
  }
  await request(recipient, scimTransfer + "/accept", 404, accept);
  const stale = await start();
  await prisma.workspaceMember.update({ where: member(admin), data: { role: "editor" } });
  await request(recipient, stale + "/accept", 403, accept);
  await prisma.workspaceMember.delete({ where: member(admin) });
  await prisma.workspaceMember.create({ data: {
    workspaceId, userId: admin.id, role: "admin", permissionOverrides: '{"flows:delete":false}',
  } });
  await request(recipient, stale + "/accept", 404, accept);
  assert.equal(await pending(recipient), null);

  const approved = await start();
  await request(recipient, approved + "/accept", 200, accept);
  await verifyOwner(admin, owner);
  await request(recipient, approved + "/accept", 404, accept);
  assert.equal((await request(current, "/auth/me", 200)).activeWorkspace.role, "admin");
  assert.equal((await request(recipient, "/auth/me", 200)).activeWorkspace.role, "owner");
  await request(current, path, 403, initiate);
  await request(ownerKey, "/auth/whoami", 401);
  await request(adminKey, "/auth/whoami", 401);
  await request(otherKey, "/auth/whoami", 200);

  // Recovery doesn't confer membership, even on an operator's active session.
  await request({}, directoryPath, 401);
  for (const user of [current, recipient, operatorKey]) {
    await request(user, directoryPath, 403);
    await request(user, recover, 403, restore);
  }
  await request(recovery, "/workspaces/" + workspaceId + "/members", 404);
  await request(recovery, directoryPath + "?page=0", 400);
  assert.deepEqual((await request(recovery, directoryPath + "?page=2", 200)).workspaces, []);
  const listed = await request(recovery, directoryPath + "?q=orchard&page=1", 200);
  assert.equal(listed.total, 1);
  assert.equal(listed.workspaces[0].id, workspaceId);
  assert.equal(listed.workspaces[0].ownerId, admin.id);
  assert.equal(listed.workspaces[0].ssoEnforced, true);
  assert.deepEqual(listed.workspaces[0].admins.map(a => a.userId).sort(), [owner.id, bystander.id].sort());
  assert(!JSON.stringify(listed).includes(editor.email));
  for (const reason of [" ", "too short", "x".repeat(501)]) {
    await request(recovery, recover, 400, { ...restore, reason });
  }
  await request(recovery, recover, 403, { ...restore, password: owner.password });
  await request(recovery, directoryPath + "/" + other.id + "/recover-owner", 403, {
    ...restore, ownerId: operator.id, confirmation: other.slug,
  });
  await request(recovery, recover, 400, { ...restore, confirmation: other.slug });
  await request(recovery, recover, 409, { ...restore, ownerId: owner.id });
  await request(recovery, recover, 409, { ...restore, recipientId: editor.id });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: operator.id, role: "admin" } });
  await request(recovery, recover, 403, { ...restore, recipientId: operator.id });
  const joined = await request(recovery, directoryPath + "?q=orchard", 200);
  assert(!joined.workspaces[0].admins.some(user => user.userId === operator.id));
  await prisma.workspaceMember.delete({ where: member(operator) });

  const newKey = await issueKey(admin);
  await request(recipient, path, 200, { ...accept, recipientId: bystander.id });
  const superseded = await pending(peer);
  await request(recovery, recover, 200, restore);
  await verifyOwner(owner, admin);
  await request(newKey, "/auth/whoami", 401);
  await request(otherKey, "/auth/whoami", 200);
  await request(peer, path + "/" + superseded.id + "/accept", 404, { ...accept, password: peerPassword });
  await request(recovery, "/workspaces/" + workspaceId + "/members", 404);
  assert.deepEqual((await request(recovery, "/workspaces", 200)).map(ws => ws.id), [other.id]);

  const events = await prisma.auditEvent.findMany({ where: { workspaceId } });
  const actions = name => events.filter(event => event.action === "workspace.ownership." + name);
  assert(actions("requested").some(event => event.actorId === owner.id));
  assert.deepEqual(actions("cancelled").map(event => event.actorId), [owner.id]);
  assert.deepEqual(actions("declined").map(event => event.actorId), [admin.id]);
  assert.deepEqual(actions("transferred").map(event => event.actorId), [admin.id]);
  assert.deepEqual(actions("recovered").map(event => event.actorId), [operator.id]);
  assert.equal(JSON.parse(actions("recovered")[0].metadata).reason, restore.reason);
  const transfer = JSON.parse(actions("transferred")[0].metadata);
  assert.equal(transfer.ownerId, owner.id);
  assert.equal(transfer.recipientId, admin.id);
  assert.equal(transfer.revokedKeys, 2);
  for (const user of [owner, admin, operator]) assert(!JSON.stringify(events).includes(user.password));
  assert.equal(await prisma.auditEvent.count({ where: { workspaceId: other.id } }), 0);
  console.log("Ownership handoff, authority checks, expiry, stale requests, recovery, key revocation and audits passed.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
