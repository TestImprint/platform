export type LocalFormat = "playwright" | "cypress" | "junit" | "xunit";
export type SyncFile = { path: string; content: string };
export type SyncItem = {
  kind: "case" | "suite";
  id: string;
  parentId: string | null;
  title: string;
  description: string | null;
  status?: string;
  priority?: string;
  tags?: string[];
  steps?: { instruction: string; expectedResult: string | null }[];
  file?: string;
  pushBlocked?: string;
};
export type SyncCatalog = { items: SyncItem[]; warnings: string[] };
export type SyncInput = {
  source: "qase" | LocalFormat;
  code?: string;
  project?: string;
  files?: SyncFile[];
};
export type SyncRow = {
  key: string;
  kind: SyncItem["kind"];
  state: "pull" | "push" | "conflict" | "same" | "missing" | "blocked";
  local: SyncItem | null;
  remote: SyncItem | null;
  reason?: string;
  pullBlocked?: string;
  pushBlocked?: string;
  dependsOn?: string[];
  changes: string[];
};
export type SyncAction = { key: string; direction: "pull" | "push" };
export type SyncPreview = { revision: string; rows: SyncRow[]; warnings: string[] };
export type SyncResult = { pulled: number; pushed: number; files: SyncFile[]; errors: string[]; warnings: string[] };
