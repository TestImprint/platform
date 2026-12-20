import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "testimprint-run-history-"));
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
  const membership = await prisma.workspaceMember.create({ data: { workspaceId: shop.id, userId: viewer.id, role: "viewer" } });
  await prisma.workspaceMember.createMany({ data: [{ ...actor, role: "owner" }, { ...foreign, role: "owner" }] });
  const token = await createSessionToken(viewer.id, shop.id);
  const otherToken = await createSessionToken(owner.id, other.id);

  async function get(path, { as = token, status = 200, headers = {} } = {}) {
    const res = await app.request("/api/runs" + path, { headers: { ...(as && { Cookie: "session=" + as }), ...headers } });
    const body = await res.text();
    assert.equal(res.status, status, path + " " + body.slice(0, 200));
    if (status === 200 && (path.startsWith("/history") || path.endsWith("/context"))) {
      assert.match(res.headers.get("Cache-Control"), /no-store/);
    }
    return JSON.parse(body);
  }
  const history = (params = {}) => get("/history?" + new URLSearchParams(params));
  const ids = (rows) => rows.map((row) => row.id);
  await get("/history", { as: null, status: 401 });
  await get("/history", { headers: { "X-Workspace": other.id }, status: 409 });

  const browse = await prisma.flow.create({ data: { ...actor, name: "Browse", steps: "[]" } });
  const checkout = await prisma.flow.create({ data: { ...actor, name: "Payment", steps: "[]" } });
  const outside = await prisma.flow.create({ data: { ...foreign, name: "Foreign flow", steps: "[]" } });
  const suite = await prisma.suite.create({ data: { ...actor, name: "Smoke" } });
  const location = await prisma.privateLocation.create({ data: { ...actor, name: "Office", enrollmentTokenHash: "private-content" } });

  // Include the first millisecond of each UTC window and exclude the millisecond just before it.
  const today = new Date().setUTCHours(0, 0, 0, 0);
  const ago = (days, offset = 0) => new Date(today - days * 86_400_000 + offset);
  const day = (days) => ago(days).toISOString().slice(0, 10);
  const base = { ...actor, flowId: browse.id, targetUrl: "https://example.test/catalog" };
  const scheduled = {
    ...actor, flowId: checkout.id, suiteId: suite.id, targetUrl: "https://example.test/purchase",
    triggerSource: "schedule", executionMode: "private", privateLocationId: location.id,
  };
  const passes = Array.from({ length: 27 }, (_, i) => ({
    ...base, id: "pass-" + i, status: "passed", createdAt: ago(3, i * 1000), duration: 1000,
  }));
  const queued = "checkout-1234abcd";
  await prisma.run.createMany({ data: [
    ...passes,
    { ...scheduled, id: queued, status: "pending", createdAt: ago(0),
      parameters: '{"key":"private-content"}', executionDefinition: "private-content", environmentSnapshot: "private-content",
      alertWebhookUrl: "private-content", workerClaimToken: "private-content", deviceSessionToken: "private-content" },
    { ...base, id: "running", status: "running", createdAt: ago(1), duration: 99999 },
    { ...scheduled, id: "no-duration", status: "failed", createdAt: ago(2) },
    { ...base, id: "skipped", status: "skipped", createdAt: ago(5), executionMode: "external", triggerSource: "import" },
    { ...scheduled, id: "instant", status: "error", createdAt: ago(6, 1), duration: 0 },
    { ...scheduled, id: "slow", status: "failed", createdAt: ago(6), duration: 4900 },
    ...[ago(6, -1), ago(29), ago(29, -1), ago(89), ago(89, -1)].map((createdAt, i) => ({
      ...base, id: "archive-" + i, status: "passed", createdAt, duration: 7000,
    })),
    { ...foreign, flowId: outside.id, id: "foreign", targetUrl: scheduled.targetUrl, status: "failed", createdAt: ago(0), duration: 8000 },
  ] });
  await prisma.stepResult.create({ data: { runId: "slow", stepId: "start", stepIndex: 0, action: "click", selector: "#pay", status: "failed" } });

  const first = await history();
  assert.equal(first.today, day(0));
  assert.deepEqual(first.counts, { passed: 27, failed: 2, error: 1, skipped: 1, pending: 1, running: 1 });
  assert.equal(first.total, 33);
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, 25);
  assert.equal(first.rows.length, 25);
  assert.deepEqual(ids(first.recent), [queued, "running", "no-duration", ...ids(passes).reverse().slice(0, 8)]);
  assert.deepEqual(first.recent, first.rows.slice(0, 11));
  assert.equal(first.rows[0].suite.name, "Smoke");
  assert.equal(first.rows[0].flow.name, "Payment");
  assert.equal(first.rows[0].privateLocation.name, "Office");
  assert.doesNotMatch(JSON.stringify(first), /private-content|Foreign flow|workerClaimToken|deviceSessionToken|environmentSnapshot|executionDefinition|alertWebhookUrl|parameters/);
  assert.equal(first.avgDuration, 1100, "weight individual completed durations, including zero and excluding null");
  assert.deepEqual(first.buckets.find((b) => b.date === day(6)), { date: day(6), passed: 0, failed: 1, error: 1, avgDuration: 2450 });
  assert.equal(first.buckets.find((b) => b.date === day(2)).avgDuration, null);
  assert.equal(first.buckets.find((b) => b.date === day(3)).passed, 27);
  assert.ok(first.buckets.every((b) => b.date >= day(6) && b.date <= day(0)));

  const last = await history({ page: 999 });
  assert.equal(last.page, 2);
  assert.equal(last.rows.length, 8);
  assert.equal(new Set(ids([...first.rows, ...last.rows])).size, 33);
  assert.deepEqual(last.recent, first.recent);
  assert.equal((await history({ sort: "createdAt", direction: "asc" })).rows[0].id, "slow");
  assert.equal((await history({ days: 30 })).total, 35);
  assert.equal((await history({ days: 90 })).total, 37);
  const all = await history({ days: "all" });
  assert.equal(all.total, 38);
  assert.deepEqual(all.buckets, []);
  assert.deepEqual(ids((await get("/history", { as: otherToken })).rows), ["foreign"]);

  const subset = await history({ flowId: checkout.id });
  assert.deepEqual(subset.counts, { failed: 2, error: 1, pending: 1 });
  assert.equal(subset.avgDuration, 2450);
  assert.equal(subset.buckets.some((b) => b.passed > 0), false);
  for (const filter of [{ search: "PAYMENT" }, { search: "/purchase" }, { suiteId: suite.id }, { executionMode: "private" }, { triggerSource: "schedule" }]) {
    assert.deepEqual(await history(filter), subset, JSON.stringify(filter));
  }
  for (const direction of ["asc", "desc"]) {
    const failed = await history({ flowId: checkout.id, status: "failed", page: 8, sort: "duration", direction });
    assert.deepEqual(ids(failed.rows), ["slow", "no-duration"], "missing durations sort last");
    assert.equal(failed.rows[0]._count.stepResults, 1);
    assert.equal(failed.total, 2);
    assert.equal(failed.page, 1);
    for (const key of ["counts", "buckets", "recent", "avgDuration"]) assert.deepEqual(failed[key], subset[key], key);
    const byDuration = await history({ suiteId: suite.id, sort: "duration", direction });
    assert.deepEqual(ids(byDuration.rows.slice(0, 2)), direction === "asc" ? ["instant", "slow"] : ["slow", "instant"]);
  }
  for (const search of [queued, "#1234abcd"]) assert.deepEqual(ids((await history({ search })).rows), [queued]);
  for (const search of ["%", "_"]) assert.equal((await history({ search })).total, 0, "URL punctuation must be matched literally");
  const noPasses = await history({ suiteId: suite.id, status: "passed" });
  assert.deepEqual(noPasses.rows, []);
  assert.equal(noPasses.total, 0);
  assert.deepEqual(noPasses.counts, subset.counts, "an empty tab must not erase counts for the other tabs");
  const empty = await history({ flowId: browse.id, executionMode: "private", page: 2 });
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.recent, []);
  assert.deepEqual(empty.counts, {});
  assert.equal(empty.avgDuration, null);
  assert.equal(empty.total, 0);
  assert.equal(empty.page, 1);

  assert.deepEqual(ids(await get("/pass-12/context")), [15, 14, 13, 12, 11, 10, 9].map((i) => "pass-" + i));
  const context = await get("/" + queued + "/context");
  assert.deepEqual(context, subset.rows, "show only runs from this flow, even at the latest edge");
  await get("/foreign/context", { status: 404 });
  await get("/pass-12/context", { as: null, status: 401 });

  // Existing consumers still expect arrays and an unbounded time range on the basic list.
  assert.deepEqual(ids(await get("?status=failed&limit=1")), ["no-duration"]);
  assert.equal((await get("?flowId=" + browse.id)).length, 34);
  assert.ok(Array.isArray(await get("/analytics?days=7")));
  await prisma.workspaceMember.delete({ where: { id: membership.id } });
  await get("/history", { status: 403 });
  console.log("Run history passed for workspace isolation, UTC ranges, paging, filters, sorting, summaries and legacy endpoints.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
