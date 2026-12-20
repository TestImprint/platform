import { isDeepStrictEqual } from "node:util";
import type { FlowPreview } from "../lib/flow-preview";
import type { FlowStep } from "../lib/runner/types";
import { prisma } from "./db";
import { safeJson } from "./quality-intelligence";

// The library needs labels, never input values, credentials, bodies or screenshots.
function pathOnly(url: string) {
  return url.replace(/^(?:(?:https?:)?\/\/[^/?#]*|\{\{[^}]+\}\})/i, "").split(/[?#]/)[0] || "/";
}

function elementName(selector: string) {
  const id =
    selector.match(/^#([\w-]+)$/)?.[1] ??
    selector.match(/^\[(?:data-testid|data-test|aria-label|name|role)=["']([^"']+)["']\]$/)?.[1];
  return id ? id.replace(/[-_]+/g, " ") : selector;
}

function stepLabel(step: FlowStep) {
  const action = typeof step?.action === "string" ? step.action : "Step";
  if (step?.sensitive || step?.mobile?.secret) return { action, target: "protected field" };
  if (action === "api" && typeof step.api?.url === "string") {
    return { action: String(step.api.method || "API"), target: pathOnly(step.api.url) };
  }
  if (action === "navigate" && typeof step.value === "string" && /^(?:https?:\/\/|\/|\{\{)/i.test(step.value)) {
    return { action: "Open", target: pathOnly(step.value) };
  }
  const selector = typeof step?.selector === "string" ? elementName(step.selector) : "";
  const target = step?.mobile?.command || step?.advanced?.kind || step?.accessible_name || selector;
  return { action, target: typeof target === "string" ? target : "" };
}

function httpStatus(raw: string | null) {
  const code = safeJson<{ status?: number } | null>(raw, null)?.status;
  return typeof code === "number" && code > 0 ? code : undefined;
}

export async function flowPreview(
  workspaceId: string,
  id: string,
  runId?: string,
): Promise<FlowPreview | null> {
  const flow = await prisma.flow.findFirst({
    where: { id, workspaceId },
    select: { steps: true, externalTestKey: true },
  });
  if (!flow) return null;
  if (flow.externalTestKey) return { steps: [] };

  const run = runId
    ? await prisma.run.findFirst({
        where: { id: runId, workspaceId, flowId: id },
        select: {
          executionDefinition: true,
          stepResults: {
            orderBy: { stepIndex: "asc" },
            select: { stepId: true, stepIndex: true, status: true, apiResult: true },
          },
        },
      })
    : null;
  const results = run?.stepResults ?? [];
  const failure = results.find((row) => row.status === "failed");
  // Setups and fragments shift indices. Only annotate unchanged steps from this run.
  const frozen = safeJson<{ steps: FlowStep[] } | null>(run?.executionDefinition, null)?.steps;
  const byId = new Map(results.map((row) => [row.stepId, row]));
  const current = safeJson<FlowStep[]>(flow.steps, []);
  return {
    steps: (Array.isArray(current) ? current : []).map((step) => {
      const label = stepLabel(step);
      const result = step?.id && byId.get(step.id);
      if (!result || (frozen && !isDeepStrictEqual(frozen[result.stepIndex], step))) return label;
      return { ...label, status: result.status, httpStatus: httpStatus(result.apiResult) };
    }),
    failure: failure && { number: failure.stepIndex + 1, httpStatus: httpStatus(failure.apiResult) },
  };
}
