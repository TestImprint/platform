import { z } from "zod";
import { prisma } from "./db";
import { getQualityVerdict } from "./quality-verdict";

const issueUrl = z.string().url().max(2000).refine((value) => {
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
}, "Use an HTTP or HTTPS issue URL without credentials.");

export const clusterUpdateSchema = z.object({
  status: z.enum(["open", "acknowledged", "resolved", "ignored"]).optional(),
  assigneeId: z.string().min(1).nullable().optional(),
  priority: z.enum(["critical", "high", "medium", "low"]).optional(),
  issueUrl: issueUrl.nullable().optional(),
  notes: z.string().max(8000).optional(),
  resolutionRunId: z.string().min(1).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Provide at least one field.");

export function sameRunTarget(left: { environmentId: string | null; targetUrl: string; deviceProfileKey?: string }, right: { environmentId: string | null; targetUrl: string; deviceProfileKey?: string }): boolean {
  if (left.environmentId !== right.environmentId) return false;
  if ((left.deviceProfileKey ?? "desktop") !== (right.deviceProfileKey ?? "desktop")) return false;
  try { return new URL(left.targetUrl).origin === new URL(right.targetUrl).origin; }
  catch { return left.targetUrl === right.targetUrl; }
}

export async function updateFailureCluster(workspaceId: string, id: string, fields: z.infer<typeof clusterUpdateSchema>) {
  const cluster = await prisma.failureCluster.findFirst({ where: { id, workspaceId } });
  if (!cluster) return { error: "Failure cluster not found.", status: 404 as const };
  if (fields.assigneeId) {
    const member = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId, userId: fields.assigneeId } } });
    if (!member) return { error: "Assignee must be a member of this workspace.", status: 400 as const };
  }
  if (fields.resolutionRunId !== undefined && fields.status !== "resolved") {
    return { error: "Resolution evidence can only be attached when resolving a failure.", status: 400 as const };
  }
  const evidence: Array<{ runId: string; browser: string; environment: string; targetUrl: string; deviceProfileKey: string }> = [];
  if (fields.status === "resolved") {
    if (!fields.resolutionRunId) return { error: "A passing verification run is required to resolve this failure.", status: 400 as const };
    const [latestFailure, verification] = await Promise.all([
      prisma.run.findFirst({ where: { workspaceId, failureClusterId: id }, orderBy: { createdAt: "desc" } }),
      prisma.run.findFirst({ where: { workspaceId, id: fields.resolutionRunId } }),
    ]);
    if (!latestFailure || !verification || verification.flowId !== latestFailure.flowId || verification.environment !== latestFailure.environment || verification.browser !== latestFailure.browser || !sameRunTarget(latestFailure, verification) || verification.createdAt < cluster.lastSeenAt || verification.quarantined) {
      return { error: "Verify the affected flow in the same browser, device profile, and environment after its latest failure.", status: 400 as const };
    }
    const verdict = await getQualityVerdict(workspaceId, verification.id);
    if (verdict?.status !== "passed" || verdict.quarantined) {
      return { error: "Verification must pass all required quality gates.", status: 400 as const };
    }
    evidence.push({ runId: verdict.effectiveRunId, browser: verification.browser, environment: verification.environment, targetUrl: verification.targetUrl, deviceProfileKey: verification.deviceProfileKey });
    // A cluster can span multiple execution contexts. One green browser must
    // not hide an outstanding failure on another browser or target.
    const affected = await prisma.run.findMany({ where: { workspaceId, failureClusterId: id }, orderBy: { createdAt: "desc" } });
    const contexts = affected.filter((run, index) => !affected.slice(0, index).some((previous) => previous.flowId === run.flowId && previous.browser === run.browser && previous.environment === run.environment && sameRunTarget(previous, run)));
    for (const context of contexts) {
      if (context.flowId === verification.flowId && context.browser === verification.browser && context.environment === verification.environment && sameRunTarget(context, verification)) continue;
      const candidates = await prisma.run.findMany({ where: { workspaceId, flowId: context.flowId, browser: context.browser, deviceProfileKey: context.deviceProfileKey, environment: context.environment, environmentId: context.environmentId, status: "passed", quarantined: false, qualityFinalizedAt: { not: null }, createdAt: { gt: context.finishedAt ?? context.createdAt } }, orderBy: { createdAt: "desc" } });
      let passingId: string | undefined;
      for (const candidate of candidates) {
        if (!sameRunTarget(context, candidate)) continue;
        const result = await getQualityVerdict(workspaceId, candidate.id);
        if (result?.status === "passed" && !result.quarantined) { passingId = result.effectiveRunId; break; }
      }
      if (!passingId) return { error: `Verify the remaining affected context before resolving: ${context.environment} / ${context.browser} / ${context.deviceProfileKey} at ${context.targetUrl}.`, status: 400 as const };
      evidence.push({ runId: passingId, browser: context.browser, environment: context.environment, targetUrl: context.targetUrl, deviceProfileKey: context.deviceProfileKey });
    }
  }
  const reopen = fields.status === "open" && cluster.status === "resolved";
  // Fence against a new occurrence arriving while verification was evaluated.
  const updated = await prisma.failureCluster.updateMany({
    where: { id, workspaceId, occurrences: cluster.occurrences, lastSeenAt: cluster.lastSeenAt },
    data: {
      ...fields,
      ...(fields.status === "resolved" ? { resolvedAt: new Date(), resolutionEvidence: JSON.stringify(evidence) } : {}),
      ...(fields.status && fields.status !== "resolved" ? { resolvedAt: null, resolutionRunId: null, resolutionEvidence: "[]" } : {}),
      ...(reopen ? { reopenedAt: new Date() } : {}),
    },
  });
  if (!updated.count) return { error: "A new failure arrived. Refresh and verify the latest occurrence.", status: 409 as const };
  return { cluster: await prisma.failureCluster.findUniqueOrThrow({ where: { id } }) };
}
