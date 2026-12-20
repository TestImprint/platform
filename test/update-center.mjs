import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = await mkdtemp(join(tmpdir(), "testimprint-update-center-"));
const database = join(folder, "test.db");
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(),
  ENVIRONMENT_SECRET_KEY: randomUUID(), ENVIRONMENT_SECRET_KEY_ID: "default", ENVIRONMENT_SECRET_KEYRING: "{}",
  RUN_QUEUE_WORKER_DISABLED: "1", REDIS_URL: "", CHECKPOINT_DISABLE: "1",
  AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "", AI_MODEL: "", AI_BASE_URL: "https://unused.example.invalid",
  TESTIMPRINT_BUILD: "release-1", TESTIMPRINT_PREVIOUS_BUILD: "release-0",
  TESTIMPRINT_UPDATE_CATALOG: join(folder, "testimprint-updates.json"),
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
  async function member(name, team, permissions = {}) {
    const { id: userId } = await prisma.user.create({ data: { email: name + "@example.test", password: "", workspace: name } });
    const workspaceId = team ?? (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: {
      userId, workspaceId, role: team ? "viewer" : "owner", permissionOverrides: JSON.stringify(permissions),
    } });
    return { userId, workspaceId, token: await createSessionToken(userId, workspaceId) };
  }
  const owner = await member("owner");
  const { workspaceId } = owner;
  const viewer = await member("viewer", workspaceId);
  const manager = await member("manager", workspaceId, { "operations:manage": true });
  const other = await member("other");

  const endpoint = "/api/update-center";
  async function invoke(actor, body, status = 200) {
    const response = await app.request(endpoint + (body ? "/requests" : ""), {
      headers: { Authorization: "Bearer " + actor.token, "Content-Type": "application/json" },
      method: body ? "POST" : "GET", body: JSON.stringify(body),
    });
    const result = await response.text();
    assert.equal(response.status, status, result.slice(0, 240));
    return JSON.parse(result);
  }
  await invoke(viewer, undefined, 403);
  assert.equal((await invoke(manager)).state, "empty");
  const at = new Date().toISOString();
  const item = { action: "apply", build: "release-2", sha256: "a".repeat(64) };
  const rollback = { action: "rollback", build: "release-0", sha256: "b".repeat(64) };
  const catalog = {
    current: "release-1", previous: "release-0", updatedAt: at,
    available: [{ ...item, compatible: true }, { ...rollback, compatible: false }],
    history: [{ ...item, action: "stage", at, status: "staged" }],
  };
  const publish = value => writeFile(process.env.TESTIMPRINT_UPDATE_CATALOG, JSON.stringify(value));
  await publish({ ...catalog, current: "other" });
  assert.equal((await invoke(manager)).state, "stale");
  await publish({ ...catalog, available: [{ ...item, build: "../bad", compatible: true }] });
  assert.equal((await invoke(owner)).state, "invalid");
  await publish(catalog);
  const state = await invoke(manager);
  assert.equal(state.owner, false);
  assert.equal(state.available[0].sha256, item.sha256);
  const input = { ...item, current: catalog.current, confirm: true, workspaceId };
  await invoke(manager, input, 403);
  await invoke(viewer, input, 403);
  await invoke(other, input, 409);
  await invoke(owner, { ...input, command: "ignored" }, 400);
  await invoke(owner, { ...input, confirm: false }, 400);
  await invoke(owner, { ...input, sha256: "c".repeat(64) }, 409);
  await invoke(owner, { ...input, ...rollback }, 409);
  const receipt = await invoke(owner, input, 201);
  assert.equal((await invoke(manager)).requests[0].id, receipt.id);
  assert.equal((await invoke(other)).requests.length, 0);
  assert.equal(await prisma.auditEvent.count({ where: { workspaceId, action: "appliance.request" } }), 1);
  catalog.available[1].compatible = true;
  await publish(catalog);
  await invoke(owner, { ...input, ...rollback }, 201);

  console.log("Update center passed for operator catalog, owner receipts and workspace isolation.");
} finally {
  await prisma?.$disconnect();
  await rm(folder, { recursive: true, force: true });
}
