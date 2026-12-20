import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "testimprint-flow-library-"));
const database = join(directory, "fixture.db");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(),
  NODE_ENV: "test", RUN_QUEUE_WORKER_DISABLED: "1", CHECKPOINT_DISABLE: "1", REDIS_URL: "", RESEND_API_KEY: "",
});

let prisma;
try {
  await writeFile(database, "");
  const migrate = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { encoding: "utf8" });
  assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const owner = await prisma.user.create({ data: { email: "owner@example.test", workspace: "Shop", password: "" } });
  const viewer = await prisma.user.create({ data: { email: "viewer@example.test", workspace: "Shop", password: "" } });
  const shop = await prisma.workspace.create({ data: { name: "Shop", slug: "shop", ownerId: owner.id } });
  const other = await prisma.workspace.create({ data: { name: "Other", slug: "other", ownerId: owner.id } });
  const actor = { workspaceId: shop.id, userId: owner.id };
  const foreign = { workspaceId: other.id, userId: owner.id };
  await prisma.workspaceMember.createMany({ data: [
    { ...actor, role: "owner" }, { ...foreign, role: "owner" },
    { workspaceId: shop.id, userId: viewer.id, role: "viewer" },
  ] });
  const token = await createSessionToken(viewer.id, shop.id);

  async function get(path, { as = token, status = 200, headers = {} } = {}) {
    const res = await app.request("/api/flows" + path, { headers: { ...(as && { Cookie: "session=" + as }), ...headers } });
    const body = await res.text();
    assert.equal(res.status, status, path + " " + body.slice(0, 200));
    if (status === 200 && path) assert.match(res.headers.get("Cache-Control"), /no-store/);
    return JSON.parse(body);
  }
  const library = "?view=library";
  await get(library, { as: null, status: 401 });
  await get(library, { headers: { "X-Workspace": other.id }, status: 409 });
  assert.deepEqual(await get(library), []);

  function createFlow(name, steps, fields = {}) {
    return prisma.flow.create({ data: {
      ...actor, name, steps: JSON.stringify(steps), stepCount: steps.length, ...fields,
    } });
  }
  const apiStep = { id: "check", action: "api", api: {
    method: "GET", url: "https://example.test/stock?token=private-value", headers: { Authorization: "private-value" },
  } };
  const browse = await createFlow("Browse", [{ id: "open", action: "navigate", value: "https://example.test" }]);
  const stock = await createFlow("Stock", [apiStep], { source: "import" });
  await createFlow("Hybrid", [apiStep, { action: "click" }], { source: "api" });
  await createFlow("Native", [{ action: "mobile" }]);
  await createFlow("Report", [], { source: "playwright", externalTestKey: "external-id" });
  await createFlow("Draft", []);
  const outside = await createFlow("Foreign test", [], foreign);
  const smoke = await prisma.suite.create({ data: { ...actor, name: "Smoke" } });
  const checks = await prisma.suite.create({ data: { ...actor, name: "API" } });
  const unrelated = await prisma.suite.create({ data: { ...foreign, name: "Foreign suite" } });
  await prisma.suiteFlow.createMany({ data: [smoke, checks, unrelated].map(s => ({ suiteId: s.id, flowId: stock.id })) });
  const base = { ...actor, targetUrl: "https://example.test/secret", parameters: '{"key":"private-value"}' };
  const now = new Date("2026-12-01T14:00:00Z");
  const passes = Array.from({ length: 12 }, (_, i) => ({
    ...base, id: "pass-" + String(i).padStart(2, "0"), flowId: browse.id,
    createdAt: now, status: "passed", duration: i, executionMode: "external",
  }));
  await prisma.run.createMany({ data: [
    ...passes,
    { ...base, id: "latest", flowId: stock.id, status: "failed", createdAt: now, duration: 0 },
    { ...base, id: "pending", flowId: stock.id, status: "pending", createdAt: new Date(now.getTime() - 1) },
    { ...base, ...foreign, id: "private-value", flowId: stock.id, status: "failed" },
  ] });

  const rows = await get(library);
  assert.equal(rows.length, 6);
  assert.doesNotMatch(JSON.stringify(rows), /private-value|Foreign|targetUrl|parameters|"steps"/);
  const byName = Object.fromEntries(rows.map(r => [r.name, r]));
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.name, r.type])), {
    Browse: "Browser", Stock: "API", Hybrid: "Hybrid", Native: "Mobile", Report: "External", Draft: "Browser",
  });
  assert.deepEqual(byName.Stock.suites, [{ id: checks.id, name: "API" }, { id: smoke.id, name: "Smoke" }]);
  assert.deepEqual(byName.Browse.runs.map(r => r.id), passes.map(r => r.id).reverse().slice(0, 10));
  assert.deepEqual(byName.Stock.runs.map(r => r.id), ["latest", "pending"]);
  assert.equal(byName.Stock.runs[0].createdAt, now.toISOString());
  assert.equal(byName.Stock.runs[0].duration, 0);
  assert.equal(byName.Stock.runs[1].duration, null);
  assert.equal(byName.Report.externalTestKey, "external-id");
  assert.deepEqual(byName.Draft.runs, []);
  assert.deepEqual(byName.Draft.suites, []);
  assert.deepEqual(Object.keys((await get(""))[0]).sort(), ["createdAt", "id", "name", "projectId", "source", "stepCount"]);
  await get("/" + outside.id, { status: 404 });
  await get("/" + outside.id + "/preview", { status: 404 });
  const path = "/" + stock.id + "/preview?runId=";
  const result = { stepIndex: 0, stepId: "check", action: "api", status: "failed", selector: "",
    apiResult: JSON.stringify({ status: 500, response: { body: "private-value" } }) };
  await prisma.stepResult.createMany({ data: ["latest", "private-value"].map(runId => ({ ...result, runId })) });
  // Snapshots use stable key ordering, unlike the editable definition.
  await prisma.run.update({ where: { id: "latest" }, data: {
    executionDefinition: JSON.stringify({ steps: [{ api: apiStep.api, id: "check", action: "api" }] }),
  } });
  assert.deepEqual(await get(path + "latest"), {
    steps: [{ action: "GET", target: "/stock", status: "failed", httpStatus: 500 }],
    failure: { number: 1, httpStatus: 500 },
  });
  assert.deepEqual(await get(path + "private-value"), { steps: [{ action: "GET", target: "/stock" }] });
  await prisma.flow.update({ where: { id: stock.id }, data: {
    steps: JSON.stringify([{ ...apiStep, api: { method: "GET", url: "/changed" } }]),
  } });
  assert.deepEqual((await get(path + "latest")).steps, [{ action: "GET", target: "/changed" }]);
  const protectedFlow = await createFlow("Sign in", [
    { action: "input", sensitive: true, selector: "private-value", value: "private-value" },
    { action: "input", selector: "#email", value: "private-value" },
  ]);
  assert.doesNotMatch(JSON.stringify(await get("/" + protectedFlow.id + "/preview")), /private-value/);

  console.log("Flow library passed for classification, bounded history, suite membership, workspace isolation and legacy summaries.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
