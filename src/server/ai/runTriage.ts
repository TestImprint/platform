import { prisma } from "../db";
import { analyzeRunFailure } from "./triage";
import type { Prisma } from "@prisma/client";
import { withRunClaimWrite } from "../run-queue";

/**
 * Run AI failure-triage for a single run and upsert the result into
 * `RunAnalysis`. Shared between the manual `POST /api/runs/:id/analyze`
 * endpoint and the runner's auto-trigger on completion, so a "Re-analyze"
 * click and an automatic post-run analysis go through the same code path.
 *
 * Returns the saved `RunAnalysis` row, or `null` when the run isn't a
 * failure or has no failed step (the analyzer needs both to be useful).
 *
 * Throws if the provider call fails — the caller decides whether to
 * surface that to the user or swallow it (the runner swallows; the API
 * endpoint surfaces a 500).
 */
export async function runTriageForRun(runId: string, claim?: { runId: string; token: string }, automatic = false) {
  const run = await prisma.run.findUnique({
    where: { id: runId },
    include: {
      flow: { select: { id: true, name: true, source: true, stepCount: true } },
      stepResults: { orderBy: { stepIndex: "asc" } },
      healSuggestions: { orderBy: { stepIndex: "asc" } },
    },
  });
  if (!run) return null;
  if (run.status !== "failed" && run.status !== "error") return null;

  const failedStep = run.stepResults.find(
    (s) => s.status === "failed" || s.status === "error",
  );
  if (!failedStep) return null;

  const subsequentSkippedCount = run.stepResults.filter(
    (s) => s.stepIndex > failedStep.stepIndex && s.status === "skipped",
  ).length;

  const previousPassingRun = await prisma.run.findFirst({
    where: {
      flowId: run.flowId,
      workspaceId: run.workspaceId,
      browser: run.browser,
      environment: run.environment,
      status: "passed",
      id: { not: run.id },
    },
    orderBy: { createdAt: "desc" },
    include: {
      stepResults: {
        orderBy: { stepIndex: "asc" },
        select: {
          stepIndex: true,
          action: true,
          selector: true,
          status: true,
          duration: true,
        },
      },
    },
  });

  const firstSuggestion = await prisma.healSuggestion.findFirst({
    where: { runId: run.id },
    select: { domSnapshot: true },
  });

  const result = await analyzeRunFailure({
    run: {
      id: run.id,
      status: run.status,
      targetUrl: run.targetUrl,
      environment: run.environment,
      browser: run.browser,
      duration: run.duration,
      createdAt: run.createdAt.toISOString(),
    },
    flow: {
      id: run.flow.id,
      name: run.flow.name,
      source: run.flow.source,
      stepCount: run.flow.stepCount,
    },
    failedStep: {
      stepIndex: failedStep.stepIndex,
      action: failedStep.action,
      selector: failedStep.selector,
      errorMessage: failedStep.errorMessage,
      duration: failedStep.duration,
      healedSelector: failedStep.healedSelector,
    },
    subsequentSkippedCount,
    healSuggestions: run.healSuggestions.map((h) => ({
      stepIndex: h.stepIndex,
      originalSelector: h.originalSelector,
      suggestedSelector: h.suggestedSelector,
      confidence: h.confidence,
      reasoning: h.reasoning,
    })),
    previousPassingRun: previousPassingRun
      ? {
          createdAt: previousPassingRun.createdAt.toISOString(),
          duration: previousPassingRun.duration,
          stepResults: previousPassingRun.stepResults.map((s) => ({
            stepIndex: s.stepIndex,
            action: s.action,
            selector: s.selector,
            status: s.status,
            duration: s.duration,
          })),
        }
      : null,
    domSnapshot: firstSuggestion?.domSnapshot ?? null,
  }, run.workspaceId, automatic);

  const persist = (db: Pick<Prisma.TransactionClient, "runAnalysis">) => db.runAnalysis.upsert({
    where: { runId: run.id },
    create: {
      runId: run.id,
      category: result.category,
      summary: result.summary,
      evidence: result.evidence,
      suggestedAction: result.suggestedAction,
      confidence: result.confidence,
      model: result.model,
    },
    update: {
      category: result.category,
      summary: result.summary,
      evidence: result.evidence,
      suggestedAction: result.suggestedAction,
      confidence: result.confidence,
      model: result.model,
      createdAt: new Date(),
    },
  });
  return claim ? withRunClaimWrite(claim.runId, claim.token, persist) : persist(prisma);
}
