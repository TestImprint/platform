import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const directory = await mkdtemp(join(tmpdir(), "testimprint-sync-"));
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
  const admin = await member("admin", "admin", team);
  const editor = await member("editor", "editor", team);
  const viewer = await member("viewer", "viewer", team);
  const other = await member("other", "owner");

  const token = "fake-" + randomUUID();

  const remote = {
    suite: [{ id: 3, title: "Checkout" }, { id: 4, title: "Checkout cards", parent_id: 3 }],
    case: [{ id: 3, title: "Successful order", suite_id: 4, priority: 1, status: 0,
      steps: [{ action: "Submit order", expected_result: "Order placed" }] }],
  };
  const writes = [];
  let failure = 0;
  globalThis.fetch = async (url, init) => {
    const { origin, pathname } = new URL(url);
    if (origin !== "https://api.qase.io" || new Headers(init.headers).get("Token") !== token) throw new Error("Unexpected provider");
    const ok = result => Response.json({ status: true, result });
    if (pathname === "/v1/project/QA") return ok({ title: "Checkout", code: "QA" });
    if (pathname === "/v1/system_field") return new Response(null, { status: 403 });
    const [, , kind, project, id] = pathname.split("/");
    const items = remote[kind];
    if (project !== "QA" || !items) throw new Error("Unexpected endpoint");
    const item = items.find(i => String(i.id) === id);
    if (init.method === "GET") return ok(id ? item : { total: items.length, entities: items });
    const body = JSON.parse(init.body);
    writes.push({ kind, project, id, body });
    if (failure === "lost" && init.method === "POST") {
      items.push({ ...body, id: 999 });
      throw new Error("Connection closed");
    }
    if (failure) return new Response(token, { status: failure });
    if (init.method === "POST") {
      items.push({ ...body, id: 100 + items.length });
      return ok({ id: items.at(-1).id });
    }
    if (init.method !== "PATCH" || !item) throw new Error("Unexpected write");
    Object.assign(item, body);
    return ok({ id: item.id });
  };

  async function request(path, body, actor = editor, expected = 200, method = "POST") {
    const res = await app.request(path.startsWith("/") ? path : "/api/sync/" + path, {
      method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + (actor.token ?? actor) },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    assert(!text.includes(token));
    assert.equal(res.status, expected, path + " " + text.slice(0, 400));
    return JSON.parse(text);
  }
  const preview = input => request("preview", input);
  const apply = (input, p, actions, expected) => request("apply", { ...input, revision: p.revision, actions }, editor, expected);
  const choose = (row, direction = row.state) => ({ key: row.key, direction });
  const qase = { source: "qase", code: "QA" };
  const testProject = { source: "playwright", project: "Cart", files: [{ path: "test/cart.spec.ts",
    content: 'import {test} from "@playwright/test";\ntest.describe("Payments", () => {test("Card", async () => { throw new Error("Never execute"); });});' }] };
  await request("preview", testProject, viewer, 403);
  await request("preview", testProject, await apiKey(owner, "read"), 403);
  await request("preview", { ...testProject, files: [{ path: "../unsafe.ts", content: "" }] }, editor, 400);
  await request("download", { files: [{ path: "../unsafe.ts", content: "" }] }, editor, 400);
  await request("/api/qase/connection", { token, code: "QA" }, admin);
  await request("preview", qase, other, 409);
  const initial = await preview(qase);
  const first = initial.rows.find(r => r.kind === "case");
  assert.equal(first.dependsOn.length, 2);
  assert.equal(initial.rows.length, 3);
  assert.equal(writes.length, 0);
  remote.case[0].title = "New title";
  await apply(qase, initial, [choose(first)], 409);
  const refreshed = await preview(qase);
  assert.equal((await apply(qase, refreshed, [choose(first)])).pulled, 3);
  const after = await preview(qase);
  assert(after.rows.every(r => r.state === "same"));
  const order = after.rows.find(r => r.kind === "case").local;
  const nested = after.rows.find(r => r.local.title === "Checkout cards").local;
  const top = after.rows.find(r => r.local.title === "Checkout").local;
  assert.equal(order.parentId, nested.id);
  assert.equal(nested.parentId, top.id);
  await request("suites/" + top.id + "/parent", { parentId: nested.id }, editor, 409, "PUT");
  await request("suites/" + top.id + "/members", { caseIds: [order.id] }, other, 404, "PUT");
  await request("suites/" + top.id + "/members", { caseIds: [order.id] }, editor, 409, "PUT");
  const record = await prisma.testCase.findUniqueOrThrow({ where: { id: order.id } });
  assert.equal(record.externalId, "qase:QA:3");
  const update = (id, title) => request("/api/test-cases/" + id, { title }, editor, 200, "PATCH");
  await update(order.id, "Signed in order");
  const push = await preview(qase);
  const edited = push.rows.find(r => r.state === "push");
  assert.deepEqual(edited.changes, ["title"]);
  assert.equal((await apply(qase, push, [choose(edited)])).pushed, 1);
  assert.deepEqual(writes[0].body, { title: "Signed in order" });
  await apply(qase, push, [choose(edited)], 409);
  remote.case[0].title = "Changed remotely";
  await update(order.id, "Also changed here");
  const conflict = await preview(qase);
  const resolve = conflict.rows.find(r => r.state === "conflict");
  assert.ok(resolve);
  await apply(qase, conflict, [choose(resolve, "pull")]);
  assert.equal((await prisma.testCase.findUniqueOrThrow({ where: { id: order.id } })).title, remote.case[0].title);
  assert.equal(writes.length, 1);

  const local = await request("preview", testProject, await apiKey(editor, "write"));
  const card = local.rows.find(r => r.remote?.title === "Card");
  const imported = await apply(testProject, local, [choose(card)]);
  assert.equal(imported.pulled, 2);
  assert(imported.files[0].content.includes("Never execute"));
  assert(imported.files[0].content.includes("testimprint:v1"));
  const linked = { ...testProject, files: imported.files };
  const cardLocal = (await preview(linked)).rows.find(r => r.remote?.title === "Card");
  assert.equal(cardLocal.state, "same");
  const target = cardLocal.local.id;
  await update(target, "Visa");
  const changed = await preview(linked);
  const cardChange = changed.rows.find(r => r.local?.id === target);
  assert.equal(cardChange.state, "push");
  const downloaded = await apply(linked, changed, [choose(cardChange)]);
  assert(downloaded.files[0].content.includes("Visa"));
  assert(downloaded.files[0].content.includes("Never execute"));
  assert.equal((await preview(linked)).rows.find(r => r.local?.id === target).state, "conflict");
  const manuallyEdited = { ...testProject, files: downloaded.files.map(f => ({ ...f, content: f.content.replace("Visa", "Cash") })) };
  const pull = await preview(manuallyEdited);
  const newName = pull.rows.find(r => r.remote?.title === "Cash");
  assert.equal(newName.state, "pull");
  await apply(manuallyEdited, pull, [choose(newName)]);
  assert.equal((await prisma.testCase.findUniqueOrThrow({ where: { id: target } })).title, "Cash");
  assert.equal((await request("preview", testProject, other)).rows.filter(r => r.local).length, 0);

  const more = await preview(qase);
  const added = more.rows.find(r => r.local?.id === target);
  const published = await apply(qase, more, [choose(added)]);
  assert.deepEqual(published.errors, []);
  assert.equal(published.pushed, 2);
  assert.equal(remote.case.at(-1).suite_id, remote.suite.at(-1).id);
  assert.equal(remote.case.at(-1).title, "Cash");
  assert((await preview(qase)).rows.every(r => r.state === "same"));

  for (const source of ["junit", "xunit", "cypress", "playwright"]) {
    const input = { source, project: "All cases", files: [] };
    const fresh = await preview(input);
    const output = await apply(input, fresh, fresh.rows.map(r => choose(r)));
    assert.equal(output.pushed, 5);
    assert.equal(output.files.length, 1);
    const roundTrip = await preview({ ...input, files: output.files });
    assert(roundTrip.rows.every(r => r.state === "same"));
  }
  const blankExport = { ...testProject, files: [] };
  await update(target, "First change after import");
  const newExport = await preview(blankExport);
  await apply(blankExport, newExport, [choose(newExport.rows.find(r => r.local?.id === target))]);
  assert.equal((await preview(manuallyEdited)).rows.find(r => r.local?.id === target).state, "conflict");
  await update(target, "Cash");

  await prisma.suite.create({ data: { workspaceId: team, userId: editor.userId, name: "Created despite timeout" } });
  const uncertainSuite = await preview(qase);
  failure = "lost";
  const newSuite = uncertainSuite.rows.find(r => r.local?.title === "Created despite timeout");
  assert.equal((await apply(qase, uncertainSuite, [choose(newSuite)])).errors.length, 1);
  failure = 0;
  const recovery = await preview(qase);
  const candidate = recovery.rows.find(r => r.key === newSuite.key);
  assert.equal(candidate.state, "conflict");
  assert.equal(candidate.remote.id, "999");
  assert.equal(recovery.rows.filter(r => r.remote?.id === "999").length, 1);
  await apply(qase, recovery, [choose(candidate, "pull")]);
  assert.equal((await preview(qase)).rows.find(r => r.key === newSuite.key).state, "same");
  const memberPath = "suites/" + nested.id + "/members";
  await request(memberPath, { caseIds: [], previousCaseIds: [] }, editor, 409, "PUT");
  await request(memberPath, { caseIds: [], previousCaseIds: [order.id] }, editor, 200, "PUT");
  assert.equal((await prisma.testCase.findUniqueOrThrow({ where: { id: order.id } })).suiteId, null);
  await request(memberPath, { caseIds: [order.id] }, editor, 200, "PUT");
  await update(order.id, "Pending");
  failure = 422;
  const rejected = await preview(qase);
  assert.equal((await apply(qase, rejected, [choose(rejected.rows.find(r => r.state === "push"))])).errors.length, 1);
  failure = 503;
  const retry = await preview(qase);
  const attempt = choose(retry.rows.find(r => r.state === "push"));
  const uncertain = await apply(qase, retry, [attempt]);
  assert.equal(uncertain.pushed, 0);
  assert.match(uncertain.errors[0], /uncertain/);
  const blocked = await preview(qase);
  assert.equal(blocked.rows.find(r => r.key === attempt.key).state, "blocked");
  await apply(qase, blocked, [attempt], 400);
  remote.case.pop();
  assert.equal((await preview(qase)).rows.find(r => r.local?.id === target).state, "missing");
  assert.equal(await prisma.testCase.count({ where: { workspaceId: team } }), 2);

  // Nested Qase instructions are presentation metadata. They must survive
  // pulls without changing the sync payload, revision or case fingerprint.
  failure = 0;
  const hierarchy = { id: 42, title: "Payment details", priority: 1, status: 0, steps: [
    { action: "Card", steps: [{ action: "Submit", steps: [{ action: "Check", expected_result: "Accepted" }] }] },
    { action: "Return" },
  ] };
  remote.case.push(hierarchy);
  const hierarchyRow = p => p.rows.find(row => row.kind === "case" && row.remote?.id === "42");
  const previewNew = await preview(qase);
  assert.equal((await apply(qase, previewNew, [choose(hierarchyRow(previewNew), "pull")])).pulled, 1);
  const synced = await preview(qase);
  assert.equal(hierarchyRow(synced).state, "same");
  assert.ok(!JSON.stringify(synced).includes("qaseDepth"));
  const testCaseId = hierarchyRow(synced).local.id;
  const savedSteps = () => prisma.testCaseStep.findMany({ where: { testCaseId }, orderBy: { position: "asc" } });
  const originals = await savedSteps();
  assert.deepEqual(originals.map(s => s.qaseDepth), [0, 1, 2, 0]);
  await prisma.testCaseStep.updateMany({ where: { testCaseId }, data: { qaseDepth: null } });
  assert.equal((await preview(qase)).revision, synced.revision);
  hierarchy.title = "Card details";
  const titleChanged = await preview(qase);
  assert.deepEqual(hierarchyRow(titleChanged).changes, ["title"]);
  await apply(qase, titleChanged, [choose(hierarchyRow(titleChanged), "pull")]);
  assert.deepEqual(await savedSteps(), originals);
  hierarchy.steps[0].steps.push({ action: "Check balance" });
  const stepsChanged = await preview(qase);
  await apply(qase, stepsChanged, [choose(hierarchyRow(stepsChanged), "pull")]);
  assert.deepEqual((await savedSteps()).map(s => s.qaseDepth), [0, 1, 2, 1, 0]);
  assert.equal(hierarchyRow(await preview(qase)).state, "same");
  console.log("Qase sync preserved nested steps without changing flat comparisons or revisions.");
  console.log("Library sync passed for Qase, four local formats, conflicts, stale submissions, roles, nesting, file round trips, membership and uncertain writes.");
} finally {
  globalThis.fetch = originalFetch;
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
