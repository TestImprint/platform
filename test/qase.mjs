import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const directory = await mkdtemp(join(tmpdir(), "testimprint-qase-"));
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
  const config = { token, code: "qa" };
  const external = [];
  let answer = "success";
  const received = Promise.withResolvers();
  const release = Promise.withResolvers();
  let title = "Sign in";
  const nestedSteps = [
    { action: "Start" },
    { action: "Sign in", steps: [
      { action: "Enter credentials", steps: [{ action: "Submit", expected_result: "Dashboard" }] },
      { action: "Open settings" },
    ] },
    { action: "Sign out", steps: [{ action: "Confirm" }] },
  ];
  const depths = [0, 0, 1, 2, 1, 0, 1];
  let duringNestingRead;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    const path = url.pathname;
    const data = init.body && JSON.parse(init.body);
    external.push({ path, query: url.searchParams, data });
    const ok = (result) => Response.json({ status: true, result });
    if (url.origin !== "https://api.qase.io" || new Headers(init.headers).get("Token") !== token) {
      return Response.json({ error: token }, { status: 401 });
    }
    if (path === "/v1/project/QA") return ok({ code: "QA", title: "QA team" });
    const item = { id: 12, title, priority: 1, tags: [{ title: "login" }], steps: [{ action: "Log in", expected_result: "Dashboard" }] };
    if (path === "/v1/case/QA" && url.searchParams.get("search") === "batch") {
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      const entities = Array.from({ length: Math.min(limit, Math.max(0, 836 - offset)) }, (_, index) => ({
        ...item, id: 1000 + offset + index, title: "Batch " + (offset + index), status: 0,
        steps: offset + index === 1 ? nestedSteps : item.steps,
        description: "Batch description", preconditions: null, postconditions: null,
      }));
      return ok({ total: 1000, filtered: 836, entities });
    }
    if (path === "/v1/case/QA" && url.searchParams.get("search") === "sparse") {
      return ok({ total: 1, entities: [{ id: 12, title }] });
    }
    if (path === "/v1/case/QA") return ok({ total: 1, entities: [item] });
    if (path === "/v1/case/QA/12") return ok(item);
    if (path === "/v1/case/QA/17") {
      await duringNestingRead?.();
      return ok({ ...item, id: 17, steps: nestedSteps });
    }
    if (path === "/v1/case/QA/14") return Response.json({ error: token }, { status: 429 });
    if (path.startsWith("/v1/result/QA/") && init.method === "POST") {
      if (answer === "hold") {
        received.resolve();
        await release.promise;
      }
      if (answer === "timeout") throw new Error(token);
      if (answer === "rejected") return Response.json({ error: token }, { status: 422 });
      return ok({ hash: "test-result", case_id: 12 });
    }
    return Response.json({ error: token }, { status: 404 });
  };

  async function request(actor, path, method = "GET", body, expected = 200) {
    const result = await app.request(path.startsWith("/") ? path : "/api/qase/" + path, {
      method, body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + (actor.token ?? actor) },
    });
    const raw = await result.text();
    assert.ok(!raw.includes(token) && !raw.includes("encryptedToken"), "Credentials leaked in response");
    assert.equal(result.status, expected, method + " " + path + " " + raw);
    return raw ? JSON.parse(raw) : null;
  }

  const listing = "cases?code=QA&search=sign%20in&offset=0";
  const selection = { code: "QA", caseIds: [12] };
  const source = await request(editor, "/api/test-cases/io/sources");
  assert.equal(source.sources.find((item) => item.id === "qase").status, "ready");
  assert.equal((await request(owner, "connection")).connection, null);
  await request(viewer, listing, "GET", undefined, 403);
  await request(editor, "connection", "POST", config, 403);
  await request(editor, "verify", "POST", {}, 403);
  await request(editor, "connection", "DELETE", undefined, 403);
  await request(owner, "connection", "POST", { ...config, code: "../test" }, 400);
  await request(owner, "connection", "POST", { ...config, token: "bad\nheader" }, 400);
  await request(await apiKey(owner, "write"), "connection", "POST", config, 403);
  await request(await apiKey(owner, "read"), listing, "GET", undefined, 403);
  await request(await apiKey(owner, "run"), "import", "POST", selection, 403);
  assert.equal(external.length, 0);

  const { connection } = await request(admin, "connection", "POST", config);
  assert.deepEqual(connection, { enabled: true, code: "QA", title: "QA team", updatedAt: connection.updatedAt });
  assert.equal((await request(other, "connection")).connection, null);
  assert.deepEqual((await request(viewer, "connection")).connection, connection);
  const encrypted = await prisma.qaseConnection.findUniqueOrThrow({ where: { workspaceId: team } });
  assert.ok(!encrypted.encryptedToken.includes(token));
  await request(admin, "connection", "POST", { ...config, token: "invalid" }, 502);
  await request(owner, "verify", "POST", {});
  await request(owner, "connection", "PATCH", { enabled: false });
  const before = external.length;
  await request(editor, listing, "GET", undefined, 409);
  await request(editor, "import", "POST", selection, 409);
  await request(editor, "import", "POST", { ...selection, caseIds: [12, 12] }, 400);
  assert.equal(external.length, before);
  await request(owner, "connection", "PATCH", { enabled: true });
  await request(editor, "cases?code=OTHER", "GET", undefined, 409);
  const page = await request(editor, listing);
  assert.deepEqual(page.cases, [{ id: 12, title, priority: "high", steps: 1, existing: false }]);
  assert.equal(external.at(-1).query.get("search"), "sign in");
  assert.equal(external.at(-1).query.get("limit"), "20");
  await request(viewer, "import", "POST", selection, 403);
  const summary = await request(editor, "import", "POST", { ...selection, caseIds: [12, 13] });
  assert.equal(summary.created, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.errors.length, 1);
  assert.equal((await request(editor, listing)).cases[0].existing, true);
  const original = await prisma.testCase.findFirstOrThrow({ where: { workspaceId: team, externalId: "qase:QA:12" } });
  const testCaseId = original.id;
  const local = "/api/test-cases/" + testCaseId;
  const result = await request(editor, local + "/results", "POST", { status: "failed", notes: "Local confidential details" }, 201);
  const callsBeforeLimit = external.length;
  const throttled = await request(editor, "import", "POST", { ...selection, caseIds: [12, 14, 15, 16] });
  assert.equal(throttled.skipped, 4);
  assert.equal(throttled.stopped, true);
  assert.deepEqual(throttled.errors.map(({ index }) => index), [1, 2, 3]);
  assert.match(throttled.errors[1].message, /Not attempted/);
  assert.match(throttled.errors[0].message, /rate limit/);
  assert.equal(external.length, callsBeforeLimit + 1);
  title = "Account login";
  assert.equal((await request(editor, "import", "POST", selection)).skipped, 1);
  assert.equal((await request(editor, local)).title, "Sign in");
  assert.equal((await request(editor, "import", "POST", { ...selection, replaceMatching: true })).replaced, 1);
  const updated = await request(editor, local);
  assert.equal(updated.results[0].id, result.id);
  assert.equal(updated.title, title);
  assert.equal(updated.steps.length, 1);
  assert.equal(updated.steps[0].expectedResult, "Dashboard");
  assert.equal(updated.qaseCaseId, 12);

  // Reproduce a large project entirely in the disposable database.
  const pin = { workspaceId: team, connectionUpdatedAt: (await request(editor, "connection")).connection.updatedAt };
  const batch = {
    ...pin, code: "QA", page: { offset: 0, limit: 100, search: "batch" }, caseIds: [1000, 1001],
  };
  const invalidBefore = external.length;
  const stale = new Date(0).toISOString();
  await request(viewer, "import", "POST", batch, 403);
  await request(editor, listing + "&limit=101", "GET", undefined, 400);
  await request(editor, listing + "&limit=0", "GET", undefined, 400);
  await request(editor, listing + "&workspaceId=" + other.workspaceId, "GET", undefined, 409);
  await request(editor, listing + "&connectionUpdatedAt=" + stale, "GET", undefined, 409);
  await request(editor, "import", "POST", { ...batch, connectionUpdatedAt: stale }, 409);
  await request(editor, "import", "POST", { ...batch, code: "OTHER" }, 409);
  await request(editor, "import", "POST", { ...batch, workspaceId: other.workspaceId }, 409);
  await request(editor, "import", "POST", { ...batch, workspaceId: undefined }, 400);
  await request(editor, "import", "POST", { ...batch, connectionUpdatedAt: undefined }, 400);
  await request(editor, "import", "POST", { ...batch, caseIds: [1000, 1000] }, 400);
  await request(editor, "import", "POST", { ...batch, page: { offset: 0, limit: 1 } }, 400);
  await request(editor, "import", "POST", { ...batch, caseIds: Array.from({ length: 101 }, (_, i) => i + 1000) }, 400);
  await request(editor, "import", "POST", { ...selection, caseIds: Array.from({ length: 21 }, (_, i) => i + 1) }, 400);
  assert.equal(external.length, invalidBefore);

  const bulkQuery = new URLSearchParams({ ...pin, code: "QA", search: "batch", offset: "0", limit: "100" });
  const preview = await request(editor, "cases?" + bulkQuery);
  assert.equal(preview.total, 836);
  assert.equal(preview.limit, 100);
  assert.equal(preview.cases.length, 100);
  assert.deepEqual(preview.cases[0], { id: 1000, title: "Batch 0", priority: "high", steps: 1, existing: false });
  const bulkWhere = { workspaceId: team, qaseCaseId: { gte: 1000 } };
  await request(editor, "import", "POST", { ...batch, caseIds: [1000, 1100] }, 409);
  assert.equal(await prisma.testCase.count({ where: bulkWhere }), 0);
  const batchBefore = external.length;
  for (let offset = 0; offset < 836; offset += 100) {
    const caseIds = Array.from({ length: Math.min(100, 836 - offset) }, (_, i) => 1000 + offset + i);
    const imported = await request(editor, "import", "POST", { ...batch, page: { ...batch.page, offset }, caseIds });
    assert.deepEqual(imported, {
      sourceType: "qase", total: caseIds.length, created: caseIds.length, replaced: 0, skipped: 0, errors: [],
    });
  }
  assert.equal(external.length, batchBefore + 9);
  assert.ok(external.slice(batchBefore).every(({ path }) => path === "/v1/case/QA"));
  assert.equal(await prisma.testCase.count({ where: bulkWhere }), 836);
  const bulkNested = await prisma.testCase.findFirstOrThrow({
    where: { workspaceId: team, qaseCaseId: 1001 }, include: { steps: { orderBy: { position: "asc" } } },
  });
  assert.deepEqual(bulkNested.steps.map(s => s.qaseDepth), depths);
  assert.equal(await prisma.testCase.count({ where: { ...bulkWhere, workspaceId: other.workspaceId } }), 0);
  assert.equal((await request(editor, "cases?" + bulkQuery)).cases.every((item) => item.existing), true);
  assert.equal((await request(editor, "import", "POST", batch)).skipped, 2);
  const subset = await request(editor, "import", "POST", { ...batch, caseIds: [1002, 1000], replaceMatching: true });
  assert.deepEqual(subset, { sourceType: "qase", total: 2, created: 0, replaced: 2, skipped: 0, errors: [] });
  const sparse = await request(editor, "import", "POST", {
    ...pin, ...selection, replaceMatching: true, page: { offset: 0, limit: 1, search: "sparse" },
  });
  assert.equal(sparse.replaced, 1);
  assert.equal(external.at(-1).path, "/v1/case/QA/12");
  assert.equal((await request(editor, local)).steps[0].expectedResult, "Dashboard");
  console.log("Qase bulk import passed for 836 simulated cases in nine pages.");

  const receipts = "cases/" + testCaseId + "/publications";
  const publication = { code: "QA", testCaseId, resultId: result.id, runId: 19 };
  await request(other, receipts, "GET", undefined, 404);
  await request(other, "connection", "POST", config);
  await request(other, "publish", "POST", publication, 404);
  await request(viewer, "publish", "POST", publication, 403);
  await request(editor, "publish", "POST", { ...publication, runId: -1 }, 400);
  await request(editor, "publish", "POST", { ...publication, resultId: "other" }, 404);
  await request(editor, "publish", "POST", { ...publication, status: "passed" }, 400);
  await request(editor, "publish", "POST", { ...publication, code: "OTHER" }, 409);
  const fake = await prisma.testCase.create({ data: {
    workspaceId: team, userId: editor.userId, title: "From JSON", externalId: "qase:QA:999",
  } });
  const fakeResult = await request(editor, "/api/test-cases/" + fake.id + "/results", "POST", { status: "passed" }, 201);
  await request(editor, "publish", "POST", { ...publication, testCaseId: fake.id, resultId: fakeResult.id }, 409);

  // Direct imports retain hierarchy. Simulate legacy flat data and verify
  // explicit recovery never rewrites content, IDs, or definition history.
  assert.equal((await request(editor, "import", "POST", { code: "QA", caseIds: [17] })).created, 1);
  const nested = await prisma.testCase.findFirstOrThrow({ where: { workspaceId: team, qaseCaseId: 17 } });
  const restore = "cases/" + nested.id + "/restore-nesting";
  const detail = "/api/test-cases/" + nested.id;
  const readSteps = async () => (await request(editor, detail)).steps;
  const revisions = () => prisma.definitionRevision.findMany({ where: { workspaceId: team, entityId: nested.id } });
  const verified = await readSteps();
  assert.deepEqual(verified.map(s => s.qaseDepth), depths);
  const historyBefore = await revisions();
  assert.equal(historyBefore.length, 1);
  assert.ok(!historyBefore[0].definition.includes("qaseDepth"));
  await prisma.testCaseStep.updateMany({ where: { testCaseId: nested.id }, data: { qaseDepth: null } });
  const beforeRestore = external.length;
  await request(viewer, restore, "POST", {}, 403);
  await request(await apiKey(editor, "read"), restore, "POST", {}, 403);
  await request(other, restore, "POST", {}, 404);
  await request(editor, "cases/" + fake.id + "/restore-nesting", "POST", {}, 409);
  const flat = await readSteps();
  assert.ok(flat.every(s => s.qaseDepth === null));
  assert.equal(external.length, beforeRestore, "Reading cases and rejected restores must stay local");
  // A concurrent edit to an expected result must be caught after the provider read.
  const changedId = flat[3].id;
  duringNestingRead = () => prisma.testCaseStep.update({ where: { id: changedId }, data: { expectedResult: "Local result" } });
  await request(editor, restore, "POST", {}, 409);
  duringNestingRead = undefined;
  const changed = await readSteps();
  assert.equal(changed[3].expectedResult, "Local result");
  assert.ok(changed.every(s => s.qaseDepth === null));
  await prisma.testCaseStep.update({ where: { id: changedId }, data: { expectedResult: "Dashboard", position: 8 } });
  await request(editor, restore, "POST", {}, 409);
  assert.ok((await readSteps()).every(s => s.qaseDepth === null));
  await prisma.testCaseStep.update({ where: { id: changedId }, data: { position: 3 } });
  const reads = external.length;
  const restored = await request(editor, restore, "POST");
  assert.equal(external.length, reads + 1);
  assert.equal(external.at(-1).path, "/v1/case/QA/17");
  assert.deepEqual(restored.steps, verified.map(({ id, position, instruction, expectedResult, qaseDepth }) =>
    ({ id, position, instruction, expectedResult, qaseDepth })));
  assert.deepEqual(await readSteps(), verified);
  assert.deepEqual(await revisions(), historyBefore);
  await request(editor, detail + "/steps/" + flat[1].id, "DELETE", undefined, 204);
  const promoted = await readSteps();
  assert.deepEqual(promoted.map(s => s.qaseDepth), [0, 0, 1, 0, 0, 1]);
  assert.deepEqual(promoted.map(s => s.id), flat.filter(s => s.id !== flat[1].id).map(s => s.id));
  await request(editor, restore, "POST", {}, 409);
  assert.deepEqual(await readSteps(), promoted);
  console.log("Qase step nesting passed for direct and bulk imports, guarded restoration and parent deletion.");

  const sent = () => external.filter((row) => row.path.startsWith("/v1/result/"));
  assert.equal(sent().length, 0);
  const publish = (runId, expected) => request(editor, "publish", "POST", { ...publication, runId }, expected);
  answer = "hold";
  const started = publish(19);
  await Promise.race([received.promise, started]);
  try {
    assert.equal((await request(viewer, receipts)).publications[0].status, "pending");
    await publish(19, 409);
  } finally {
    release.resolve();
  }
  assert.equal((await started).duplicate, false);
  assert.equal((await publish(19)).duplicate, true);
  assert.equal(sent().length, 1);
  assert.equal(sent()[0].path, "/v1/result/QA/19");
  assert.deepEqual(sent()[0].data, { case_id: 12, status: "failed" });
  answer = "rejected";
  await publish(20, 502);
  answer = "success";
  assert.equal((await publish(20)).duplicate, false);
  answer = "timeout";
  await publish(21, 502);
  await publish(21, 409);
  assert.equal(sent().length, 4);
  const history = await request(viewer, receipts);
  assert.equal(history.connected, true);
  assert.deepEqual(history.publications.map((p) => p.status).sort(), ["sent", "sent", "unknown"]);
  assert.equal((await request(owner, "connection", "DELETE")).connection, null);
  assert.equal((await request(owner, receipts)).connected, false);
  await publish(20, 404);
  await request(admin, "connection", "POST", config);
  assert.equal((await publish(20)).duplicate, true);
  await publish(21, 409);
  assert.equal(sent().length, 4);
  const audit = await prisma.auditEvent.findMany({ where: { workspaceId: team, targetType: "qase" } });
  assert.ok(audit.length > 0 && !JSON.stringify(audit).includes(token));
  console.log("Qase workspace permissions, imports, result privacy and delivery safeguards passed.");
} finally {
  globalThis.fetch = originalFetch;
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
