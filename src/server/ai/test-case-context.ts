/**
 * Workspace-data context loader for the test-case generator.
 *
 * Pulls the right slice of recorded flows + run history + AI triage +
 * visual-diff drift for a given workspace, shaped for the model's
 * FlowContext input. Lives next to the generator so the prompt-side
 * field selection and the DB-side query stay in sync.
 *
 * Two entry points:
 *   - loadFlowContextById — used by the from-flow mode
 *   - loadCandidateFlows  — used by the from-prompt mode (substring
 *     match on flow name + recorded URL, capped at 5 candidates)
 */

import { prisma } from "../db";
import type { FlowContext } from "./test-case-generator";
import type { FlowStep } from "../../lib/runner/types";

const RECENT_RUNS_PER_FLOW = 5;

/**
 * Trim a flow.steps JSON to only the fields the model needs. The recorder
 * stores ~12 fields per step including timestamps, tag_names, source —
 * none of those carry signal for test-case authoring. Keeping the prompt
 * lean keeps cache hits cheaper and avoids inflating tokens spuriously.
 */
function trimSteps(rawSteps: string): FlowContext["steps"] {
  let parsed: FlowStep[] = [];
  try {
    parsed = JSON.parse(rawSteps);
  } catch {
    return [];
  }
  return parsed.slice(0, 50).map((s) => {
    const out: FlowContext["steps"][number] = { action: s.action };
    if (s.selector) out.selector = s.selector;
    if (s.value) out.value = s.value;
    if (s.text_content) out.text_content = s.text_content;
    if (s.assertion_type) out.assertion_type = s.assertion_type;
    return out;
  });
}

async function buildFlowContext(flow: {
  id: string;
  name: string;
  source: string;
  stepCount: number;
  steps: string;
  workspaceId: string;
}): Promise<FlowContext> {
  // Recent runs for this flow + the latest triage for the most recent
  // failed run + the latest run's per-step visual diff drift. Issued in
  // parallel — they don't depend on each other.
  const [runs, latestFailedRun, latestPassedRun] = await Promise.all([
    prisma.run.findMany({
      where: { flowId: flow.id, workspaceId: flow.workspaceId },
      orderBy: { createdAt: "desc" },
      take: RECENT_RUNS_PER_FLOW,
      select: {
        status: true,
        finishedAt: true,
        stepResults: {
          where: { OR: [{ status: "failed" }, { status: "error" }] },
          orderBy: { stepIndex: "asc" },
          take: 1,
          select: { stepIndex: true, selector: true, errorMessage: true },
        },
      },
    }),
    prisma.run.findFirst({
      where: {
        flowId: flow.id,
        workspaceId: flow.workspaceId,
        status: { in: ["failed", "error"] },
      },
      orderBy: { finishedAt: "desc" },
      select: {
        analysis: {
          select: { category: true, summary: true, suggestedAction: true },
        },
      },
    }),
    prisma.run.findFirst({
      where: { flowId: flow.id, workspaceId: flow.workspaceId, status: "passed" },
      orderBy: { finishedAt: "desc" },
      select: {
        stepResults: {
          select: { diffPercent: true },
          orderBy: { diffPercent: "desc" },
          take: 1,
        },
      },
    }),
  ]);

  // Highest single-step diffPercent on the latest passing run. Null when
  // we don't have visual-diff data yet (early-life flows, or runs that
  // predate the diff feature).
  const recentVisualDriftPct =
    latestPassedRun?.stepResults?.[0]?.diffPercent ?? null;

  return {
    id: flow.id,
    name: flow.name,
    source: flow.source,
    stepCount: flow.stepCount,
    steps: trimSteps(flow.steps),
    recentRuns: runs.map((r) => ({
      status: r.status,
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      failedStep: r.stepResults[0]
        ? {
            stepIndex: r.stepResults[0].stepIndex,
            selector: r.stepResults[0].selector,
            errorMessage: r.stepResults[0].errorMessage,
          }
        : null,
    })),
    latestTriage: latestFailedRun?.analysis
      ? {
          category: latestFailedRun.analysis.category,
          summary: latestFailedRun.analysis.summary,
          suggestedAction: latestFailedRun.analysis.suggestedAction,
        }
      : null,
    recentVisualDriftPct,
  };
}

/** Load full grounded context for a single flow. Returns null when not found. */
export async function loadFlowContextById(
  flowId: string,
  workspaceId: string,
): Promise<FlowContext | null> {
  const flow = await prisma.flow.findFirst({
    where: { id: flowId, workspaceId },
    select: {
      id: true,
      name: true,
      source: true,
      stepCount: true,
      steps: true,
      workspaceId: true,
    },
  });
  if (!flow) return null;
  return buildFlowContext(flow);
}

/**
 * Substring-match flows in the workspace whose name OR a recorded
 * navigate-step URL contains any of the prompt's significant words.
 * Returns up to 5 grounded contexts. The model picks which (if any) to
 * link to — we don't pre-rank because the model has more context.
 *
 * If the prompt yields no matches we still return an empty array so the
 * generator falls back to "no candidates" mode cleanly.
 */
export async function loadCandidateFlows(
  prompt: string,
  workspaceId: string,
  limit = 5,
): Promise<FlowContext[]> {
  // Pull the rough keywords. Strip stop-words manually — there are too
  // few here to justify a library.
  const STOP = new Set([
    "the", "a", "an", "of", "for", "in", "on", "and", "or", "to", "with",
    "test", "tests", "case", "cases", "flow", "flows", "should", "page",
    "user", "users",
  ]);
  const words = prompt
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9-]/g, ""))
    .filter((w) => w.length >= 3 && !STOP.has(w));

  if (words.length === 0) return [];

  // SQLite contains-OR query over flow.name. We deliberately don't
  // search inside flow.steps (the recorded JSON) because it explodes the
  // result set with noise. Instead, query name and dedupe; the model can
  // make the final relevance call from the data we provide.
  const flows = await prisma.flow.findMany({
    where: {
      workspaceId,
      OR: words.map((w) => ({ name: { contains: w } })),
    },
    take: limit,
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      name: true,
      source: true,
      stepCount: true,
      steps: true,
      workspaceId: true,
    },
  });

  return Promise.all(flows.map(buildFlowContext));
}
