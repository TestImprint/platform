import type { Prisma, TestPlanCase } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { prisma } from "./db";
import { getCurrentTestCaseDefinition } from "./definitions";
import { readReleaseSecurity } from "./release-security";
import { getQualityVerdict } from "./quality-verdict";
import type { NativeDefectEvidence, PlanRunEvidence } from "../lib/release-api";

export type CaseDefinition = {
  title: string;
  description?: string | null;
  preConditions?: string | null;
  postConditions?: string | null;
  flowId?: string | null;
  linkedFlow?: { id: string; definitionHash: string; revisionId?: string } | null;
  steps: Array<{ id?: string; position?: number; instruction: string; expectedResult?: string | null }>;
};
export const CASE_STATUSES = ["untested", "passed", "failed", "blocked", "skipped", "retest"] as const;
export type CaseStatus = typeof CASE_STATUSES[number];
export type EvidenceState = CaseStatus | "pending" | "stale";

export function readCaseDefinition(snapshot: string): CaseDefinition {
  try {
    const value = JSON.parse(snapshot) as CaseDefinition;
    return { ...value, steps: Array.isArray(value.steps) ? value.steps : [] };
  } catch { throw new HTTPException(409, { message: "The frozen test definition is unavailable." }); }
}

export function parseStoredJson<T>(value: string, fallback: T): T {
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

export async function requireRelease(workspaceId: string, releaseId: string, db: Prisma.TransactionClient = prisma) {
  const release = await db.release.findFirst({ where: { id: releaseId, workspaceId } });
  if (!release) throw new HTTPException(404, { message: "Release not found." });
  return release;
}

export async function requirePlan(workspaceId: string, planId: string, db: Prisma.TransactionClient = prisma) {
  const plan = await db.testPlan.findFirst({ where: { id: planId, workspaceId }, include: { release: true } });
  if (!plan) throw new HTTPException(404, { message: "Test plan not found." });
  return plan;
}

export function assertPlanEditable(plan: { status: string; release?: { status: string } | null }) {
  if (["completed", "archived"].includes(plan.status) || (plan.release && ["released", "archived"].includes(plan.release.status))) {
    throw new HTTPException(409, { message: "Reopen the test plan and release before changing execution evidence." });
  }
}

export async function validateAssignee(workspaceId: string, assigneeId?: string | null) {
  if (!assigneeId) return;
  const membership = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId, userId: assigneeId } } });
  if (!membership) throw new HTTPException(400, { message: "Assign a member of this workspace." });
}

function snapshotFlowHash(snapshot: string | null | undefined): string | undefined {
  if (!snapshot) return undefined;
  const definition = parseStoredJson<Record<string, any>>(snapshot, {});
  return typeof definition.definitionHash === "string" ? definition.definitionHash
    : typeof definition.flow?.definitionHash === "string" ? definition.flow.definitionHash
      : typeof definition.contentHash === "string" ? definition.contentHash : undefined;
}

function trackerEvidenceUrl(value: string | null, provider: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const supported = provider === "github" ? url.hostname === "github.com"
      : provider === "linear" ? url.hostname === "linear.app"
        : provider === "jira" && /^[a-z0-9-]+\.atlassian\.net$/i.test(url.hostname);
    if (!supported || url.protocol !== "https:" || url.username || url.password || url.port) return null;
    // Native issue URLs do not need query credentials or fragments to identify
    // the issue. Preserve only the authenticated tracker's origin and path.
    return `${url.origin}${url.pathname}`;
  } catch { return null; }
}

async function logicalRunTrace(workspaceId: string, rootRunId: string, effectiveRunId: string | null) {
  const select = { id: true, attempt: true, createdAt: true, finishedAt: true, deviceProfileKey: true, failureClusterId: true, failureCluster: { select: { workspaceId: true } } } as const;
  const root = await prisma.run.findFirst({ where: { id: rootRunId, workspaceId }, select });
  if (!root) return { failureClusterId: null, defects: [] as NativeDefectEvidence[], evidenceAt: null };
  const attempts = [root];
  const seen = new Set([root.id]);
  let frontier = [root.id];
  for (let depth = 0; frontier.length && depth < 20; depth++) {
    const children = await prisma.run.findMany({ where: { workspaceId, retryOfId: { in: frontier } }, select, orderBy: [{ attempt: "asc" }, { createdAt: "asc" }] });
    const fresh = children.filter((run) => !seen.has(run.id));
    for (const run of fresh) seen.add(run.id);
    attempts.push(...fresh);
    frontier = fresh.map((run) => run.id);
  }
  const clusterIds = [...new Set(attempts.flatMap((run) => run.failureClusterId && run.failureCluster?.workspaceId === workspaceId ? [run.failureClusterId] : []))];
  const effective = attempts.find((run) => run.id === effectiveRunId);
  const failureClusterId = effective?.failureCluster?.workspaceId === workspaceId && effective.failureClusterId
    ? effective.failureClusterId
    : [...attempts].reverse().find((run) => run.failureCluster?.workspaceId === workspaceId && run.failureClusterId)?.failureClusterId ?? null;
  const links = clusterIds.length ? await prisma.defectLink.findMany({
    where: { workspaceId, clusterId: { in: clusterIds }, cluster: { workspaceId }, connection: { workspaceId }, issueId: { not: null }, issueUrl: { not: null } },
    select: { id: true, clusterId: true, issueKey: true, issueUrl: true, remoteState: true, remoteStatus: true, connection: { select: { provider: true } } },
    orderBy: { createdAt: "asc" },
  }) : [];
  const defects: NativeDefectEvidence[] = links.flatMap((link) => {
    const url = trackerEvidenceUrl(link.issueUrl, link.connection.provider);
    return url ? [{ id: link.id, key: link.issueKey, url, state: link.remoteState, remoteStatus: link.remoteStatus, provider: link.connection.provider as NativeDefectEvidence["provider"], clusterId: link.clusterId }] : [];
  });
  const evidenceAt = new Date(Math.max(...attempts.flatMap((run) => [run.createdAt.getTime(), run.finishedAt?.getTime() || 0])));
  return { failureClusterId, defects, evidenceAt };
}

export async function evaluatePlanCase(
  workspaceId: string,
  entry: TestPlanCase,
  executionId: string | null,
) {
  const definition = readCaseDefinition(entry.definitionSnapshot);
  const current = entry.testCaseId ? await getCurrentTestCaseDefinition(prisma, workspaceId, entry.testCaseId).catch(() => null) : null;
  const stale = !current || current.definitionHash !== entry.definitionHash;
  const flowId = definition.linkedFlow?.id || definition.flowId;
  const evidenceRuns = flowId && executionId
    ? await prisma.run.findMany({ where: { workspaceId, testPlanId: entry.testPlanId, flowId, retryOfId: null, parameters: { contains: `"__testPlanExecutionId":"${executionId}"` } }, orderBy: { createdAt: "asc" } })
    : [];
  if (entry.runId && !evidenceRuns.some((run) => run.id === entry.runId)) {
    const attached = await prisma.run.findFirst({ where: { id: entry.runId, workspaceId } });
    if (attached) evidenceRuns.push(attached);
  }
  let effectiveStatus: EvidenceState = entry.status as CaseStatus;
  const runEvidence: PlanRunEvidence[] = [];
  let latestExecutionAt = 0;
  if (entry.runId && evidenceRuns.length === 0) effectiveStatus = "untested";
  if (evidenceRuns.length > 0) {
    effectiveStatus = "passed";
    for (const run of evidenceRuns) {
      const verdict = await getQualityVerdict(workspaceId, run.id);
      const matches = run.flowId === flowId && run.createdAt >= entry.createdAt && (!definition.linkedFlow?.definitionHash || snapshotFlowHash(run.executionDefinition) === definition.linkedFlow.definitionHash);
      const state = !matches ? "stale" : !verdict || !verdict.terminal ? "pending" : verdict.quarantined ? "blocked" : verdict.status;
      const { evidenceAt: executionAt, ...trace } = await logicalRunTrace(workspaceId, verdict?.rootRunId || run.id, verdict?.effectiveRunId || null);
      latestExecutionAt = Math.max(latestExecutionAt, executionAt?.getTime() || 0);
      runEvidence.push({ id: run.id, status: state, browser: run.browser, environment: run.environment, deviceProfileKey: run.deviceProfileKey, effectiveRunId: verdict?.effectiveRunId || null, ...trace, reasons: verdict?.reasons || [] });
      if (state === "stale") effectiveStatus = "stale";
      else if (effectiveStatus !== "stale" && ["failed", "blocked"].includes(state)) effectiveStatus = state as EvidenceState;
      else if (effectiveStatus === "passed" && state === "pending") effectiveStatus = "pending";
    }
  }
  if (stale) effectiveStatus = "stale";
  const evidenceAt = new Date(Math.max(entry.completedAt?.getTime() || entry.createdAt.getTime(), latestExecutionAt, ...evidenceRuns.map((run) => run.createdAt.getTime())));
  return { ...entry, definition, stale, effectiveStatus, runEvidence, evidenceAt, evidence: parseStoredJson<string[]>(entry.evidence, []), stepResults: parseStoredJson(entry.stepResults, []) };
}

export function summarizeCases(entries: Array<{ effectiveStatus: string }>) {
  const counts: Record<string, number> & Record<EvidenceState,number> = { passed: 0, failed: 0, blocked: 0, skipped: 0, retest: 0, untested: 0, pending: 0, stale: 0 };
  for (const entry of entries) counts[entry.effectiveStatus] = (counts[entry.effectiveStatus] || 0) + 1;
  return { total: entries.length, ...counts, ready: entries.length > 0 && entries.every((entry) => entry.effectiveStatus === "passed") };
}

export async function getPlanDetail(workspaceId: string, planId: string) {
  const plan = await requirePlan(workspaceId, planId);
  const entries = await prisma.testPlanCase.findMany({ where: { testPlanId: plan.id }, orderBy: { createdAt: "asc" } });
  const members = await prisma.workspaceMember.findMany({ where: { workspaceId, userId: { in: entries.flatMap((entry) => entry.assigneeId ? [entry.assigneeId] : []) } }, select: { user: { select: { id: true, name: true, email: true } } } });
  const cases = await Promise.all(entries.map(async (entry) => ({ ...await evaluatePlanCase(workspaceId, entry, plan.executionId), assignee: members.find((member) => member.user.id === entry.assigneeId)?.user || null })));
  return { ...plan, cases, readiness: summarizeCases(cases) };
}

export async function getRequirementCoverage(workspaceId: string, requirementId: string) {
  const requirement = await prisma.requirement.findFirst({ where: { id: requirementId, workspaceId }, include: { cases: true } });
  if (!requirement) throw new HTTPException(404, { message: "Requirement not found." });
  const cases = await Promise.all(requirement.cases.map(async (link) => {
    const current = link.testCaseId ? await getCurrentTestCaseDefinition(prisma, workspaceId, link.testCaseId).catch(() => null) : null;
    const definition = readCaseDefinition(link.definitionSnapshot);
    let status = !current || current.definitionHash !== link.definitionHash ? "stale" : "untested";
    let planEvidence: { planId: string; caseId: string; status: string; runEvidence: PlanRunEvidence[] } | null = null;
    if (link.testCaseId) {
      const entries = await prisma.testPlanCase.findMany({
        where: { testCaseId: link.testCaseId, definitionHash: link.definitionHash, testPlan: { workspaceId, status: { not: "archived" }, ...(requirement.releaseId ? { releaseId: requirement.releaseId } : {}) } },
        orderBy: { updatedAt: "desc" }, include: { testPlan: { select: { executionId: true } } },
      });
      if (entries.length) {
        const evaluated = await Promise.all(entries.map((entry) => evaluatePlanCase(workspaceId, entry, entry.testPlan.executionId)));
        const result = evaluated.sort((left, right) => right.evidenceAt.getTime() - left.evidenceAt.getTime())[0];
        // Stale scope remains stale, but its frozen evidence and linked
        // defects are still useful historical provenance for investigation.
        if (status !== "stale") status = result.effectiveStatus;
        planEvidence = { planId: result.testPlanId, caseId: result.id, status: result.effectiveStatus, runEvidence: result.runEvidence };
      }
    }
    return { ...link, definition, status, planEvidence };
  }));
  const status = cases.length === 0 ? "uncovered"
    : cases.some((item) => item.status === "stale") ? "stale"
      : cases.some((item) => ["failed", "blocked"].includes(item.status)) ? "failed"
        : cases.every((item) => item.status === "passed") ? "passed" : "untested";
  return { ...requirement, cases, coverage: { status, total: cases.length, passed: cases.filter((item) => item.status === "passed").length } };
}

export async function getReleaseDetail(workspaceId: string, releaseId: string) {
  const release = await requireRelease(workspaceId, releaseId);
  const [plans, requirements, securityGate] = await Promise.all([
    prisma.testPlan.findMany({ where: { workspaceId, releaseId }, orderBy: { createdAt: "desc" } }),
    prisma.requirement.findMany({ where: { workspaceId, releaseId, status: "active" }, orderBy: { key: "asc" } }),
    readReleaseSecurity(release),
  ]);
  const [planDetails, requirementDetails] = await Promise.all([
    Promise.all(plans.filter((plan) => plan.status !== "archived").map((plan) => getPlanDetail(workspaceId, plan.id))),
    Promise.all(requirements.map((requirement) => getRequirementCoverage(workspaceId, requirement.id))),
  ]);
  const readiness = summarizeCases(planDetails.flatMap((plan) => plan.cases));
  const uncoveredRequirements = requirementDetails.filter((item) => item.coverage.status !== "passed").length;
  return {
    ...release,
    securityGate,
    plans: plans.map((plan) => ({ ...plan, readiness: planDetails.find((detail) => detail.id === plan.id)?.readiness || null })),
    requirements: requirementDetails,
    readiness: {
      ...readiness, requirements: requirements.length, uncoveredRequirements,
      ready: readiness.ready && uncoveredRequirements === 0 && (!securityGate || securityGate.status === "passed"),
    },
  };
}
