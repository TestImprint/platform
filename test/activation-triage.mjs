import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const directory = await mkdtemp(join(tmpdir(), "testimprint-activation-triage-"));
const database = join(directory, "test.db");
process.env.DATABASE_URL = `file:${database}`;
process.env.AUTH_SECRET = "isolated-test-auth-secret-at-least-32-characters";
process.env.ENVIRONMENT_SECRET_KEY = "isolated-test-environment-secret-at-least-32-characters";
process.env.RUN_QUEUE_WORKER_DISABLED = "1";
process.env.SCREENSHOT_DIR = join(directory, "screenshots");
process.env.SNAPSHOT_DIR = join(directory, "snapshots");
process.env.NODE_ENV = "test";
await writeFile(database, "");
const migration = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], { env: process.env, encoding: "utf8" });
assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts");
const { app } = await import("../src/server/app.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const { completeQualityFinalization } = await import("../src/server/quality-intelligence.ts");
try {
  const user = await prisma.user.create({ data: { email: "owner@triage.test", password: "unused", workspace: "Test" } });
  const viewer = await prisma.user.create({ data: { email: "viewer@triage.test", password: "unused", workspace: "Test" } });
  const outsider = await prisma.user.create({ data: { email: "outsider@triage.test", password: "unused", workspace: "Other" } });
  const workspace = await prisma.workspace.create({ data: { name: "Test", slug: "triage-test", ownerId: user.id, createdAt: new Date(Date.now() - 60_000) } });
  const other = await prisma.workspace.create({ data: { name: "Other", slug: "triage-other", ownerId: outsider.id } });
  await prisma.workspaceMember.createMany({ data: [
    { workspaceId: workspace.id, userId: user.id, role: "owner" },
    { workspaceId: workspace.id, userId: viewer.id, role: "viewer" },
    { workspaceId: other.id, userId: outsider.id, role: "owner" },
  ] });
  const token = await createSessionToken(user.id, workspace.id);
  const viewerToken = await createSessionToken(viewer.id, workspace.id);
  async function request(path, method = "GET", body, bearer = token) {
    const response = await app.request(path, { method, headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }
  const seedPath = "/api/onboarding/seed";
  const editor = await prisma.user.create({ data: { email: "editor@triage.test", password: "unused", workspace: "Test" } });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: editor.id, role: "editor" } });
  const editorToken = await createSessionToken(editor.id, workspace.id);
  assert.equal((await request(seedPath, "POST", undefined, viewerToken)).status, 403);
  const attempts = await Promise.all([token, editorToken].map(bearer => request(seedPath, "POST", undefined, bearer)));
  assert.deepEqual(attempts.map(r => r.status), [200, 200]);
  const seeded = attempts.find(r => r.data.seeded)?.data;
  assert.equal(seeded?.runCount, 3);
  assert.match(attempts.find(r => !r.data.seeded).data.message, /preserved/);
  assert.equal(await prisma.flow.count({ where: { workspaceId: workspace.id } }), 1);
  assert.equal(await prisma.suite.count({ where: { workspaceId: workspace.id } }), 1);
  assert.equal(await prisma.run.count({ where: { flowId: seeded.flowId } }), 3);
  assert.equal((await request(seedPath, "DELETE", undefined, viewerToken)).status, 403);
  const sameName = await prisma.suite.create({ data: { name: "Demo · Smoke tests", userId: user.id, workspaceId: workspace.id } });
  assert.equal((await request(seedPath, "DELETE", undefined, editorToken)).data.removed, 1);
  assert.equal(await prisma.suite.count({ where: { id: sameName.id } }), 1);
  assert.equal(await prisma.suite.count({ where: { id: seeded.suiteId } }), 0);
  assert.equal(await prisma.run.count({ where: { flowId: seeded.flowId } }), 0);
  const staleClear = await request(seedPath, "DELETE");
  assert.equal(staleClear.status, 200);
  assert.equal(staleClear.data.removed, 0);
  assert.match(staleClear.data.message, /preserved/);

  const steps = JSON.stringify([{ id: "assert", action: "assert", selector: "#success" }]);
  const otherFlow = await prisma.flow.create({ data: { name: "Real", source: "web", steps: "[]", userId: outsider.id, workspaceId: other.id } });
  const staleSeed = await request(seedPath, "POST", undefined, await createSessionToken(outsider.id, other.id));
  assert.equal(staleSeed.status, 200);
  assert.equal(staleSeed.data.seeded, false);
  assert.match(staleSeed.data.message, /preserved/);
  assert.deepEqual(await prisma.flow.findMany({ where: { workspaceId: other.id } }), [otherFlow]);
  const demo = await prisma.flow.create({ data: { name: "Demo", source: "demo", steps, userId: user.id, workspaceId: workspace.id } });
  const base = { userId: user.id, workspaceId: workspace.id, targetUrl: "https://app.test", environment: "staging", browser: "chromium" };
  await prisma.run.create({ data: { ...base, flowId: demo.id, status: "passed", qualityFinalizedAt: new Date() } });
  let status = (await request("/api/onboarding/status")).data;
  assert.equal(status.hasDemoData, true);
  assert.equal(status.hasFlow, false, "seeded data cannot satisfy activation");
  assert.equal(status.hasPassedRun, false);
  const flow = await prisma.flow.create({ data: { name: "Real", source: "web", steps: "[]", userId: user.id, workspaceId: workspace.id } });
  const run = await prisma.run.create({ data: { ...base, flowId: flow.id, status: "passed", qualityFinalizedAt: new Date() } });
  assert.equal((await request("/api/onboarding/status")).data.hasPassedRun, false, "a run without assertions is not activation");
  await prisma.flow.update({ where: { id: flow.id }, data: { steps } });
  assert.equal((await request("/api/onboarding/status")).data.hasPassedRun, false, "adding an assertion later cannot turn an old run into verified evidence");
  await prisma.stepResult.create({ data: { runId: run.id, stepId: "assert", stepIndex: 0, action: "assert", selector: "#success", status: "passed" } });
  await prisma.run.update({ where: { id: run.id }, data: { visualReviewStatus: "pending" } });
  assert.equal((await request("/api/onboarding/status")).data.hasPassedRun, false, "required visual approval must be complete");
  await prisma.run.update({ where: { id: run.id }, data: { visualReviewStatus: "approved", finishedAt: new Date() } });
  status = (await request("/api/onboarding/status")).data;
  assert.equal(status.hasPassedRun, true);
  assert(status.activation.timeToFirstPassMs >= 60_000);
  for (let attempt = 0; attempt < 2; attempt++) assert.equal((await request("/api/onboarding/events", "POST", { name: "recorder_opened" })).status, 200);
  assert.equal(await prisma.activationEvent.count(), 1, "funnel milestone must be idempotent per user/workspace");
  assert.equal((await request("/api/onboarding/events", "POST", { name: "arbitrary-event" })).status, 400);

  const failed = await prisma.run.create({ data: { ...base, flowId: flow.id, status: "failed" } });
  await prisma.run.update({ where: { id: failed.id }, data: { parameters: JSON.stringify({ githubApp: { checkRunId: 42 }, __githubChecks: { id: 42 }, githubDeliveryId: "delivery", githubDispatchRecovered: true, customer: "keep" }) } });
  const failureStep = { stepIndex: 0, stepId: "assert", action: "assert", selector: "#success", status: "failed", errorMessage: "Expected success message" };
  await prisma.stepResult.create({ data: { ...failureStep, runId: failed.id } });
  await completeQualityFinalization(failed.id);
  const cluster = await prisma.failureCluster.findFirstOrThrow({ where: { workspaceId: workspace.id } });
  await prisma.run.create({ data: { ...base, flowId: flow.id, browser: "firefox", status: "failed", qualityFinalizedAt: new Date(), failureClusterId: cluster.id, createdAt: new Date(failed.createdAt.getTime() - 1000) } });
  const path = `/api/quality/clusters/${cluster.id}`;
  assert.equal((await request(path, "PATCH", { assigneeId: outsider.id })).status, 400);
  assert.equal((await request(path, "PATCH", { issueUrl: "javascript:alert(1)" })).status, 400);
  assert.equal((await request(path, "PATCH", { notes: "viewer cannot mutate" }, viewerToken)).status, 403);
  assert.equal((await request(`${path}/rerun`, "POST", undefined, viewerToken)).status, 403);
  assert.equal((await request(path, "PATCH", { status: "resolved" })).status, 400);
  assert.equal((await request(path, "PATCH", { status: "resolved", resolutionRunId: run.id })).status, 400, "old passes cannot prove a new failure is fixed");
  const saved = await request(path, "PATCH", { assigneeId: user.id, issueUrl: "https://tracker.test/issues/42", notes: "Fix deployed to staging", priority: "high" });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.assigneeId, user.id);
  assert.equal((await request("/api/quality/clusters?mine=true")).data.items.length, 1);
  const rerun = await request(`${path}/rerun`, "POST");
  assert.equal(rerun.status, 201);
  const verification = await prisma.run.findUniqueOrThrow({ where: { id: rerun.data.id } });
  assert.equal(verification.triggerSource, "triage");
  assert.equal(verification.environment, failed.environment);
  assert.equal(verification.browser, failed.browser);
  assert.deepEqual(JSON.parse(verification.parameters), { customer: "keep" }, "independent triage must not inherit CI Check IDs");
  assert.equal((await request(path, "PATCH", { status: "resolved", resolutionRunId: verification.id })).status, 400);
  await prisma.run.update({ where: { id: verification.id }, data: { status: "passed", finishedAt: new Date(), qualityFinalizedAt: new Date() } });
  await prisma.run.update({ where: { id: verification.id }, data: { targetUrl: "https://different-app.test" } });
  assert.equal((await request(path, "PATCH", { status: "resolved", resolutionRunId: verification.id })).status, 400, "a pass on a different target cannot resolve this failure");
  await prisma.run.update({ where: { id: verification.id }, data: { targetUrl: base.targetUrl } });
  assert.equal((await request(path, "PATCH", { status: "resolved", resolutionRunId: verification.id })).status, 400, "one passing browser cannot hide another affected browser");
  const firefoxProof = await prisma.run.create({ data: { ...base, flowId: flow.id, browser: "firefox", status: "passed", qualityFinalizedAt: new Date(), finishedAt: new Date() } });
  await prisma.run.create({ data: { ...base, flowId: flow.id, deviceProfileKey: "profile:mobile", status: "failed", qualityFinalizedAt: new Date(), failureClusterId: cluster.id, createdAt: new Date(failed.createdAt.getTime() - 500) } });
  assert.equal((await request(path, "PATCH", { status: "resolved", resolutionRunId: verification.id })).status, 400, "desktop evidence must not resolve an outstanding mobile context");
  const mobileProof = await prisma.run.create({ data: { ...base, flowId: flow.id, deviceProfileKey: "profile:mobile", status: "passed", qualityFinalizedAt: new Date(), finishedAt: new Date() } });
  const resolved = await request(path, "PATCH", { status: "resolved", resolutionRunId: verification.id });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.data));
  assert.equal(resolved.data.resolutionRunId, verification.id);
  assert(resolved.data.resolvedAt);
  assert.deepEqual(new Set(JSON.parse(resolved.data.resolutionEvidence).map((item) => item.runId)), new Set([verification.id, firefoxProof.id, mobileProof.id]));
  const recurrence = await prisma.run.create({ data: { ...base, flowId: flow.id, status: "failed" } });
  await prisma.stepResult.create({ data: { ...failureStep, runId: recurrence.id } });
  await completeQualityFinalization(recurrence.id);
  const reopened = await prisma.failureCluster.findUniqueOrThrow({ where: { id: cluster.id } });
  assert.equal(reopened.status, "open");
  assert.equal(reopened.resolutionRunId, null);
  assert.equal(reopened.resolutionEvidence, "[]");
  assert.equal(reopened.assigneeId, user.id, "recurrence preserves ownership");
  assert(reopened.reopenedAt);
  const comparison = await request(`/api/quality/compare/last-passing/${recurrence.id}`);
  assert.equal(comparison.status, 200);
  assert.equal(comparison.data.left.id, verification.id);
  assert.equal((await request(`/api/quality/compare/last-passing/unknown`)).status, 404);

  const inbox = "/api/quality/clusters";
  const dashboard = (await request(`${inbox}?mine=true&status=open`)).data;
  assert.deepEqual(dashboard.items.map(item => item.id), [cluster.id]);
  assert.equal("counts" in dashboard, false);
  const shared = { workspaceId: workspace.id, title: "Billing_100% failed", priority: "high", lastSeenAt: new Date() };
  await prisma.failureCluster.createMany({ data: [
    { ...shared, id: "billing-a", signature: "a", status: "open" },
    { ...shared, id: "billing-b", signature: "b", status: "acknowledged", title: "Timeout" },
    { ...shared, signature: "c", status: "resolved" },
    { ...shared, signature: "d", status: "ignored" },
    { ...shared, signature: "e", status: "open", priority: "low" },
    { ...shared, signature: "f", status: "open", assigneeId: viewer.id },
    { ...shared, signature: "g", status: "open", title: "BillingX1000 failed" },
    { ...shared, signature: "h", status: "open", workspaceId: other.id, id: "other-workspace" },
  ] });
  const billing = await prisma.flow.create({ data: { name: "Checkout billing_100%", userId: user.id, workspaceId: workspace.id, steps: "[]" } });
  const related = { ...base, status: "failed", failureClusterId: "billing-b" };
  await prisma.run.createMany({ data: [
    { ...related, flowId: billing.id, createdAt: new Date(0) },
    ...Array.from({ length: 5 }, () => ({ ...related, flowId: flow.id })),
  ] });

  const query = `${inbox}?status=unresolved&counts=true&priority=high&unassigned=true&search=ILLING_100%25&limit=1`;
  const totals = { open: 1, acknowledged: 1, resolved: 1, ignored: 1 };
  const first = (await request(query)).data;
  assert.deepEqual(first.counts, totals);
  assert.deepEqual(first.items.map(item => item.id), ["billing-b"]);
  assert.equal(first.items[0].runs.length, 5);
  assert(first.items[0].runs.every(run => run.flow.id === flow.id), "search includes flows beyond the five-run preview");
  assert.equal(first.nextCursor, "billing-b");
  const second = (await request(`${query}&cursor=${first.nextCursor}`)).data;
  assert.deepEqual(second.counts, totals);
  assert.deepEqual(second.items.map(item => item.id), ["billing-a"]);
  assert.equal(second.nextCursor, null);
  assert.deepEqual((await request(`${query}&cursor=other-workspace`)).data.items, []);
  assert.equal((await request(`${inbox}?mine=true&unassigned=true`)).status, 400);
  assert.equal((await request(`${inbox}?priority=urgent`)).status, 400);
  assert.deepEqual((await request(`${inbox}?counts=true&mine=true&search=billing`)).data.counts,
    { open: 0, acknowledged: 0, resolved: 0, ignored: 0 });

  const { failureClustersQueryOptions } = await import("../src/lib/api.ts");
  const filters = { status: "resolved", priority: "high", unassigned: true, search: "billing_100%", counts: true };
  const options = failureClustersQueryOptions({ ...filters, workspaceId: workspace.id });
  const switched = failureClustersQueryOptions({ ...filters, workspaceId: other.id });
  assert.notDeepEqual(options.queryKey, switched.queryKey);
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (url, init) => app.request(url, { ...init, headers: { ...init?.headers, Authorization: `Bearer ${token}` } });
    const page = await options.queryFn();
    assert.deepEqual(page.counts, totals);
    assert.deepEqual(page.items.map(item => item.status), ["resolved"]);
    await assert.rejects(switched.queryFn(), /Workspace changed/);
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log("Activation and failure-inbox API checks passed: activation, permissions, assignment, verification, recurrence, comparison, filters, scoped counts, and pagination.");
} finally {
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
