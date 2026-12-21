import { queryOptions } from "@tanstack/react-query";
import { fetchJson } from "./fetch-json";

export type PlanningStatus = "untested" | "passed" | "failed" | "blocked" | "skipped" | "retest" | "pending" | "stale";
export type Readiness = { total: number; passed: number; failed: number; blocked: number; skipped: number; untested: number; retest: number; stale: number; pending: number; ready: boolean; requirements?: number; uncoveredRequirements?: number };
export type ReleaseSummary = { id: string; projectId?: string | null; name: string; description: string | null; status: string; targetDate: string | null; createdAt: string; _count?: { testPlans: number; requirements: number } };
export type PlanSummary = { id: string; name: string; description: string | null; status: string; releaseId: string | null; suiteId: string | null; templateId?: string | null; executionId: string | null; createdAt: string; _count?: { cases: number }; release?: { id: string; name: string; status?: string } | null; readiness?: Readiness | null };
export type PlanTemplateSummary = {
  id: string;
  name: string;
  projectId: string | null;
  version: number;
  updatedAt: string;
  caseCount: number;
  runCount: number;
};
export type PlanTemplateAssignment = { testCaseId: string; assigneeId: string | null };
export type PlanTemplateCase = PlanTemplateAssignment & {
  title: string;
  available: boolean;
  assigneeAvailable: boolean;
  definitionHash: string | null;
};
export type PlanTemplateRun = Pick<PlanSummary, "id" | "name" | "createdAt" | "status"> & {
  release: Pick<ReleaseSummary, "id" | "name"> | null;
  results: Pick<Readiness, "total" | "passed" | "failed" | "blocked" | "skipped" | "retest" | "untested">;
};
export type PlanTemplateDetail = PlanTemplateSummary & { cases: PlanTemplateCase[]; runs: PlanTemplateRun[] };
export type FrozenCase = { title: string; description?: string | null; preConditions?: string | null; postConditions?: string | null; linkedFlow?: { id: string; definitionHash: string } | null; steps: Array<{ id?: string; instruction: string; expectedResult?: string | null }> };
export type StepEvidence = { index: number; status: string; notes: string };
export type NativeDefectEvidence = { id: string; key: string | null; url: string; state: string | null; remoteStatus: string | null; provider: "jira" | "linear" | "github"; clusterId: string };
export type PlanRunEvidence = { id: string; status: string; environment: string; browser: string; reasons: string[]; deviceProfileKey: string; effectiveRunId: string | null; failureClusterId: string | null; defects: NativeDefectEvidence[] };
export type PlanCase = { id: string; testCaseId: string | null; testPlanId: string; testCaseRevisionId: string | null; definitionHash: string; definition: FrozenCase; status: string; effectiveStatus: PlanningStatus; stale: boolean; assigneeId: string | null; assignee: { id: string; name: string | null; email: string } | null; notes: string; evidence: string[]; stepResults: StepEvidence[]; runId: string | null; updatedAt: string; runEvidence: PlanRunEvidence[] };
export type PlanDetail = PlanSummary & { cases: PlanCase[]; readiness: Readiness };
export type Requirement = { id: string; projectId?: string | null; key: string; title: string; description: string | null; releaseId: string | null; status: string; coverage: { status: string; total: number; passed: number }; cases: Array<{ id: string; testCaseId: string | null; definitionHash: string; definition: FrozenCase; status: string; planEvidence: { planId: string; caseId: string; status: string; runEvidence: PlanRunEvidence[] } | null }> };
export type ReleaseDetail = ReleaseSummary & { plans: PlanSummary[]; requirements: Requirement[]; readiness: Readiness };
export type CaseChoice = { id: string; title: string; status: string };
export type MemberChoice = { id: string; name: string | null; email: string };
export type PlanningHistory = { id: string; status: string; notes: string; evidence: string[]; stepResults: StepEvidence[]; definitionHash: string; runId: string | null; createdAt: string; user: MemberChoice | null };

export const planningQuery = <T>(path: string) => queryOptions({ queryKey: ["planning", path], queryFn: () => fetchJson<T>(path) });
export function planningWrite<T>(path: string, method: string, body?: unknown): Promise<T> {
  return fetchJson<T>(path, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
}
