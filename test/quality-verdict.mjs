import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

// Always build a disposable database; never read or mutate the developer's database.
const directory = await mkdtemp(join(tmpdir(), "testimprint-verdict-"));
process.env.DATABASE_URL = `file:${join(directory, "test.db")}`;
await writeFile(join(directory, "test.db"), "");
const migration = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], {
  env: process.env, encoding: "utf8",
});
assert.equal(migration.status, 0, migration.stderr || migration.stdout);

const { prisma } = await import("../src/server/db.ts");
const { evaluateQualityVerdict, getQualityVerdict } = await import("../src/server/quality-verdict.ts");
const { completeQualityFinalization } = await import("../src/server/quality-intelligence.ts");
const { formatGitHubCheckRun } = await import("../src/server/events/formatters.ts");
const { RunsResource } = await import("../packages/sdk/src/resources/runs.ts");
const { accessibilityTags } = await import("../src/lib/runner/runner-plan.ts");

const attempt = (changes = {}) => ({
  id: "root", retryOfId: null, status: "passed", attempt: 1,
  qualityFinalizedAt: new Date(), visualReviewStatus: "not_required", quarantined: false,
  metrics: "{}", accessibility: "{}", parameters: "{}", ...changes,
});

try {
  assert.deepEqual(accessibilityTags("wcag2aa"), ["wcag2a", "wcag2aa"]);
  assert.deepEqual(accessibilityTags("wcag22aa"), ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
  assert.throws(() => accessibilityTags("unknown"), /Unsupported/);
  assert.equal(evaluateQualityVerdict([attempt({ qualityFinalizedAt: null })]).status, "pending");
  assert.equal(evaluateQualityVerdict([attempt({ visualReviewStatus: "pending" })]).terminal, false);
  assert.equal(evaluateQualityVerdict([attempt({ visualReviewStatus: "approved" })]).status, "passed");
  assert.equal(evaluateQualityVerdict([attempt({ visualReviewStatus: "rejected" })]).status, "failed");
  assert.equal(evaluateQualityVerdict([attempt({ status: "failed", quarantined: true })]).status, "failed", "quarantine must not invent a passing result");
  assert.deepEqual(evaluateQualityVerdict([attempt({ accessibility: JSON.stringify({ required: true, error: "scan unavailable" }) })]).reasons, ["accessibility_unavailable"]);
  assert.deepEqual(evaluateQualityVerdict([attempt({ metrics: JSON.stringify({ required: true, budgetPassed: true, budgets: [{ name: "lcp", actual: null, maximum: 2500 }] }) })]).reasons, ["performance_unavailable"]);
  assert.deepEqual(evaluateQualityVerdict([attempt({ metrics: JSON.stringify({ required: true, budgetPassed: false, budgets: [{ actual: 3000 }] }) })]).reasons, ["performance_budget_failed"]);
  assert.equal(evaluateQualityVerdict([attempt({ metrics: JSON.stringify({ required: false }) })], { performanceEnabled: true }).status, "passed", "captured policy must survive later policy changes");

  const pendingRetry = [attempt({ status: "failed" }), attempt({ id: "retry", retryOfId: "root", status: "running", attempt: 2, qualityFinalizedAt: null })];
  assert.equal(evaluateQualityVerdict(pendingRetry).terminal, false);
  const recovered = evaluateQualityVerdict([pendingRetry[0], attempt({ id: "retry", retryOfId: "root", attempt: 2 })]);
  assert.equal(recovered.status, "passed");
  assert.equal(recovered.effectiveRunId, "retry");
  assert.equal(recovered.rootRunId, "root");

  const user = await prisma.user.create({ data: { email: "verdict@example.test", password: "test-only", workspace: "Test" } });
  const workspace = await prisma.workspace.create({ data: { name: "Test", slug: "verdict-tests", ownerId: user.id } });
  const foreignWorkspace = await prisma.workspace.create({ data: { name: "Other", slug: "verdict-other", ownerId: user.id } });
  const flow = await prisma.flow.create({ data: { name: "Checkout", source: "web", steps: "[]", userId: user.id, workspaceId: workspace.id } });
  await prisma.qualityPolicy.create({ data: { workspaceId: workspace.id, retryLimit: 1, retryOnlyFlaky: false } });
  const run = await prisma.run.create({ data: { flowId: flow.id, workspaceId: workspace.id, userId: user.id, targetUrl: "https://example.test", status: "failed", maxAttempts: 2 } });
  await prisma.stepResult.create({ data: { runId: run.id, stepId: "checkout", stepIndex: 0, action: "click", selector: "#checkout", status: "failed", errorMessage: "Timed out waiting for checkout" } });
  assert.equal((await getQualityVerdict(workspace.id, run.id)).status, "pending", "terminal execution cannot pass before finalization");
  assert.equal(await getQualityVerdict(foreignWorkspace.id, run.id), null, "verdicts must be workspace-scoped");
  const retryId = await completeQualityFinalization(run.id);
  assert.ok(retryId);
  assert.ok((await prisma.run.findUnique({ where: { id: run.id } })).qualityFinalizedAt);
  await assert.rejects(() => completeQualityFinalization(run.id), /already finalized/);
  assert.equal((await prisma.failureCluster.findFirst({ where: { workspaceId: workspace.id } })).occurrences, 1, "duplicate finalization must not increment clusters");
  assert.equal(await prisma.run.count({ where: { retryOfId: run.id } }), 1, "duplicate finalization must not create another retry");
  assert.equal((await getQualityVerdict(workspace.id, run.id)).status, "pending", "finalized root still waits for its retry");
  await prisma.run.update({ where: { id: retryId }, data: { status: "passed", visualReviewStatus: "pending" } });
  await completeQualityFinalization(retryId);
  const visualPending = await getQualityVerdict(workspace.id, run.id);
  assert.equal(visualPending.terminal, false);
  assert.deepEqual(visualPending.reasons, ["visual_review_pending"]);
  await prisma.run.update({ where: { id: retryId }, data: { visualReviewStatus: "approved" } });
  const final = await getQualityVerdict(workspace.id, run.id);
  assert.equal(final.status, "passed");
  assert.equal(final.attempts, 2);
  assert.equal((await getQualityVerdict(workspace.id, retryId)).rootRunId, run.id);

  const resolvedCluster = await prisma.failureCluster.findFirst({ where: { workspaceId: workspace.id } });
  await prisma.failureCluster.update({ where: { id: resolvedCluster.id }, data: { status: "resolved", assigneeId: user.id, priority: "high", notes: "Keep ownership", resolvedAt: new Date(), resolutionRunId: retryId } });
  const recurrence = await prisma.run.create({ data: { flowId: flow.id, workspaceId: workspace.id, userId: user.id, targetUrl: "https://example.test", status: "failed" } });
  await prisma.stepResult.create({ data: { runId: recurrence.id, stepId: "checkout", stepIndex: 0, action: "click", selector: "#checkout", status: "failed", errorMessage: "Timed out waiting for checkout" } });
  await completeQualityFinalization(recurrence.id);
  const reopened = await prisma.failureCluster.findUnique({ where: { id: resolvedCluster.id } });
  assert.equal(reopened.status, "open");
  assert.ok(reopened.reopenedAt);
  assert.equal(reopened.resolutionRunId, null);
  assert.equal(reopened.assigneeId, user.id);
  assert.equal(reopened.notes, "Keep ownership");

  const stale = await prisma.run.create({ data: { flowId: flow.id, workspaceId: workspace.id, userId: user.id, targetUrl: "https://example.test", status: "failed", workerClaimToken: "current-owner", workerLeaseExpiresAt: new Date(Date.now() + 60_000) } });
  await prisma.stepResult.create({ data: { runId: stale.id, stepId: "stale", stepIndex: 0, action: "click", selector: "#different", status: "failed", errorMessage: "Different failure" } });
  const clustersBefore = await prisma.failureCluster.count();
  await assert.rejects(() => completeQualityFinalization(stale.id, { workerClaimToken: "old-owner" }), /lost its worker lease/);
  assert.equal(await prisma.failureCluster.count(), clustersBefore, "stale worker must not mutate failure clusters");
  assert.equal((await prisma.run.findUnique({ where: { id: stale.id } })).qualityFinalizedAt, null);

  const cohortFlow = await prisma.flow.create({ data: { name: "Cohorts", source: "web", steps: "[]", userId: user.id, workspaceId: workspace.id } });
  const testCase = await prisma.testCase.create({ data: { title: "Cohort case", flowId: cohortFlow.id, userId: user.id, workspaceId: workspace.id } });
  const cohortData = { flowId: cohortFlow.id, workspaceId: workspace.id, userId: user.id, targetUrl: "https://example.test", maxAttempts: 1 };
  await prisma.run.create({ data: { ...cohortData, browser: "chromium", status: "passed", qualityFinalizedAt: new Date() } });
  const firefoxFailure = await prisma.run.create({ data: { ...cohortData, browser: "firefox", status: "failed" } });
  await completeQualityFinalization(firefoxFailure.id);
  assert.equal((await prisma.testCase.findUnique({ where: { id: testCase.id } })).isFlaky, false, "deterministic browser differences are not flakes");
  const firefoxPass = await prisma.run.create({ data: { ...cohortData, browser: "firefox", status: "passed" } });
  await completeQualityFinalization(firefoxPass.id);
  assert.equal((await prisma.testCase.findUnique({ where: { id: testCase.id } })).isFlaky, true);
  const chromiumPass = await prisma.run.create({ data: { ...cohortData, browser: "chromium", status: "passed" } });
  await completeQualityFinalization(chromiumPass.id);
  assert.equal((await prisma.testCase.findUnique({ where: { id: testCase.id } })).isFlaky, true, "healthy cohort must not clear another cohort's flake");
  for (let index = 0; index < 20; index++) {
    await prisma.run.create({ data: { ...cohortData, browser: "firefox", status: "passed", createdAt: new Date(Date.now() + 1000 + index), qualityFinalizedAt: new Date() } });
  }
  const healthy = await prisma.run.create({ data: { ...cohortData, browser: "chromium", status: "passed" } });
  await completeQualityFinalization(healthy.id);
  assert.equal((await prisma.testCase.findUnique({ where: { id: testCase.id } })).isFlaky, false, "flaky flag clears after every cohort recovers");

  const payload = { event: "run.completed", data: { run: { id: run.id, status: "failed", targetUrl: "https://example.test", environment: "test", browser: "chromium", duration: 10, createdAt: new Date().toISOString(), finishedAt: new Date().toISOString(), qualityVerdict: visualPending }, flow: { id: flow.id, name: "Checkout", source: "web" }, suite: null, ci: { repoSlug: "acme/app", commitSha: "a".repeat(40) } } };
  const pendingCheck = formatGitHubCheckRun(payload, "https://qa.example.test");
  assert.equal(pendingCheck.body.status, "in_progress");
  assert.equal(pendingCheck.body.conclusion, undefined);
  payload.data.run.qualityVerdict = final;
  assert.equal(formatGitHubCheckRun(payload, "https://qa.example.test").body.conclusion, "success", "Check must use retry-aware verdict rather than failed root execution status");

  let sdkPolls = 0;
  const sdkRuns = new RunsResource({ request: async () => ({ id: run.id, status: "passed", qualityVerdict: ++sdkPolls === 1 ? visualPending : final }) });
  const sdkFinal = await sdkRuns.waitFor(run.id, { pollIntervalMs: 1, timeoutMs: 1000 });
  assert.equal(sdkPolls, 2, "SDK must wait past a passing execution with pending visual review");
  assert.equal(sdkFinal.qualityVerdict.status, "passed");

  const integration = await prisma.integration.create({ data: { name: "Checks", type: "github", url: "test-only-token", secret: "test-only-secret", events: '["run.completed"]', userId: user.id, workspaceId: workspace.id } });
  const originalFetch = globalThis.fetch;
  const githubCalls = [];
  globalThis.fetch = async (url, init) => {
    assert.ok(String(url).startsWith("https://api.github.com/repos/acme/app/check-runs"));
    githubCalls.push({ method: init.method, body: JSON.parse(init.body) });
    return Response.json({ id: 433 });
  };
  try {
    const { deliver } = await import("../src/server/events/emitter.ts");
    payload.data.run.qualityVerdict = visualPending;
    assert.equal((await deliver(integration, payload)).ok, true);
    assert.equal(githubCalls[0].method, "POST");
    assert.equal(githubCalls[0].body.status, "in_progress");
    assert.equal(githubCalls[1].method, "PATCH", "delivery must refresh a verdict changed during the network request");
    assert.equal(githubCalls[1].body.conclusion, "success");
    payload.data.run.qualityVerdict = final;
    assert.equal((await deliver(integration, payload)).ok, true);
    assert.equal(githubCalls[2].method, "PATCH", "subsequent delivery must update the existing Check");
    assert.equal(githubCalls[2].body.head_sha, undefined, "Check updates do not send create-only head_sha");
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log("Quality verdict checks passed (isolated database, retries, finalization, required evidence, approval, and Checks).");
} finally {
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
