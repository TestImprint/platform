import { fetchJson } from "@/lib/fetch-json";
import type { ImportSummary } from "../TestCaseIODialogs";

export type Project = { code: string; workspaceId: string; connectionUpdatedAt: string };
export type Page = { search: string; offset: number; limit: number };
export type Case = { id: number; title: string; priority: string; steps: number; existing: boolean };
export type CasePage = { total: number; offset: number; limit: number; cases: Case[] };
export type Selection = Map<number, Case & { page: Page }>;
export type Progress = { kind: "select" | "import"; done: number; total: number; stopping?: boolean };

export function readPage(project: Project, page: Page, signal: AbortSignal) {
  const params = new URLSearchParams({
    ...project, search: page.search, offset: String(page.offset), limit: String(page.limit),
  });
  return fetchJson<CasePage>("/api/qase/cases?" + params, { signal, cache: "no-store" });
}

export function updateSelection(selected: Selection, rows: Case[], page: Page, add: boolean, replace: boolean) {
  const next = new Map(selected);
  for (const row of rows) {
    if (!add) next.delete(row.id);
    else if (!row.existing || replace) next.set(row.id, { ...row, page });
  }
  return next;
}

// Resolve a search to explicit IDs before changing the selection. Never silently
// apply a partial page scan, or turn a previously selected ID into a wildcard.
export async function selectResults(
  project: Project, search: string, total: number, selected: Selection, replace: boolean,
  signal: AbortSignal, progress: (value: Progress) => void,
) {
  const next = new Map(selected);
  const seen = new Set<number>();
  const changed = "The Qase results changed while loading. Refresh the search and try again.";
  let skipped = 0;
  for (let offset = 0; offset < total;) {
    signal.throwIfAborted();
    const page = { search, offset, limit: 100 };
    const result = await readPage(project, page, signal);
    signal.throwIfAborted();
    if (result.total !== total || result.offset !== offset || !result.cases.length || offset + result.cases.length > total) {
      throw new Error(changed);
    }
    for (const item of result.cases) {
      if (seen.has(item.id)) throw new Error(changed);
      seen.add(item.id);
      if (item.existing && !replace) {
        skipped++;
        next.delete(item.id);
      } else next.set(item.id, { ...item, page });
    }
    offset += result.cases.length;
    progress({ kind: "select", done: offset, total });
  }
  return { next, skipped };
}

// Group by the query that originally supplied each ID. This lets a single
// selection span searches, page sizes and offsets without re-reading each ID.
export async function importSelection(
  project: Project, selected: Selection, replaceMatching: boolean,
  signal: AbortSignal, progress: (value: Progress) => void,
) {
  const groups = new Map<string, { page: Page; caseIds: number[] }>();
  for (const { page, id } of selected.values()) {
    const key = JSON.stringify([page.search, page.offset, page.limit]);
    const group = groups.get(key) ?? { page, caseIds: [] };
    group.caseIds.push(id);
    groups.set(key, group);
  }
  const summary: ImportSummary = { sourceType: "qase", created: 0, replaced: 0, skipped: 0, total: selected.size, errors: [] };
  const remaining = new Map(selected);
  let problem = "";
  for (const group of groups.values()) {
    // An in-flight POST can already have committed. Finish it before stopping.
    if (signal.aborted) break;
    try {
      const result = await fetchJson<ImportSummary & { stopped?: boolean }>("/api/qase/import", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...project, ...group, replaceMatching }),
      });
      const failed = new Set(result.errors.map(row => row.index));
      for (const [index, id] of group.caseIds.entries()) if (!failed.has(index)) remaining.delete(id);
      summary.created += result.created;
      summary.replaced += result.replaced;
      summary.skipped += Math.max(0, result.skipped - failed.size);
      progress({ kind: "import", done: selected.size - remaining.size, total: selected.size });
      if (result.errors.length || result.stopped) {
        const first = result.errors[0];
        problem = first ? first.title + " · " + first.message : "Qase stopped this batch.";
        break;
      }
    } catch (error) {
      problem = error instanceof Error ? error.message : "Could not confirm this batch. Check imported cases before retrying.";
      break;
    }
  }
  return { remaining, summary, problem };
}
