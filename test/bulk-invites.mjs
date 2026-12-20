import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";

const directory = await mkdtemp(join(tmpdir(), "testimprint-bulk-invites-"));
const database = join(directory, "test.db");
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, CHECKPOINT_DISABLE: "1",
  AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(), RUN_QUEUE_WORKER_DISABLED: "1", REDIS_URL: "",
});
let prisma;
try {
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    env: process.env, encoding: "utf8",
  });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { workspaceRoutes } = await import("../src/server/routes/workspaces.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { auditMutations } = await import("../src/server/audit.ts");
  const app = new Hono().use("*", auditMutations).route("/api/workspaces", workspaceRoutes);
  const user = email => prisma.user.create({ data: { email, password: "unused", workspace: "Lab" } });
  const owner = await user("Owner@example.test");
  const admin = await user("admin@example.test");
  const editor = await user("editor@example.test");
  const viewer = await user("viewer@example.test");
  const guest = await user("guest@example.test");
  await user("ambiguous@example.test");
  await user("AMBIGUOUS@example.test");
  const team = await prisma.workspace.create({ data: { ownerId: owner.id, name: "QA", slug: "qa" } });
  const other = await prisma.workspace.create({ data: { ownerId: owner.id, name: "Dev", slug: "dev" } });
  for (const [account, role] of [[owner, "owner"], [admin, "admin"], [editor, "editor"], [viewer, "viewer"]]) {
    await prisma.workspaceMember.create({ data: { userId: account.id, role, workspaceId: team.id } });
  }
  for (const [account, role] of [[owner, "owner"], [guest, "viewer"]]) {
    await prisma.workspaceMember.create({ data: { userId: account.id, role, workspaceId: other.id } });
  }

  const session = async account => ({ Cookie: "session=" + await createSessionToken(account.id, team.id) });
  const headers = await session(owner);
  const prefix = "/api/workspaces/" + team.id + "/invitations";
  const batch = prefix + "/bulk";
  async function post(data, status = 200, auth = headers, path = batch) {
    const res = await app.request(path, {
      method: "POST", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify(data),
    });
    assert.equal(res.status, status);
    if (status >= 400) return;
    assert.match(res.headers.get("Cache-Control"), /no-store/);
    return res.json();
  }

  const body = { emails: ["a@example.test", "b@example.test"] };
  await post(body, 401, {});
  for (const actor of [admin, editor, viewer]) await post(body, 403, await session(actor));
  await post(body, 404, headers, "/api/workspaces/" + other.id + "/invitations/bulk");
  const apiKey = "qvk_" + randomUUID();
  await prisma.apiKey.create({ data: {
    name: "restricted", prefix: apiKey.slice(0, 12), userId: owner.id, workspaceId: team.id,
    tokenHash: hashOpaqueToken(apiKey), scopes: '["*"]',
  } });
  await post(body, 403, { Authorization: "Bearer " + apiKey });
  for (const invalid of [
    { emails: null }, { emails: [] }, { emails: [123] }, { emails: ["x".repeat(513)] },
    { emails: Array(101).fill("a@example.test") }, { ...body, role: "owner" }, { ...body, preview: "true" },
  ]) await post(invalid, 400);
  assert.equal(await prisma.workspaceInvitation.count(), 0);
  const pending = await post({ email: "pending@example.test", role: "editor" }, 201, headers, prefix);
  const expired = await post({ email: "expired@example.test", role: "admin" }, 201, headers, prefix);
  await prisma.workspaceInvitation.update({ where: { id: expired.id }, data: { expiresAt: new Date(0) } });
  await prisma.workspaceInvitation.create({ data: {
    email: "a@example.test", token: randomUUID(), invitedById: owner.id,
    role: "viewer", workspaceId: other.id, expiresAt: new Date(Date.now() + 86400000),
  } });
  const before = await prisma.workspaceInvitation.findMany({ orderBy: { id: "asc" } });
  const emails = [" A@Example.Test ", "a@example.test", "bad", "owner@example.test", "admin@example.test",
    "pending@example.test", "expired@example.test", guest.email, "ambiguous@example.test", "b@example.test"];
  const { rows: preview, role } = await post({ emails, preview: true });
  assert.equal(role, "viewer");
  assert.deepEqual(preview.map(row => row.status), [
    "ready", "duplicate", "invalid", "member", "member", "pending", "expired", "ready", "ambiguous", "ready",
  ]);
  assert(!JSON.stringify(preview).includes("token"));
  assert.deepEqual(await prisma.workspaceInvitation.findMany({ orderBy: { id: "asc" } }), before);
  // Another invitation between review and create must retain its original role and link.
  const changed = await post({ email: "b@example.test", role: "viewer" }, 201, headers, prefix);
  const { rows } = await post({ emails, role: "editor" }, 201);
  assert.equal(rows.at(-1).status, "pending");
  const created = rows.filter(row => row.status === "created").map(row => row.invitation);
  assert.deepEqual(created.map(row => row.email), ["a@example.test", guest.email]);
  assert.equal(new Set(created.map(row => row.token)).size, 2);
  assert(rows.every(row => row.status === "created" || !("invitation" in row)));
  for (const link of created) {
    assert.match(link.token, /^qvinv_[a-f0-9]{40}$/);
    assert.equal(link.role, "editor");
    assert.equal(Math.ceil((Date.parse(link.expiresAt) - Date.now()) / 86400000), 14);
    const res = await app.request("/api/workspaces/invitations/" + link.token);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).email, link.email);
  }
  const events = await prisma.auditEvent.findMany({ where: { action: "invitation.created" } });
  assert.equal(events.length, 2);
  assert(events.every(event => event.actorId === owner.id && event.workspaceId === team.id));
  assert(!JSON.stringify(events).includes("qvinv_"));
  const retry = await post({ emails, role: "admin" });
  assert(retry.rows.every(row => !row.invitation));
  for (const original of [...before, changed]) {
    const saved = await prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: original.id } });
    assert.equal(saved.token, original.token);
    assert.equal(saved.role, original.role);
  }
  const listed = await app.request(prefix, { headers });
  assert(!JSON.stringify(await listed.json()).includes("qvinv_"));
  assert.equal((await prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: pending.id } })).token, pending.token);
  const full = await post({ emails: Array.from({ length: 100 }, (_, i) => "person" + i + "@example.test") }, 201);
  assert(full.rows.every(row => row.invitation?.role === "viewer"));
  assert.equal(new Set(full.rows.map(row => row.invitation.token)).size, 100);
  assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: team.id } }), 4);
  console.log("Bulk invitations passed for 100 unique links, account and workspace isolation, preview, duplicate suppression and safe retries.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
