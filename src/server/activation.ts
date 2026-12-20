import { prisma } from "./db";
import { getQualityVerdict } from "./quality-verdict";

export const ACTIVATION_EVENTS = [
  "recorder_opened", "flow_opened", "environment_opened", "run_opened", "ci_opened",
] as const;

export function hasMeaningfulAssertion(steps: string): boolean {
  try {
    const parsed: unknown = JSON.parse(steps);
    return Array.isArray(parsed) && parsed.some((step) =>
      step && typeof step === "object" && step.action === "assert",
    );
  } catch { return false; }
}

export async function getActivationStatus(workspaceId: string, userId: string) {
  const realRun = { workspaceId, flow: { source: { not: "demo" } } };
  const [flows, firstRun, lastRun, integrationCount, apiKeyCount, environmentCount, user, workspace, demoCount, events] = await Promise.all([
    prisma.flow.findMany({ where: { workspaceId, source: { not: "demo" } }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, steps: true, createdAt: true } }),
    prisma.run.findFirst({ where: realRun, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.run.findFirst({ where: realRun, orderBy: { createdAt: "desc" }, select: { id: true, status: true, flowId: true, createdAt: true, stepResults: { where: { status: { in: ["failed", "error"] } }, orderBy: { stepIndex: "asc" }, take: 1, select: { errorMessage: true } } } }),
    prisma.integration.count({ where: { workspaceId, enabled: true } }),
    prisma.apiKey.count({ where: { workspaceId } }),
    prisma.environment.count({ where: { workspaceId } }),
    prisma.user.findUnique({ where: { id: userId }, select: { onboardingDismissedAt: true } }),
    prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { createdAt: true } }),
    prisma.flow.count({ where: { workspaceId, source: "demo" } }),
    prisma.activationEvent.findMany({ where: { workspaceId, userId }, select: { name: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
  ]);
  const asserted = flows.filter((flow) => hasMeaningfulAssertion(flow.steps));
  // Activation requires a real assertion and the same verdict consumed by CI.
  const candidates = asserted.length ? await prisma.run.findMany({
    where: { workspaceId, flowId: { in: asserted.map((flow) => flow.id) }, status: "passed", quarantined: false, qualityFinalizedAt: { not: null }, stepResults: { some: { action: "assert", status: "passed" } } },
    orderBy: { createdAt: "asc" },
    select: { id: true, createdAt: true, finishedAt: true },
  }) : [];
  let firstPassedRun: (typeof candidates)[number] | null = null;
  for (const run of candidates) {
    const verdict = await getQualityVerdict(workspaceId, run.id);
    if (verdict?.status === "passed" && !verdict.quarantined) {
      firstPassedRun = run;
      break;
    }
  }
  const latestFlow = flows.at(-1);
  const passedAt = firstPassedRun?.finishedAt ?? firstPassedRun?.createdAt ?? null;
  return {
    hasFlow: flows.length > 0,
    hasRun: Boolean(firstRun),
    hasAssertion: asserted.length > 0,
    hasPassedRun: Boolean(firstPassedRun),
    hasEnvironment: environmentCount > 0,
    hasIntegration: integrationCount > 0,
    hasApiKey: apiKeyCount > 0,
    hasDemoData: demoCount > 0,
    dismissedAt: user?.onboardingDismissedAt ?? null,
    latestFlow: latestFlow ? { id: latestFlow.id, name: latestFlow.name, hasAssertion: hasMeaningfulAssertion(latestFlow.steps) } : null,
    lastRun: lastRun ? { id: lastRun.id, status: lastRun.status, flowId: lastRun.flowId, error: lastRun.stepResults[0]?.errorMessage ?? null } : null,
    activation: {
      firstFlowAt: flows[0]?.createdAt ?? null,
      firstRunAt: firstRun?.createdAt ?? null,
      firstPassedAt: passedAt,
      timeToFirstPassMs: passedAt ? Math.max(0, passedAt.getTime() - workspace.createdAt.getTime()) : null,
      events,
    },
  };
}
