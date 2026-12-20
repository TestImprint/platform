import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "testimprint-case-files-"));
const database = join(directory, "fixture.db");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(),
  NODE_ENV: "test", REDIS_URL: "", RUN_QUEUE_WORKER_DISABLED: "1", CHECKPOINT_DISABLE: "1",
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

  async function member(name, team, grants = {}) {
    const { id: userId } = await prisma.user.create({ data: { email: name + "@example.test", password: "", workspace: name } });
    const workspaceId = team ?? (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: {
      userId, workspaceId, role: team ? "viewer" : "owner", permissionOverrides: JSON.stringify(grants),
    } });
    return { userId, workspaceId, token: await createSessionToken(userId, workspaceId) };
  }
  const owner = await member("owner");
  const { workspaceId, userId } = owner;
  const limited = await member("writer", workspaceId, { "cases:write": true });
  const viewer = await member("viewer", workspaceId);
  const other = await member("other");

  async function request(actor, path, expected, body) {
    const result = await app.request("/api/test-cases/" + path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + actor.token },
    });
    const text = await result.text();
    assert.equal(result.status, expected, path + " " + text.slice(0, 500));
    return { text, headers: result.headers };
  }
  async function upload(actor, body, expected = 200) {
    return JSON.parse((await request(actor, "io/import", expected, body)).text);
  }
  const preview = (actor, body) => upload(actor, { ...body, preview: true });
  const formats = {
    playwright: ".spec.js", "playwright-ts": ".spec.ts", cypress: ".cy.js", pytest: ".py",
    "xunit-csharp": ".cs", nunit: ".cs", mstest: ".cs", junit: ".junit.xml", xunit: ".xunit.xml",
  };
  async function download(format, params = {}) {
    const { text, headers } = await request(owner, "io/export?" + new URLSearchParams({ format, ...params }), 200);
    const path = /^attachment; filename="([^"]+)"$/.exec(headers.get("Content-Disposition"))?.[1];
    assert.ok(path?.endsWith(formats[format]), format + " attachment extension");
    assert.equal(headers.get("Cache-Control"), "no-store");
    assert.ok(headers.get("Content-Type").startsWith(path.endsWith(".xml") ? "application/xml" : "text/plain"));
    return { sourceType: format, files: [{ path, content: text }] };
  }
  const sources = JSON.parse((await request(owner, "io/sources", 200)).text).sources;
  for (const id of Object.keys(formats)) assert.equal(sources.find(s => s.id === id)?.status, "ready", id);
  const stepFields = { position: true, instruction: true, expectedResult: true };
  const steps = { orderBy: { position: "asc" }, select: stepFields };
  const getCase = id => prisma.testCase.findUniqueOrThrow({ where: { id }, include: { steps } });
  async function counts() {
    const where = { workspaceId };
    return [await prisma.testCase.count({ where }), await prisma.suite.count({ where }), await prisma.definitionRevision.count({ where })];
  }
  function check(result, created, replaced, skipped, suitesCreated) {
    assert.deepEqual([result.created, result.replaced, result.skipped, result.suitesCreated, result.total],
      [created, replaced, skipped, suitesCreated, created + replaced + skipped]);
    assert.deepEqual(result.errors, []);
  }

  const input = {
    sourceType: "playwright",
    files: [
      { path: "accounts/pay.spec.js", content: [
        'import { test } from "@playwright/test";',
        'throw new Error("This uploaded module must never run");',
        'test.describe("Checkout", () => {',
        '  test.describe("Card", () => {',
        '    test("Purchase", async () => {',
        '      await test.step("Choose card", async () => {});',
        '      await test.step("Confirm", async () => {});',
        '    });',
        '  });',
        '});',
      ].join("\n") },
      { path: "other/pay.spec.js", content: 'test.describe("Returns", () => { test.skip("Purchase", () => {}); });' },
    ],
  };
  await upload(viewer, { ...input, preview: true }, 403);
  await upload(viewer, input, 403);
  await upload(limited, { ...input, includeSuites: true }, 403);
  await upload(owner, { sourceType: "pytest", fileContent: "def helper(): pass" }, 400);
  await upload(owner, { sourceType: "pytest", files: [{ path: "../bad.py", content: "def test_ok(): pass" }] }, 400);
  await upload(owner, { ...input, files: [input.files[0], input.files[0]] }, 400);
  const before = await preview(limited, input);
  assert.deepEqual(before.cases.map(row => [row.title, row.file, row.suite, row.steps, row.existing, row.protected]), [
    ["Purchase", "accounts/pay.spec.js", "Checkout / Card", 2, false, false],
    ["Purchase", "other/pay.spec.js", "Returns", 0, false, false],
  ]);
  assert.deepEqual(await preview(owner, input), before);
  const [first, second] = before.cases.map(row => row.id);
  assert.notEqual(first, second);
  const selected = { ...input, includeSuites: true, caseIds: [first], revision: before.revision };
  for (const caseIds of [[], ["missing"], [first, first]]) await upload(owner, { ...selected, caseIds }, 400);
  await upload(owner, { ...selected, revision: undefined }, 409);
  await upload(other, selected, 409);
  assert.deepEqual(await counts(), [0, 0, 0], "Preview and denied imports made no changes");

  check(await upload(owner, selected), 1, 0, 0, 2);
  assert.deepEqual(await counts(), [1, 2, 1]);
  const saved = await prisma.testCase.findFirstOrThrow({
    where: { workspaceId }, include: { steps, suite: { include: { parent: true } } },
  });
  assert.equal(saved.externalId, "spec:" + first);
  assert.equal(saved.suite.name, "Card");
  assert.equal(saved.suite.parent.name, "Checkout");
  assert.equal(saved.status, "active");
  assert.equal(saved.priority, "medium");
  assert.deepEqual(saved.steps, [
    { position: 0, instruction: "Choose card", expectedResult: null },
    { position: 1, instruction: "Confirm", expectedResult: null },
  ]);
  await upload(owner, selected, 409);
  const next = await preview(owner, input);
  assert.deepEqual(next.cases.map(row => [row.id, row.existing]), [[first, true], [second, false]]);
  check(await upload(limited, input), 1, 0, 1, 0);
  check(await upload(owner, input), 0, 0, 2, 0);
  const loose = await prisma.testCase.findFirstOrThrow({ where: { workspaceId, externalId: "spec:" + second } });
  assert.equal(loose.suiteId, null);
  assert.equal(loose.status, "draft");
  assert.equal(loose.userId, limited.userId);
  assert.deepEqual(await counts(), [2, 2, 2]);

  const edit = structuredClone(input);
  edit.files[0].content = edit.files[0].content.replace("Confirm", "Approve");
  const stale = await preview(owner, input);
  const changed = await preview(owner, edit);
  assert.equal(changed.cases[0].id, first);
  const replace = { ...edit, caseIds: [first], replaceMatching: true };
  await upload(owner, replace, 409);
  await upload(owner, { ...replace, revision: stale.revision }, 409);
  await prisma.testCase.update({ where: { id: saved.id }, data: { title: "Edited concurrently" } });
  await upload(owner, { ...replace, revision: changed.revision }, 409);
  assert.equal((await getCase(saved.id)).title, "Edited concurrently");
  const fresh = await preview(owner, edit);
  assert.equal(fresh.cases[0].existingTitle, "Edited concurrently");
  check(await upload(owner, { ...replace, revision: fresh.revision, includeSuites: true }), 0, 1, 0, 0);
  const updated = await getCase(saved.id);
  assert.equal(updated.title, "Purchase");
  assert.equal(updated.suiteId, saved.suiteId);
  assert.deepEqual(updated.steps, [saved.steps[0], { ...saved.steps[1], instruction: "Approve" }]);
  const history = await prisma.definitionRevision.findMany({ where: { workspaceId, entityId: saved.id }, orderBy: { version: "asc" } });
  assert.deepEqual(history.map(r => JSON.parse(r.definition).title), ["Purchase", "Edited concurrently", "Purchase"]);
  const beforeStep = await preview(owner, edit);
  await request(limited, saved.id + "/steps", 201, { instruction: "New manual step" });
  await upload(owner, { ...replace, revision: beforeStep.revision }, 409);
  assert.equal((await getCase(saved.id)).steps.at(-1).instruction, "New manual step");

  // The same source in a different workspace has no local matches.
  const isolated = await preview(other, edit);
  assert.ok(isolated.cases.every(row => !row.existing));
  check(await upload(other, { ...edit, includeSuites: true }), 2, 0, 0, 3);
  const foreign = await prisma.testCase.findFirstOrThrow({ where: { workspaceId: other.workspaceId, externalId: saved.externalId } });
  await prisma.testCase.update({ where: { id: foreign.id }, data: { title: "Other workspace only" } });
  await request(owner, "io/export?format=pytest&suiteId=" + foreign.suiteId, 404);
  await request(owner, "io/export?format=pytest&ids=" + foreign.id, 400);
  const subset = await download("pytest", { ids: [saved.id, foreign.id].join(",") });
  assert.deepEqual((await preview(owner, subset)).cases.map(row => row.id), [first]);
  const suiteOnly = await download("junit", { suiteId: saved.suiteId });
  assert.deepEqual((await preview(owner, suiteOnly)).cases.map(row => row.id), [first]);

  const manual = await prisma.testCase.create({ data: {
    workspaceId, userId, suiteId: saved.suiteId, title: 'Refund "card" & cash', description: "Keep <receipt> */\nNext",
    status: "archived", priority: "critical", tags: '["urgent","returns"]',
    steps: { create: [{ position: 0, instruction: "Refund <amount>", expectedResult: "Balance restored & email sent" }] },
  } });
  const qase = await prisma.testCase.create({ data: {
    workspaceId, userId, title: "Protected", externalId: "qase:QA:12", qaseCaseId: 12,
  } });
  const linked = await download("pytest", { ids: qase.id });
  linked.files[0].content = linked.files[0].content.replaceAll("Protected", "Changed");
  const locked = await preview(owner, linked);
  assert.equal(locked.cases[0].protected, true);
  assert.equal(locked.cases[0].existing, true);
  assert.equal(locked.cases[0].title, "Changed");
  assert.equal(locked.cases[0].existingTitle, "Protected");
  check(await upload(owner, { ...linked, revision: locked.revision, replaceMatching: true }), 0, 0, 1, 0);
  assert.deepEqual(await getCase(qase.id), { ...qase, steps: [] });

  // Cross-workspace reimport checks the actual stored fields, including metadata hidden in preview.
  const fields = { title: true, description: true, priority: true, status: true, tags: true, steps };
  const expected = await prisma.testCase.findUniqueOrThrow({ where: { id: manual.id }, select: fields });
  for (const format of Object.keys(formats)) {
    const file = await download(format);
    const content = file.files[0].content;
    assert.ok(!content.includes("Other workspace only"));
    if (format === "junit") assert.equal(content.match(/<skipped /g)?.length, 4);
    if (format === "xunit") assert.equal(content.match(/result="Skip"/g)?.length, 4);
    const local = await preview(owner, file);
    assert.ok(local.cases.every(row => row.existing), format);
    assert.deepEqual(local.cases.map(row => row.id).sort(), [first, second, "ti-" + manual.id, "ti-" + qase.id].sort());
    assert.deepEqual(local.cases.filter(row => row.protected).map(row => row.id), ["ti-" + qase.id]);
    assert.equal(local.cases.find(row => row.id === first).suite, "Checkout / Card");
    assert.equal(local.cases.find(row => row.id === second).suite, "");
    const freshOwner = await member("roundtrip-" + format);
    const incoming = await preview(freshOwner, file);
    assert.ok(incoming.cases.every(row => !row.existing && !row.protected));
    check(await upload(freshOwner, { ...file, includeSuites: true, revision: incoming.revision }), 4, 0, 0, 2);
    const where = { workspaceId: freshOwner.workspaceId };
    const copy = await prisma.testCase.findFirstOrThrow({ where: { ...where, externalId: "spec:ti-" + manual.id }, select: fields });
    assert.deepEqual(copy, expected, format);
    assert.equal(await prisma.testCase.count({ where: { ...where, qaseCaseId: { not: null } } }), 0);
    const again = await preview(freshOwner, file);
    assert.ok(again.cases.every(row => row.existing));
  }
  // A conflict in the last case must roll back earlier writes in the same file.
  for (let i = 0; i < 2; i++) await prisma.suite.create({ data: { workspaceId, userId, name: "TestDuplicate" } });
  const beforeConflict = await counts();
  await upload(owner, {
    sourceType: "pytest", includeSuites: true,
    fileContent: "class TestFirst:\n    def test_first(self): pass\nclass TestDuplicate:\n    def test_last(self): pass",
  }, 400);
  assert.deepEqual(await counts(), beforeConflict);
  console.log("Case file previews, selection, permissions, revisions, protected links and nine isolated round trips passed.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
