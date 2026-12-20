import type { TestCaseSummary } from "./types";

export const stageNames = { draft: "Draft", review: "In review", approved: "Approved", published: "Published" } as const;
export const healthNames = {
  incomplete: "Incomplete steps", missing: "Missing expectations", stale: "Not updated in 180 days",
  automation: "Automation noise", required: "Required fields missing", changed: "Review outdated",
} as const;
export const columnNames = {
  priority: "Priority", status: "Status", health: "Health", review: "Approval", assignee: "Assignee",
  result: "Last result", steps: "Steps", automation: "Automation", updated: "Updated", folder: "Suite", tags: "Tags",
} as const;
export type Column = keyof typeof columnNames;
export type Health = keyof typeof healthNames;
export type Stage = keyof typeof stageNames;
export type Filter = {
  search: string; status: string; priority: string; health: string; folder: string;
  reviewer: string; assignee: string; automation: string;
  columns: Column[]; sort: Column | "title"; desc: boolean;
};
export const emptyFilter: Filter = {
  search: "", status: "", priority: "", health: "", folder: "", reviewer: "", assignee: "", automation: "",
  columns: ["priority", "health", "review", "assignee"], sort: "updated", desc: true,
};
export type CaseField = { id: string; name: string; required: boolean; options: string[]; version: number };
export type CaseFolder = { id: string; name: string; parentId: string | null };
export type StepLink = { caseId: string; stepId: string };
export type SharedStep = {
  id: string; name: string; instruction: string; expectedResult: string | null; version: number; links: StepLink[];
};
export type ReviewState = { stage: Stage; submittedBy?: string; approvedBy?: string; note?: string };
export type LibraryCase = TestCaseSummary & {
  externalId: string | null; suiteId: string | null; assigneeId: string | null;
  fields: Record<string, string>; health: Health[]; review: ReviewState; revision: string;
};
export type Library = {
  cases: LibraryCase[]; folders: CaseFolder[]; members: { id: string; name: string }[];
  fields: CaseField[]; shared: SharedStep[];
  views: { id: string; name: string; filter: Filter; shared: boolean; mine: boolean }[];
};

export function tagsOf(raw: string): string[] {
  try {
    const tags = JSON.parse(raw);
    return Array.isArray(tags) ? tags.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}
