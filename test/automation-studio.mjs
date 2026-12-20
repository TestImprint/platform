import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const directory = await mkdtemp(join(tmpdir(), "testimprint-automation-"));
const database = join(directory, "fixture.db");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(),
  NODE_ENV: "test", REDIS_URL: "", RUN_QUEUE_WORKER_DISABLED: "1", CHECKPOINT_DISABLE: "1",
});
const originalFetch = globalThis.fetch;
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

  async function member(name, role, team) {
    const { id: userId } = await prisma.user.create({
      data: { email: name + "@example.test", password: "", workspace: name },
    });
    const workspaceId = team ?? (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role } });
    return { userId, workspaceId, token: await createSessionToken(userId, workspaceId) };
  }
  async function apiKey(actor, scope) {
    const token = "qvk_" + randomUUID();
    await prisma.apiKey.create({ data: {
      name: scope, prefix: token.slice(0, 8), userId: actor.userId, workspaceId: actor.workspaceId,
      scopes: JSON.stringify([scope]), tokenHash: hashOpaqueToken(token),
    } });
    return token;
  }
  const owner = await member("owner", "owner");
  const team = owner.workspaceId;
  const editor = await member("editor", "editor", team);
  const viewer = await member("viewer", "viewer", team);
  const other = await member("other", "owner");
  globalThis.fetch = async () => { throw new Error("Unexpected outbound request"); };
  async function request(path, body, actor = editor, expected = 200, method = body === undefined ? "GET" : "POST") {
    const res = await app.request(path.startsWith("/") ? path : "/api/automation-studio/" + path, {
      method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + (actor.token ?? actor) },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, expected, path + " " + text.slice(0, 300));
    return text ? JSON.parse(text) : null;
  }

  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "--quiet");
  const content = "test('First', async () => { throw new Error('never-execute-this'); }); test('Second', async () => {}); test('Third', async () => {});";
  await writeFile(join(directory, "shop.spec.ts"), content);
  git("add", "shop.spec.ts");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Fixture");
  await writeFile(join(directory, "shop.spec.ts"), "uncommitted");
  const snapshot = spawnSync(process.execPath, [join(process.cwd(), "scripts/automation-snapshot.mjs"), "playwright", "shop"], { cwd: directory, encoding: "utf8" });
  assert.equal(snapshot.status, 0, snapshot.stderr);
  const input = JSON.parse(snapshot.stdout);
  assert.equal(input.files[0].content, content);
  const preview = await request("repositories/preview", input);
  assert.deepEqual(preview.rows.map(r => r.state), ["added", "added", "added"]);
  await request("repositories/preview", input, viewer, 403);
  await request("repositories/preview", { ...input, files: [{ path: "../unsafe.ts", content }] }, editor, 400);
  const save = { ...input, revision: preview.revision };
  await request("repositories/accept", save);
  await request("repositories/accept", save, editor, 409);
  assert(!(await prisma.labRecord.findFirstOrThrow({ where: { kind: "automation.repository" } })).data.includes("never-execute-this"));
  const changed = { ...input, files: [{ path: "shop.spec.ts", content: content.replace("never-execute-this", "edit").replace("Second", "Renamed") }] };
  assert.deepEqual((await request("repositories/preview", changed)).rows.map(r => r.state), ["changed", "added", "same", "deleted"]);
  assert.equal((await request("repositories/preview", changed, other)).version, 0);
  const library = { source: input.source, project: input.project, files: input.files };
  const diff = await request("/api/sync/preview", library);
  const actions = diff.rows.map(row => ({ key: row.key, direction: "pull" }));
  assert.equal((await request("/api/sync/apply", { ...library, revision: diff.revision, actions })).pulled, 3);

  const mock = { name: "Receipt", method: "GET", delay: 10, status: 422, body: '{"synthetic":true}' };
  await request("mocks", mock, viewer, 403);
  await request("mocks", { ...mock, status: 302 }, editor, 400);
  await request("mocks", { ...mock, delay: 3001 }, editor, 400);
  await request("mocks", { ...mock, body: "invalid" }, editor, 400);
  const endpoint = await request("mocks", mock, editor, 201);
  assert(!JSON.stringify(await request("mocks")).includes("synthetic"));
  assert(!(await prisma.labRecord.findUniqueOrThrow({ where: { id: endpoint.id } })).data.includes("synthetic"));
  const path = "reply/" + endpoint.id;
  await request(path, undefined, other, 404);
  await request(path, undefined, viewer, 403);
  await request(path, undefined, await apiKey(editor, "read"), 403);
  await request(path, {}, editor, 405);
  assert.deepEqual(await request(path, undefined, await apiKey(editor, "run"), 422), { synthetic: true });
  await request("mocks/" + endpoint.id, undefined, editor, 200, "DELETE");
  await request(path, undefined, editor, 404);
  const old = await request("mocks", { ...mock, status: 204, body: "", method: "POST" }, editor, 201);
  await request("reply/" + old.id, {}, editor, 204);
  await prisma.labRecord.update({ where: { id: old.id }, data: { expiresAt: new Date(0) } });
  await request("reply/" + old.id, {}, editor, 410);

  const spec = route => ({ openapi: "3.0.3", paths: { [route]: { get: { responses: { 200: { description: "OK" } } } } } });
  const compare = await request("contracts/compare", { before: spec("/gone"), after: spec("/new") });
  assert.equal(compare.breaking, 1);
  assert(compare.changes.some(row => row.severity === "compatible"));
  await request("contracts/compare", { before: {}, after: spec("/new") }, editor, 400);

  const { inbox } = await request("/api/testing-services/inboxes", { name: "Synthetic", ttlMinutes: 60 }, owner, 201);
  const message = { inboxId: inbox.id, channel: "sms", kind: "otp", text: "Code is 123456", expected: "123456" };
  await request("messages/check", message, other, 404);
  await request("messages/check", message, viewer, 403);
  assert.equal((await request("messages/check", message)).matched, true);
  assert.equal((await request("messages/check", { ...message, expected: "000000" })).matched, false);
  assert.equal((await request("messages/check", { ...message, text: "No code" })).found, false);
  const expected = "https://example.test/verify";
  assert.equal((await request("messages/check", { ...message, channel: "email", kind: "url", expected, text: "Go to " + expected })).matched, true);

  const actor = { userId: editor.userId, workspaceId: team };
  const prerequisite = await prisma.flow.create({ data: { ...actor, name: "Setup", steps: "[]" } });
  const fragment = await prisma.flowFragment.create({ data: { ...actor, name: "Fragment", steps: "[]" } });
  const flow = await prisma.flow.create({ data: {
    ...actor, name: "Shop", dependencies: JSON.stringify([prerequisite.id]), fragmentIds: JSON.stringify([fragment.id]),
    steps: JSON.stringify([{ action: "api", api: { url: "https://service.test/orders?secret=never" } }]),
  } });
  const flowId = flow.id;
  const dataset = await prisma.testDataSet.create({ data: { ...actor, name: "Store" } });
  await prisma.suite.create({ data: {
    ...actor, name: "Smoke", suiteFlows: { create: { flowId } }, executionConfig: JSON.stringify({ dataSetId: dataset.id }),
  } });
  const test = await prisma.testCase.create({ data: {
    ...actor, title: "Confirm", flowId, steps: { create: { position: 1, instruction: "Confirm order" } },
  }, include: { steps: true } });
  for (const stepId of ["stale", test.steps[0].id]) await prisma.labRecord.create({ data: {
    workspaceId: team, kind: "case-library.shared", name: "Shared", data: JSON.stringify({ links: [{ caseId: test.id, stepId }] }),
  } });
  const graph = await request("flows/" + flowId + "/dependencies");
  assert.deepEqual(graph.services, ["https://service.test"]);
  assert.equal(graph.suites[0].dataset.name, "Store");
  assert.equal(graph.prerequisites[0].name, "Setup");
  assert.equal(graph.fragments[0].name, "Fragment");
  assert.equal(graph.cases[0].shared.length, 1);
  await request("flows/" + flowId + "/dependencies", undefined, other, 404);
  const createRun = (environment, status, id = flowId) => prisma.run.create({ data: {
    ...actor, flowId: id, targetUrl: "https://example.test", environment, status,
    stepResults: { create: { stepId: "a", stepIndex: 0, action: "api", selector: "", status, apiResult: JSON.stringify({ status: 200, request: { secret: "private" } }) } },
  } });
  const before = await createRun("stage", "passed");
  const after = await createRun("sandbox", "failed");
  const url = "runs/" + before.id + "/compare/";
  const comparison = await request(url + after.id, undefined, viewer);
  assert.equal(comparison.steps[0].after.http, 200);
  assert.equal(comparison.steps[0].before.status, "passed");
  assert(!JSON.stringify(comparison).includes("private"));
  await request(url + after.id, undefined, other, 404);
  await request(url + (await createRun("test", "passed", prerequisite.id)).id, undefined, editor, 400);
  assert.equal((await request("runs", undefined, other)).length, 0);
  console.log("Automation Studio passed for local Git, static sync, API mocks, contracts, simulated inboxes, run comparison and dependencies.");
} finally {
  globalThis.fetch = originalFetch;
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
