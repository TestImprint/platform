import { prisma } from "../db";
import { emit } from "./emitter";
import { getQualityVerdict } from "../quality-verdict";
import { enqueueIntegration } from "../platform-outbox";

/**
 * Convenience helpers that load the data a webhook formatter needs and call
 * `emit()` with the right payload. Each helper is fire-and-forget - call sites
 * don't need to await.
 */

/**
 * Returns a Promise so call sites in detached child processes (e.g. the
 * runner's `execute.ts`) can await before exiting; long-running server
 * call sites can ignore the Promise.
 */
export function emitRunCompleted(runId: string): Promise<void> {
  return loadAndEmitRun(runId).catch((err) => {
    console.error("[events] emitRunCompleted error:", err);
  });
}

async function loadAndEmitRun(runId: string): Promise<void> {
  const run = await prisma.run.findUnique({
    where: { id: runId },
    include: {
      flow: { select: { id: true, name: true, source: true } },
      suite: { select: { id: true, name: true } },
      failureCluster: { select: { id: true, title: true, category: true } },
      stepResults: {
        where: { OR: [{ status: "failed" }, { status: "error" }] },
        orderBy: { stepIndex: "asc" },
        take: 1,
      },
    },
  });
  if (!run) return;
  const qualityVerdict = await getQualityVerdict(run.workspaceId, runId);
  if (!qualityVerdict) return;

  const failedStep = run.stepResults[0]
    ? {
        stepIndex: run.stepResults[0].stepIndex,
        action: run.stepResults[0].action,
        selector: run.stepResults[0].selector,
        errorMessage: run.stepResults[0].errorMessage,
      }
    : null;

  const ci =
    run.commitSha && run.repoSlug
      ? { commitSha: run.commitSha, repoSlug: run.repoSlug }
      : null;

  const data = {
    run: {
      id: run.id,
      status: run.status,
      targetUrl: run.targetUrl,
      environment: run.environment,
      browser: run.browser,
      duration: run.duration,
      createdAt: run.createdAt.toISOString(),
      finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
      branch: (() => {
        try {
          const parameters = JSON.parse(run.parameters) as Record<string, unknown>;
          return typeof parameters.branch === "string" ? parameters.branch : null;
        } catch {
          return null;
        }
      })(),
      visualReviewStatus: run.visualReviewStatus,
      quarantined: run.quarantined,
      metrics: (() => {
        try { return JSON.parse(run.metrics) as Record<string, unknown>; } catch { return {}; }
      })(),
      accessibility: (() => {
        try { return JSON.parse(run.accessibility) as Record<string, unknown>; } catch { return {}; }
      })(),
      failureCluster: run.failureCluster,
      qualityVerdict,
    },
    flow: run.flow,
    suite: run.suite,
    failedStep,
    ci,
  };

  // Required commit checks must be updated even when notification routing is muted.
  const githubApps = await prisma.integration.findMany({
    where: { workspaceId: run.workspaceId, type: "github-app", enabled: true },
    select: { id: true, config: true },
  });
  await Promise.all(githubApps.map((integration) =>
    enqueueIntegration(run.workspaceId, integration.id, { event: "run.completed", data }).catch((error) => {
      console.error("[events] GitHub App check update failed:", error);
    }),
  ));

  // Always emit run.completed; emit run.failed in addition for terminal failures
  await emit(run.workspaceId, { event: "run.completed", data });
  if (qualityVerdict.status === "failed") {
    await emit(run.workspaceId, { event: "run.failed", data });
  }
}

export function emitHealSuggested(suggestion: {
  id: string;
  runId: string;
  flowId: string;
  stepIndex: number;
  originalSelector: string;
  suggestedSelector: string;
  confidence: number;
  status: string;
  workspaceId: string;
}): void {
  loadFlowNameAndEmitHeal("heal.suggested", suggestion).catch((err) => {
    console.error("[events] emitHealSuggested error:", err);
  });
}

export function emitHealApproved(suggestion: {
  id: string;
  runId: string;
  flowId: string;
  stepIndex: number;
  originalSelector: string;
  suggestedSelector: string;
  confidence: number;
  status: string;
  workspaceId: string;
}): void {
  loadFlowNameAndEmitHeal("heal.approved", suggestion).catch((err) => {
    console.error("[events] emitHealApproved error:", err);
  });
}

async function loadFlowNameAndEmitHeal(
  event: "heal.suggested" | "heal.approved",
  s: {
    id: string;
    runId: string;
    flowId: string;
    stepIndex: number;
    originalSelector: string;
    suggestedSelector: string;
    confidence: number;
    status: string;
    workspaceId: string;
  },
): Promise<void> {
  const flow = await prisma.flow.findUnique({
    where: { id: s.flowId },
    select: { name: true },
  });
  await emit(s.workspaceId, {
    event,
    data: {
      healId: s.id,
      runId: s.runId,
      flowId: s.flowId,
      flowName: flow?.name ?? "Unknown flow",
      stepIndex: s.stepIndex,
      originalSelector: s.originalSelector,
      suggestedSelector: s.suggestedSelector,
      confidence: s.confidence,
      status: s.status,
    },
  });
}

export function emitScheduleFired(scheduleId: string, runIds: string[]): void {
  loadAndEmitSchedule(scheduleId, runIds).catch((err) => {
    console.error("[events] emitScheduleFired error:", err);
  });
}

async function loadAndEmitSchedule(scheduleId: string, runIds: string[]): Promise<void> {
  const schedule = await prisma.suiteSchedule.findUnique({
    where: { id: scheduleId },
    include: { suite: { select: { id: true, name: true } } },
  });
  if (!schedule) return;

  await emit(schedule.workspaceId, {
    event: "schedule.fired",
    data: {
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      suiteId: schedule.suite.id,
      suiteName: schedule.suite.name,
      targetUrl: schedule.targetUrl,
      environment: schedule.environment,
      browser: schedule.browser,
      runIds,
    },
  });
}
