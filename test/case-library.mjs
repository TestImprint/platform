import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { emptyFilter } from "../src/lib/case-library.ts";

const directory = await mkdtemp(join(tmpdir(), "testimprint-case-library-"));
const database = join(directory, "fixture.db");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(),
  NODE_ENV: "test", REDIS_URL: "", RUN_QUEUE_WORKER_DISABLED: "1", CHECKPOINT_DISABLE: "1",
});
let prisma;
try {
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { encoding: "utf8" });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { caseLibraryRoutes } = await import("../src/server/routes/case-library.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const app = new Hono().route("/api/case-library", caseLibraryRoutes);

  async function member(name, role, team) {
    const { id: userId } = await prisma.user.create({ data: { email: name + "@example.test", password: "", workspace: name } });
    const workspaceId = team ?? (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role } });
    return { userId, workspaceId, token: await createSessionToken(userId, workspaceId) };
  }
  const owner = await member("owner", "owner");
  const { workspaceId, userId } = owner;
  const editor = await member("editor", "editor", workspaceId);
  const admin = await member("admin", "admin", workspaceId);
  const viewer = await member("viewer", "viewer", workspaceId);
  const other = await member("other", "owner");
  async function request(path = "", body, actor = owner, expected = 200) {
    const response = await app.request("/api/case-library" + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Cookie: "session=" + actor.token },
      body: body ? JSON.stringify({ workspaceId: actor.workspaceId, ...body }) : undefined,
    });
    const text = await response.text();
    assert.equal(response.status, expected, path + " " + text.slice(0, 300));
    if (expected < 300) return JSON.parse(text);
  }
  const change = (action, actor, expected) => request("/change", { action }, actor, expected);
  const c1 = await prisma.testCase.create({ data: { workspaceId, userId, title: "First", steps: { create: { instruction: 'Expect "poll toBe"', position: 0 } } } });
  const c2 = await prisma.testCase.create({ data: { workspaceId, userId, title: "Second" } });
  const foreign = await prisma.testCase.create({ data: { workspaceId: other.workspaceId, userId: other.userId, title: "Other" } });
  const pin = ({ id, revision }) => ({ id, revision });
  const get = async id => (await request()).cases.find(row => row.id === id);
  const pins = async () => (await request()).cases.map(pin);
  const root = await request("/folders", { name: "Checkout", parentId: null });
  const child = await request("/folders", { name: "Cards", parentId: root.id });
  await request("/folders", { name: "Checkout", id: root.id, parentId: child.id }, owner, 400);
  await request("/folders", { name: "Leak", parentId: root.id }, other, 404);
  await request("/views", { name: "Mine", filter: emptyFilter, shared: false }, viewer, 201);
  await request("/views", { name: "Bad", filter: emptyFilter, shared: true }, viewer, 403);
  await request("/views", { name: "Team", filter: emptyFilter, shared: true }, editor, 201);
  assert.equal((await request()).views.length, 1);
  assert.equal((await request("", undefined, viewer)).views.length, 2);
  assert.equal((await request("", undefined, other)).views.length, 0);
  assert((await get(c1.id)).health.includes("missing"));
  assert((await get(c1.id)).health.includes("automation"));
  assert((await get(c2.id)).health.includes("incomplete"));

  const before = await pins();
  const edit = { op: "edit", cases: before, patch: { priority: "critical", addTags: ["smoke"], assigneeId: editor.userId, suiteId: child.id, automationStatus: "To be automated" } };
  await change(edit, viewer, 403);
  await change({ ...edit, cases: [...before, { id: foreign.id, revision: "x".repeat(64) }] }, owner, 404);
  await change({ ...edit, patch: { assigneeId: other.userId } }, owner, 400);
  assert.equal((await get(c2.id)).priority, "medium");
  await change(edit, editor);
  await change(edit, editor, 409);
  assert((await request()).cases.every(row => row.priority === "critical" && row.suiteId === child.id && row.assigneeId === editor.userId && JSON.parse(row.tags).includes("smoke")));

  const field = { op: "createField", name: "Browser", required: true, options: ["Safari", "Firefox"] };
  await change(field, editor, 403);
  const { id: fieldId } = await change(field);
  const move = async (move, actor, expected) => change({ op: "review", target: pin(await get(c1.id)), move }, actor, expected);
  await move("submit", editor, 400);
  await change({ op: "edit", cases: await pins(), patch: { fields: { [fieldId]: "Unknown" } } }, owner, 400);
  await change({ op: "edit", cases: await pins(), patch: { fields: { [fieldId]: "Safari" } } });
  await move("submit", owner);
  await move("approve", owner, 403);
  await move("approve", editor, 403);
  await move("approve", admin);
  await move("publish", owner);
  assert.equal((await get(c1.id)).review.stage, "published");
  assert.equal((await get(c1.id)).status, "active");
  await prisma.testCase.update({ where: { id: c1.id }, data: { title: "Changed" } });
  assert.equal((await get(c1.id)).review.stage, "draft");
  assert((await get(c1.id)).health.includes("changed"));
  await move("publish", owner, 409);

  const template = { name: "Sign in", instruction: "Log in", expectedResult: "Home" };
  const shared = await change({ op: "newShared", ...template });
  await change({ op: "attach", id: shared.id, version: 1, cases: await pins() });
  const update = { op: "editShared", id: shared.id, version: 2, ...template, instruction: "Sign in with SSO" };
  await change(update, other, 409);
  await change(update);
  assert.equal(await prisma.testCaseStep.count({ where: { instruction: update.instruction } }), 2);
  assert(await prisma.definitionRevision.count({ where: { entityId: c1.id } }) >= 4);
  const links = (await request()).shared[0].links;
  await prisma.testCaseStep.update({ where: { id: links[1].stepId }, data: { instruction: "Local change" } });
  await change({ ...update, version: 3, instruction: "New" }, owner, 409);
  assert.equal(await prisma.testCaseStep.count({ where: { instruction: "New" } }), 0);
  await change({ op: "detach", id: shared.id, version: 3, caseId: links[1].caseId });
  await change({ ...update, version: 4, instruction: "New" });
  assert.equal(await prisma.testCaseStep.count({ where: { instruction: "New" } }), 1);
  assert.equal(await prisma.testCaseStep.count({ where: { instruction: "Local change" } }), 1);
  await prisma.testCase.createMany({ data: Array.from({ length: 834 }, (_, i) => ({
    workspaceId, userId, title: "Checkout " + i, externalId: "qase:SHOP:" + (i + 1),
  })) });
  const all = await pins();
  assert.equal(all.length, 836);
  await change({ op: "edit", cases: all, patch: { priority: "high", addTags: ["mobile"] } });
  assert.equal(await prisma.testCase.count({ where: { workspaceId, priority: "high", tags: { contains: "mobile" } } }), 836);
  console.log("Case library passed for folders, filters, bulk updates, permissions, reviews, shared steps and conflicts.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
