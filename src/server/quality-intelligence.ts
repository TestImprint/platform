import { normalizeExecutionParameters } from "../lib/product-namespace";
import { DEFAULT_SECURITY_CHECKS, securityForPolicy } from "../lib/security-policy";
import { attachFailure, failureFingerprint } from "./failure-clusters";
export { failureFingerprint } from "./failure-clusters";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { readExecutionDefinition } from "./definitions";
import { isHosted } from "./deployment";
import { isManagedRunner } from "./hosted-runners";

export const DEFAULT_QUALITY_POLICY = {
  retryLimit: 1,
  retryOnlyFlaky: true,
  flakeThreshold: 0.2,
  autoQuarantine: false,
  visualThreshold: 0.01,
  requireVisualApproval: true,
  accessibilityEnabled: false,
  accessibilityStandard: "wcag2aa",
  performanceEnabled: false,
  performanceBudgets: "{}",
  securityMode: "off",
  securityChecks: JSON.stringify(DEFAULT_SECURITY_CHECKS),
  vulnerabilityThreshold: "high",
  retentionDays: 90,
} as const;

export function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function isFlakyHistory(history: Array<{ status: string }>, threshold: number): boolean {
  const failures = history.filter((item) => item.status !== "passed").length;
  return failures > 0 && failures < history.length && failures / history.length >= threshold;
}

export async function getQualityPolicy(workspaceId: string, db: Pick<Prisma.TransactionClient, "qualityPolicy"> = prisma) {
  // Keep the common read path out of SQLite's write transaction. Retain
  // the upsert for concurrent first use of a workspace.
  const existing = await db.qualityPolicy.findUnique({ where: { workspaceId } });
  if (existing) return existing;
  return db.qualityPolicy.upsert({
    where: { workspaceId },
    update: {},
    create: { workspaceId, ...DEFAULT_QUALITY_POLICY },
  });
}

export async function finalizeQualityIntelligence(runId: string, db: Prisma.TransactionClient = prisma): Promise<{
  shouldRetry: boolean;
  isFlaky: boolean;
}> {
  const run = await db.run.findUnique({
    where: { id: runId },
    include: {
      stepResults: { orderBy: { stepIndex: "asc" } },
      analysis: true,
    },
  });
  if (!run) return { shouldRetry: false, isFlaky: false };

  const policy = readExecutionDefinition(run.executionDefinition)?.qualityPolicy ?? await getQualityPolicy(run.workspaceId, db);
  // The policy travels with each run, including retries. Older connectors
  // provide no evidence, which is distinct from satisfying every check.
  const metrics = safeJson<Record<string, unknown>>(run.metrics, {});
  const security = run.mobileTarget || run.importedReportId || run.externalTestId
    ? undefined : securityForPolicy(policy, metrics?.security);
  if (security || metrics?.security !== undefined) {
    await db.run.update({
      where: { id: run.id }, data: { metrics: JSON.stringify({ ...metrics, security }) },
    });
  }
  const firstFailure = run.stepResults.find((step) =>
    ["failed", "error"].includes(step.status),
  );
  const visualPending = run.stepResults.some(
    // pixelmatch reports a percentage (0..100); policies are stored as a
    // fraction (0..1) so the API remains easy to compose with ratios.
    (step) => (step.diffPercent ?? 0) / 100 > policy.visualThreshold,
  );

  if (visualPending) {
    await db.run.update({
        where: { id: run.id },
        data: { visualReviewStatus: policy.requireVisualApproval ? "pending" : "approved" },
      });
    await db.stepResult.updateMany({
        where: {
          runId: run.id,
          diffPercent: { gt: policy.visualThreshold * 100 },
        },
        data: { visualStatus: policy.requireVisualApproval ? "pending" : "approved" },
      });
  }

  if (firstFailure) {
    const signature = failureFingerprint({
      flowId: run.flowId,
      action: firstFailure.action,
      selector: firstFailure.selector,
      errorMessage: firstFailure.errorMessage,
      category: run.analysis?.category,
    });
    const title =
      run.analysis?.summary?.slice(0, 160) ||
      firstFailure.errorMessage?.split("\n")[0]?.slice(0, 160) ||
      `${firstFailure.action} failed at step ${firstFailure.stepIndex + 1}`;
    await attachFailure(db, run.id, { signature, title, category: run.analysis?.category ?? "unknown" });
  } else if (run.status === "failed" || run.status === "error") {
    await attachFailure(db, run.id);
  }

  const history = await db.run.findMany({
    where: {
      workspaceId: run.workspaceId,
      flowId: run.flowId,
      browser: run.browser,
      environment: run.environment,
      deviceProfileKey: run.deviceProfileKey,
      status: { in: ["passed", "failed", "error"] },
      OR: [{ qualityFinalizedAt: { not: null } }, { id: run.id }],
    },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { status: true },
  });
  const isFlaky = isFlakyHistory(history, policy.flakeThreshold);
  // TestCase.isFlaky summarizes the flow across cohorts. A healthy browser
  // must not clear a different browser's confirmed flake, nor stay sticky forever.
  let anyCohortFlaky = isFlaky;
  if (!anyCohortFlaky) {
    const cohorts = await db.run.groupBy({
      by: ["browser", "environment", "deviceProfileKey"],
      where: { workspaceId: run.workspaceId, flowId: run.flowId, status: { in: ["passed", "failed", "error"] }, OR: [{ qualityFinalizedAt: { not: null } }, { id: run.id }] },
    });
    for (const cohort of cohorts) {
      if (cohort.browser === run.browser && cohort.environment === run.environment && cohort.deviceProfileKey === run.deviceProfileKey) continue;
      const cohortHistory = await db.run.findMany({
        where: { workspaceId: run.workspaceId, flowId: run.flowId, browser: cohort.browser, environment: cohort.environment, deviceProfileKey: cohort.deviceProfileKey, status: { in: ["passed", "failed", "error"] }, qualityFinalizedAt: { not: null } },
        orderBy: { createdAt: "desc" }, take: 20, select: { status: true },
      });
      if (isFlakyHistory(cohortHistory, policy.flakeThreshold)) { anyCohortFlaky = true; break; }
    }
  }
  await db.testCase.updateMany({
    where: { workspaceId: run.workspaceId, flowId: run.flowId },
    data: { isFlaky: anyCohortFlaky },
  });

  const executionOverrides = normalizeExecutionParameters(safeJson(run.parameters, {})).__testimprint;
  const suiteAutoQuarantine = Boolean(
    executionOverrides &&
    typeof executionOverrides === "object" &&
    (executionOverrides as Record<string, unknown>).quarantineFlaky === true,
  );
  const quarantined = isFlaky && (policy.autoQuarantine || suiteAutoQuarantine);
  if (quarantined !== run.quarantined) {
    await db.run.update({ where: { id: run.id }, data: { quarantined } });
  }

  const allowedAttempts = Math.max(1, Math.min(run.maxAttempts, policy.retryLimit + 1));
  const shouldRetry =
    ["failed", "error"].includes(run.status) &&
    !quarantined &&
    run.attempt < allowedAttempts &&
    // A retry is needed to establish flakiness when there is not enough
    // history yet. Once history exists, retryOnlyFlaky behaves literally.
    (!policy.retryOnlyFlaky || isFlaky || history.length < 2);

  return { shouldRetry, isFlaky };
}

export async function createRetryRun(runId: string, db: Pick<Prisma.TransactionClient, "run"> = prisma): Promise<string | null> {
  const existing = await db.run.findFirst({ where: { retryOfId: runId }, select: { id: true } });
  if (existing) return existing.id;
  const source = await db.run.findUnique({ where: { id: runId } });
  if (!source) return null;
  // Managed reruns must return through dispatch for quota and policy checks.
  if (isHosted() && (source.executionMode !== "private" || !source.privateLocationId ||
      isManagedRunner(source.workspaceId, source.privateLocationId))) return null;
  const retry = await db.run.create({
    data: {
      status: "pending",
      targetUrl: source.targetUrl,
      environment: source.environment,
      browser: source.browser,
      triggerSource: "retry",
      executionMode: source.executionMode,
      alertWebhookUrl: source.alertWebhookUrl,
      suiteId: source.suiteId,
      suiteBatchId: source.suiteBatchId,
      suiteScheduleId: source.suiteScheduleId,
      privateLocationId: source.privateLocationId,
      flowId: source.flowId,
      userId: source.userId,
      workspaceId: source.workspaceId,
      environmentId: source.environmentId,
      commitSha: source.commitSha,
      repoSlug: source.repoSlug,
      attempt: source.attempt + 1,
      maxAttempts: source.maxAttempts,
      retryOfId: source.id,
      matrixKey: source.matrixKey,
      executionDefinition: source.executionDefinition,
      mobileTarget: source.mobileTarget,
      browserCloudTarget: source.browserCloudTarget,
      mobileDeviceId: source.mobileDeviceId,
      appBuildId: source.appBuildId,
      definitionRevisionId: source.definitionRevisionId,
      environmentSnapshot: source.environmentSnapshot,
      deviceProfileId: source.deviceProfileId,
      deviceProfileKey: source.deviceProfileKey,
      deviceConfig: source.deviceConfig,
      testPlanId: source.testPlanId,
      parameters: source.parameters,
    },
  });
  return retry.id;
}

/** Publish finalization and its retry atomically so polling cannot see an early pass. */
export async function completeQualityFinalization(
  runId: string,
  fence: Prisma.RunWhereInput | (() => Prisma.RunWhereInput) = { id: runId },
): Promise<string | null> {
  return prisma.$transaction(async (tx) => {
    const owned = await tx.run.findFirst({
      where: { AND: [typeof fence === "function" ? fence() : fence, { id: runId, qualityFinalizedAt: null }] },
      select: { id: true },
    });
    if (!owned) throw new Error(`Run ${runId} finalization lost its worker lease or was already finalized.`);
    const quality = await finalizeQualityIntelligence(runId, tx);
    const finalized = await tx.run.updateMany({
      where: { AND: [typeof fence === "function" ? fence() : fence, { id: runId, qualityFinalizedAt: null }] },
      data: {
        qualityFinalizedAt: new Date(), workerClaimToken: null, workerClaimedAt: null,
        workerHeartbeatAt: null, workerLeaseExpiresAt: null,
      },
    });
    if (finalized.count === 0) throw new Error(`Run ${runId} finalization lost its worker lease or was already finalized.`);
    return quality.shouldRetry ? createRetryRun(runId, tx) : null;
  });
}

export async function compareRuns(workspaceId: string, leftId: string, rightId: string) {
  const [left, right] = await Promise.all([
    prisma.run.findFirst({
      where: { id: leftId, workspaceId },
      omit: { browserCloudTarget: true, environmentSnapshot: true, executionDefinition: true, mobileTarget: true, mobileResult: true, deviceSessionToken: true, workerClaimToken: true },
      include: { flow: { select: { name: true } }, stepResults: { orderBy: { stepIndex: "asc" } } },
    }),
    prisma.run.findFirst({
      where: { id: rightId, workspaceId },
      omit: { browserCloudTarget: true, environmentSnapshot: true, executionDefinition: true, mobileTarget: true, mobileResult: true, deviceSessionToken: true, workerClaimToken: true },
      include: { flow: { select: { name: true } }, stepResults: { orderBy: { stepIndex: "asc" } } },
    }),
  ]);
  if (!left || !right) return null;

  const rightByStep = new Map(right.stepResults.map((step) => [step.stepId, step]));
  const stepIds = new Set([
    ...left.stepResults.map((step) => step.stepId),
    ...right.stepResults.map((step) => step.stepId),
  ]);
  const steps = [...stepIds].map((stepId) => {
    const a = left.stepResults.find((step) => step.stepId === stepId) ?? null;
    const b = rightByStep.get(stepId) ?? null;
    return {
      stepId,
      stepIndex: a?.stepIndex ?? b?.stepIndex ?? 0,
      action: a?.action ?? b?.action ?? "unknown",
      left: a,
      right: b,
      statusChanged: a?.status !== b?.status,
      durationDelta: (b?.duration ?? 0) - (a?.duration ?? 0),
      visualDelta: (b?.diffPercent ?? 0) - (a?.diffPercent ?? 0),
    };
  });

  return {
    left: { ...left, stepResults: undefined },
    right: { ...right, stepResults: undefined },
    summary: {
      statusChanged: left.status !== right.status,
      durationDelta: (right.duration ?? 0) - (left.duration ?? 0),
      changedSteps: steps.filter((step) => step.statusChanged || step.visualDelta !== 0).length,
    },
    steps,
  };
}
