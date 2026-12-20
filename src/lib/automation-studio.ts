import type { SyncFile } from "./sync";

export type Snapshot = { source: "playwright" | "cypress"; project: string; commit?: string; files: SyncFile[] };
export type SnapshotReview = {
  revision: string; version: number; baseline: string | null; warnings: string[];
  rows: { id: string; title: string; file: string; state: "added" | "changed" | "deleted" | "same" }[];
};
export const mockMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type Mock = {
  id: string; name: string; method: typeof mockMethods[number]; status: number; delay: number; expiresAt: string;
};
export type Named = { id: string; name: string };
export type Dependencies = {
  flow: Named; prerequisites: Named[]; consumers: Named[]; fragments: Named[]; services: string[];
  suites: (Named & { dataset: Named | null })[];
  cases: (Named & { shared: Named[] })[];
};
export type RunSummary = {
  id: string; flowId: string; flow: { name: string }; environment: string; environmentId: string | null;
  browser: string; duration: number | null; status: string; definitionRevisionId: string | null; createdAt: string;
};
type ComparedStep = { action: string; status: string; duration: number | null; http: number | null };
export type Comparison = {
  runs: (RunSummary & { verdict: string; effectiveRunId: string })[];
  steps: { id: string; before?: ComparedStep; after?: ComparedStep }[];
};
