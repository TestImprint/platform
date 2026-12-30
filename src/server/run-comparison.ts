import type { Run, StepResult } from "@prisma/client";
import {
  STEP_REGRESSION_MS, STEP_REGRESSION_PERCENT, type RunComparison, type StepComparison,
} from "../lib/run-comparison";
import { prisma } from "./db";
import { getQualityVerdict } from "./quality-verdict";

type Cohort = Pick<Run,
  "workspaceId" | "flowId" | "createdAt" | "targetUrl" | "environmentId" | "environment" |
  "browser" | "deviceProfileKey" | "executionMode" | "privateLocationId" | "mobileDeviceId" |
  "matrixKey" | "externalTestId"
>;
const stepSelect = {
  stepId: true, stepIndex: true, action: true, selector: true,
  status: true, duration: true, screenshotPath: true,
} as const;
type Result = Pick<StepResult, keyof typeof stepSelect>;

// Use the actual passing execution for comparison. The approved visual baseline can
// come from another run, and an execution that passed can still fail its release gate.
export async function* passingCandidates(run: Cohort, options: { snapshotsOnly?: boolean } = {}) {
  const batchSize = 20;
  let cursor: string | undefined;
  while (true) {
    const candidates: Array<Pick<Run, "id" | "createdAt" | "duration">> = await prisma.run.findMany({
      where: {
        workspaceId: run.workspaceId, flowId: run.flowId,
        createdAt: { lt: run.createdAt }, targetUrl: run.targetUrl,
        environment: run.environment, environmentId: run.environmentId,
        browser: run.browser, deviceProfileKey: run.deviceProfileKey,
        executionMode: run.executionMode, privateLocationId: run.privateLocationId,
        mobileDeviceId: run.mobileDeviceId, matrixKey: run.matrixKey, externalTestId: run.externalTestId,
        status: "passed", quarantined: false, qualityFinalizedAt: { not: null },
        visualReviewStatus: { notIn: ["pending", "rejected"] },
        ...(options.snapshotsOnly ? {
          artifacts: { some: { workspaceId: run.workspaceId, category: "dom-snapshot" } },
        } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, createdAt: true, duration: true },
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const candidate of candidates) {
      const verdict = await getQualityVerdict(run.workspaceId, candidate.id);
      if (verdict?.status === "passed" && !verdict.quarantined && verdict.effectiveRunId === candidate.id) {
        yield candidate;
      }
    }
    // The established snapshot fallback only inspects the latest 20 retained candidates.
    if (options.snapshotsOnly || candidates.length < batchSize) return;
    cursor = candidates[candidates.length - 1].id;
  }
}

function stepResults(workspaceId: string, runId: string) {
  return prisma.stepResult.findMany({
    where: { runId, run: { workspaceId } }, select: stepSelect, orderBy: { stepIndex: "asc" },
  });
}

export async function previousPassingRun(run: Cohort) {
  for await (const baseline of passingCandidates(run)) {
    return { ...baseline, stepResults: await stepResults(run.workspaceId, baseline.id) };
  }
  return null;
}

// Indices can change between definitions. Duplicate IDs (e.g. reused fragments)
// and duplicate indices (used by the image endpoint) are ambiguous in either run.
function uniqueSteps(steps: Result[]) {
  const byId = new Map<string, Result>();
  const byIndex = new Map<number, Result>();
  const ambiguous = new Set<string>();
  for (const step of steps) {
    if (byId.has(step.stepId)) ambiguous.add(step.stepId);
    const collision = byIndex.get(step.stepIndex);
    if (collision) {
      ambiguous.add(collision.stepId);
      ambiguous.add(step.stepId);
    }
    byIndex.set(step.stepIndex, step);
    if (step.stepId.trim() && step.stepIndex >= 0) byId.set(step.stepId, step);
  }
  for (const id of ambiguous) byId.delete(id);
  return byId;
}

export function matchingSteps(current: Result[], baseline: Result[]) {
  const previous = uniqueSteps(baseline);
  const matches = new Map<number, Result>();
  for (const step of uniqueSteps(current).values()) {
    const prior = previous.get(step.stepId);
    if (prior && step.action === prior.action && step.selector === prior.selector) {
      matches.set(step.stepIndex, prior);
    }
  }
  return matches;
}

function imageUrl(runId: string, step: Result) {
  return step.screenshotPath ? `/api/runs/${encodeURIComponent(runId)}/steps/${step.stepIndex}/image` : null;
}

function passed(step: Result) {
  return step.status === "passed" || step.status === "healed";
}

export async function compareRun(run: Cohort & Pick<Run, "id" | "duration" | "status">): Promise<RunComparison> {
  const baseline = await previousPassingRun(run);
  if (!baseline) {
    return { available: false, reason: "No earlier run passed the release gate for this flow, target, environment and runner configuration." };
  }
  const current = await stepResults(run.workspaceId, run.id);
  const matches = matchingSteps(current, baseline.stepResults);
  const steps: StepComparison[] = [];
  for (const step of current) {
    const prior = matches.get(step.stepIndex);
    if (!prior) continue;
    const durationDeltaMs = passed(step) && passed(prior) &&
      step.duration != null && step.duration >= 0 && prior.duration != null && prior.duration >= 0
      ? step.duration - prior.duration : null;
    const percent = durationDeltaMs != null && prior.duration ? (durationDeltaMs * 100) / prior.duration : null;
    steps.push({
      stepIndex: step.stepIndex, baselineStepIndex: prior.stepIndex,
      baselineStatus: prior.status, baselineDuration: prior.duration,
      durationDeltaMs, durationDeltaPercent: percent == null ? null : Math.round(percent * 10) / 10,
      regression: durationDeltaMs != null && durationDeltaMs >= STEP_REGRESSION_MS &&
        percent != null && percent >= STEP_REGRESSION_PERCENT,
      currentImageUrl: imageUrl(run.id, step), baselineImageUrl: imageUrl(baseline.id, prior),
    });
  }
  // A short-circuited failure or a changed set of steps isn't a faster run.
  const complete = run.status === "passed" && steps.length > 0 && steps.length === current.length &&
    steps.length === baseline.stepResults.length && current.every(passed) && baseline.stepResults.every(passed);
  return {
    available: true, baselineRunId: baseline.id, baselineCreatedAt: baseline.createdAt.toISOString(),
    baselineDuration: baseline.duration,
    durationDeltaMs: complete && run.duration != null && run.duration >= 0 && baseline.duration != null && baseline.duration >= 0
      ? run.duration - baseline.duration : null,
    steps, regressionCount: steps.filter((step) => step.regression).length,
  };
}
