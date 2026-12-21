import { normalizeExecutionParameters } from "../lib/product-namespace";
import { readSecurityReport, securityForPolicy } from "../lib/security-policy";
import { prisma } from "./db";
import { safeJson } from "./quality-intelligence";

export type QualityVerdict = {
  status: "pending" | "passed" | "failed";
  terminal: boolean;
  rootRunId: string;
  effectiveRunId: string;
  reasons: string[];
  attempt: number;
  attempts: number;
  quarantined: boolean;
};

export type VerdictRun = {
  id: string;
  retryOfId: string | null;
  status: string;
  attempt: number;
  qualityFinalizedAt: Date | string | null;
  visualReviewStatus: string;
  quarantined: boolean;
  metrics: string;
  accessibility: string;
  parameters: string;
  executionDefinition?: string | null;
  importedReportId?: string | null;
  externalTestId?: string | null;
  mobileTarget?: string | null;
};

type RequiredChecks = { performanceEnabled?: boolean; accessibilityEnabled?: boolean };

/** A release decision belongs to the logical run, including all retry attempts. */
export function evaluateQualityVerdict(
  attempts: VerdictRun[],
  requiredChecks: RequiredChecks = {},
): QualityVerdict {
  if (!attempts.length) throw new Error("A quality verdict requires at least one run.");
  const ids = new Set(attempts.map((run) => run.id));
  const root = attempts.find((run) => !run.retryOfId || !ids.has(run.retryOfId)) ?? attempts[0];
  const effective = [...attempts].sort((a, b) => b.attempt - a.attempt)[0];
  const result: QualityVerdict = {
    status: "pending", terminal: false, rootRunId: root.id, effectiveRunId: effective.id,
    reasons: [], attempt: effective.attempt, attempts: attempts.length,
    quarantined: effective.quarantined,
  };
  if (attempts.some((run) => !["passed", "failed", "error", "skipped"].includes(run.status))) {
    return { ...result, reasons: ["execution_pending"] };
  }
  if (attempts.some((run) => !run.qualityFinalizedAt)) {
    return { ...result, reasons: ["quality_finalizing"] };
  }
  if (effective.status === "skipped") return { ...result, status: "failed", terminal: true, reasons: ["execution_skipped"] };

  const reasons: string[] = [];
  const metrics = safeJson<Record<string, unknown>>(effective.metrics, {});
  const accessibility = safeJson<Record<string, unknown>>(effective.accessibility, {});
  const parameters = normalizeExecutionParameters(safeJson(effective.parameters, {}));
  const overrides = parameters.__testimprint && typeof parameters.__testimprint === "object"
    ? parameters.__testimprint as Record<string, unknown> : {};
  const performanceRequired = typeof metrics.required === "boolean"
    ? metrics.required : Boolean(requiredChecks.performanceEnabled || overrides.performance === true);
  const accessibilityRequired = typeof accessibility.required === "boolean"
    ? accessibility.required : Boolean(requiredChecks.accessibilityEnabled || overrides.accessibility === true);

  if (effective.status !== "passed") reasons.push("execution_failed");
  if (metrics.executionError) reasons.push("execution_error");
  if (effective.visualReviewStatus === "rejected") reasons.push("visual_rejected");
  if (!effective.mobileTarget && !effective.importedReportId && !effective.externalTestId) {
    // Never apply today's security settings retroactively to historical runs.
    const snapshot = safeJson<{ qualityPolicy?: { securityMode?: string; securityChecks?: string } }>(
      effective.executionDefinition, {},
    )?.qualityPolicy;
    const security = snapshot ? securityForPolicy(snapshot, metrics.security) : readSecurityReport(metrics.security);
    if (security?.mode === "enforce") {
      if (security.status === "unavailable") reasons.push("security_unavailable");
      if (security.status === "failed") reasons.push("security_policy_failed");
    }
  }
  if (performanceRequired) {
    const missing = Array.isArray(metrics.budgets) && metrics.budgets.some((check) =>
      !check || typeof check !== "object" || typeof (check as Record<string, unknown>).actual !== "number");
    if (metrics.error || typeof metrics.budgetPassed !== "boolean" || missing) {
      reasons.push("performance_unavailable");
    } else if (metrics.budgetPassed === false) reasons.push("performance_budget_failed");
  }
  if (accessibilityRequired) {
    if (accessibility.error || typeof accessibility.violationCount !== "number") {
      reasons.push("accessibility_unavailable");
    } else if (accessibility.violationCount > 0) reasons.push("accessibility_violations");
  }
  if (reasons.length) return { ...result, status: "failed", terminal: true, reasons };
  if (effective.visualReviewStatus === "pending") {
    return { ...result, reasons: ["visual_review_pending"] };
  }
  return { ...result, status: "passed", terminal: true };
}

const verdictSelect = {
  id: true, retryOfId: true, status: true, attempt: true, qualityFinalizedAt: true,
  visualReviewStatus: true, quarantined: true, metrics: true, accessibility: true, parameters: true,
  executionDefinition: true, importedReportId: true, externalTestId: true, mobileTarget: true,
} as const;

/** Workspace scoping applies at every traversal, including ancestors. */
export async function getQualityVerdict(workspaceId: string, runId: string): Promise<QualityVerdict | null> {
  const initial = await prisma.run.findFirst({ where: { id: runId, workspaceId }, select: { ...verdictSelect, workspaceId: true } });
  return initial ? getQualityVerdictForRun(initial) : null;
}

/** Reuse the detail row so a worker finishing mid-request cannot change its verdict. */
export async function getQualityVerdictForRun(initial: VerdictRun & { workspaceId: string }): Promise<QualityVerdict | null> {
  const { workspaceId } = initial;
  let root: VerdictRun = initial;
  const lineage = new Map([[root.id, root]]);
  for (let depth = 0; root.retryOfId && depth < 20; depth++) {
    const parent: VerdictRun | null = await prisma.run.findFirst({ where: { id: root.retryOfId, workspaceId }, select: verdictSelect });
    if (!parent || lineage.has(parent.id)) break;
    lineage.set(parent.id, parent);
    root = parent;
  }
  // Finalization and retry creation commit together. An unfinished attempt has
  // no children yet, even if the worker creates one after the detail read.
  if (!initial.qualityFinalizedAt) return evaluateQualityVerdict([...lineage.values()]);

  const attempts: VerdictRun[] = [root];
  let frontier = [root.id];
  for (let depth = 0; frontier.length && depth < 20; depth++) {
    const children = await prisma.run.findMany({
      where: { workspaceId, retryOfId: { in: frontier } }, select: verdictSelect,
      orderBy: [{ attempt: "asc" }, { createdAt: "asc" }],
    });
    frontier = children.filter((run) => !attempts.some((known) => known.id === run.id)).map((run) => run.id);
    for (const child of children) {
      if (frontier.includes(child.id)) attempts.push(lineage.get(child.id) ?? child);
    }
  }
  if (!attempts.includes(initial)) return null;
  const policy = await prisma.qualityPolicy.findUnique({ where: { workspaceId } });
  return evaluateQualityVerdict(attempts, policy ?? {});
}

export const getRunQualityVerdict = getQualityVerdict;
