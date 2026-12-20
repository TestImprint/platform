import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "testimprint-navbar-"));
const database = join(directory, "fixture.db");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(),
  NODE_ENV: "test", RUN_QUEUE_WORKER_DISABLED: "1", CHECKPOINT_DISABLE: "1", REDIS_URL: "", RESEND_API_KEY: "",
});
let prisma;
try {
  await writeFile(database, "");
  const migrate = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    encoding: "utf8",
  });
  assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { loadCases, storeCard } = await import("../src/server/case-library/store.ts");

  async function member(name, role, team) {
    const { id: userId } = await prisma.user.create({ data: { email: name + "@example.test", workspace: name, password: "" } });
    const workspaceId = team ?? (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role } });
    return { actor: { workspaceId, userId }, token: await createSessionToken(userId, workspaceId) };
  }
  const owner = await member("owner", "owner"), { workspaceId, userId } = owner.actor;
  const viewer = await member("viewer", "viewer", workspaceId);
  const outsider = await member("other", "owner");
  const apiKey = "qvk_" + randomUUID();
  await prisma.apiKey.create({ data: {
    ...owner.actor, name: "example", prefix: apiKey.slice(0, 8), scopes: '["*"]', tokenHash: hashOpaqueToken(apiKey),
  } });

  async function request(path, { as = owner, body, status = 200, pin = as?.actor?.workspaceId } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (as?.token) headers.Cookie = "session=" + as.token;
    if (typeof as === "string") headers.Authorization = "Bearer " + as;
    if (pin) headers["X-Workspace"] = pin;
    const response = await app.request("/api/navbar/" + path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body), headers,
    });
    const contents = await response.text();
    assert.equal(response.status, status, contents.slice(0, 180));
    if (status === 200) assert.match(response.headers.get("Cache-Control"), /no-store/);
    return JSON.parse(contents);
  }
  for (const path of ["activity", "resource?kind=runs&id=demo", "resources"]) {
    const body = path === "resources" ? { items: [] } : undefined;
    await request(path, { as: null, body, status: 401 });
    await request(path, { as: apiKey, body, status: 403 });
    await request(path, { pin: outsider.actor.workspaceId, body, status: 409 });
  }
  const empty = { running: 0, queued: 0, runs: [], notifications: [] };
  assert.deepEqual(await request("activity"), empty);
  const flow = await prisma.flow.create({ data: { ...owner.actor, name: "Checkout", steps: "[]", stepCount: 10 } });
  const otherFlow = await prisma.flow.create({ data: { ...outsider.actor, name: "Foreign flow", steps: "[]" } });
  const base = { ...owner.actor, targetUrl: "https://example.test?secret=private-content", flowId: flow.id };
  const foreign = { ...base, ...outsider.actor, flowId: otherFlow.id };
  const old = new Date(Date.now() - 14 * 86400_000);
  const active = await prisma.run.create({ data: { ...base, status: "running", executionDefinition: JSON.stringify({
    steps: [{ id: 1 }, { id: 2 }], parameters: "private-content",
  }) } });
  await prisma.stepResult.create({ data: {
    runId: active.id, stepId: "one", stepIndex: 0, action: "click", selector: "#submit", status: "passed",
  } });
  await prisma.run.createMany({ data: [
    ...Array.from({ length: 8 }, () => ({ ...base, status: "pending" })),
    { ...base, status: "failed", finishedAt: old, createdAt: old },
    { ...base, status: "passed", visualReviewStatus: "pending" },
    { ...foreign, status: "running" }, { ...foreign, status: "pending" }, { ...foreign, status: "error" },
  ] });
  const failed = await prisma.run.create({ data: { ...base, status: "error", finishedAt: new Date() } });
  const list = await request("activity?runsOnly=1");
  assert.equal(list.running, 1);
  assert.equal(list.queued, 8);
  assert.equal(list.runs.length, 7);
  assert.equal(list.runs[0].status, "running");
  assert.equal(list.runs[0].href, "/dashboard/runs/" + active.id);
  assert.equal(list.runs[0].total, 2);
  assert.equal(list.runs[0].completed, 1);
  assert.equal(list.runs[0].createdAt, active.createdAt.toISOString());
  assert.equal(list.runs.filter(row => row.status === "queued").length, 6);
  assert.equal("notifications" in list, false);
  assert.doesNotMatch(JSON.stringify(list), /private-content|Foreign/);

  const item = await prisma.testCase.create({ data: { ...owner.actor, title: "Open cart", externalId: "qase:APM:852" } });
  const suite = await prisma.suite.create({ data: { ...owner.actor, name: "Smoke suite" } });
  const release = await prisma.release.create({ data: { ...owner.actor, name: "June" } });
  const plan = await prisma.testPlan.create({ data: { ...owner.actor, name: "Plan", releaseId: release.id } });
  await prisma.testPlanCase.create({ data: {
    testPlanId: plan.id, testCaseId: item.id, definitionHash: "v1", definitionSnapshot: "{}", assigneeId: userId,
  } });
  const [loaded] = await loadCases(prisma, workspaceId, [], [item.id]);
  await storeCard(prisma, workspaceId, userId, loaded, {
    fields: {}, assigneeId: userId, review: { stage: "review", submittedBy: viewer.actor.userId, signature: loaded.signature },
  });
  const record = (kind, name, status, data = {}, createdById = userId) => prisma.labRecord.create({
    data: { workspaceId, createdById, kind, status, name, data: JSON.stringify(data) },
  });
  const shared = await record("case-library.view", "Shared", "shared", {}, viewer.actor.userId);
  const owned = await record("case-library.view", "Mine", "private");
  const hidden = await record("case-library.view", "private-content", "private", {}, viewer.actor.userId);
  await record("studio.task", "Test login", "In progress", { assigneeId: userId });
  await record("studio.task", "private-content", "Done", { assigneeId: userId });
  await record("studio.task", "Others", "In progress", { assigneeId: viewer.actor.userId });
  const thread = await record("discussion_thread", "Review evidence", "open");
  const comment = (mentionIds, body) => prisma.labEvent.create({
    data: { workspaceId, kind: "comment", recordId: thread.id, authorId: viewer.actor.userId,
      data: JSON.stringify({ mentionIds, body }) },
  });
  await comment([userId], "private-content");
  await comment([userId + "x"], userId);
  await comment([], userId);
  await prisma.failureCluster.create({ data: { workspaceId, signature: "sig", title: "private-content", assigneeId: userId } });

  const activity = await request("activity");
  const notices = activity.notifications;
  assert.ok(notices.every((n, i) => n.href.startsWith("/dashboard/") && (!i || n.createdAt <= notices[i - 1].createdAt)));
  assert.deepEqual(notices.filter(n => n.kind === "failure").map(n => n.href), ["/dashboard/runs/" + failed.id]);
  assert.deepEqual(notices.filter(n => n.kind === "assignment").map(n => n.title).sort(), ["Open cart", "Plan", "Test failure", "Test login"]);
  assert.deepEqual(notices.filter(n => n.kind === "approval").map(n => n.title).sort(), ["Checkout", "Open cart"]);
  assert.deepEqual(notices.filter(n => n.kind === "mention").map(n => n.href), ["/dashboard/testing-lab?area=team&thread=" + thread.id]);
  assert.doesNotMatch(JSON.stringify(activity), /private-content|Foreign/);
  const mine = (await request("activity", { as: viewer })).notifications;
  assert.deepEqual(mine.filter(n => n.kind !== "failure").map(n => n.title), ["Others"]);
  const another = await request("activity", { as: outsider });
  assert.equal(another.running, 1);
  assert.equal(another.queued, 1);
  assert.deepEqual(another.notifications.map(n => n.title), ["Foreign flow"]);
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: viewer.actor }, data: { permissionOverrides: '{"runs:review":true,"cases:write":true,"quality:manage":true}' },
  });
  assert.deepEqual((await request("activity", { as: viewer })).notifications.filter(n => n.kind === "approval").map(n => n.title), ["Checkout"]);
  await prisma.testCase.update({ where: { id: item.id }, data: { description: "Updated since review" } });
  assert.deepEqual((await request("activity")).notifications.filter(n => n.kind === "approval").map(n => n.title), ["Checkout"]);

  const single = "resource?kind=test-cases&id=" + item.id;
  assert.deepEqual(await request(single), { title: "Open cart", label: "APM-852" });
  await request(single, { as: outsider, status: 404 });
  await request("resource?kind=views&id=" + hidden.id, { status: 404 });
  await request("resource?kind=unknown&id=case", { status: 400 });
  const targets = [
    ["flows", flow.id], ["test-cases", item.id], ["suites", suite.id], ["runs", active.id],
    ["releases", release.id], ["test-plans", plan.id], ["views", shared.id], ["views", owned.id],
  ].map(([kind, id]) => ({ kind, id }));
  const refs = [...targets, { kind: "views", id: hidden.id }, { kind: "flows", id: otherFlow.id }, { kind: "runs", id: "missing" }];
  const batch = await request("resources", { body: { items: refs } });
  assert.deepEqual(batch.items.map(({ kind, id }) => ({ kind, id })), targets);
  assert.equal(batch.items[1].label, "APM-852");
  assert.doesNotMatch(JSON.stringify(batch), /private-content|Foreign/);
  await request("resources", { body: { items: Array(31).fill(targets[0]) }, status: 400 });
  await request("resources", { body: { items: [{ kind: "views", id: "/blank" }] }, status: 400 });
  assert.equal(await prisma.auditEvent.count({ where: { workspaceId } }), 0);
  await prisma.flow.update({ where: { id: flow.id }, data: { name: "Checkout token=private-content" } });
  const masked = await request("activity", { as: viewer });
  assert.ok(masked.notifications.some(n => n.kind === "failure" && n.title === "[REDACTED]"));
  assert.doesNotMatch(JSON.stringify(masked), /private-content/);
  assert.doesNotMatch(JSON.stringify(await request("activity?runsOnly=1")), /private-content/);
  console.log("Navbar passed for scoped runs, progress, notifications, permissions, stale approvals, favorites and private views.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { force: true, recursive: true });
}
