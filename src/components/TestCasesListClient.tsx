import { useProjects, useProjectSelection, ProjectBadge, ProjectSelect } from "@/components/Projects";
import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Library } from "@/lib/case-library";
import { testCasesQueryOptions } from "@/lib/api";
import { inProject } from "@/lib/projects";
import { fetchJson } from "@/lib/fetch-json";
import { CaseLibrary } from "./case-library/CaseLibrary";
import Icon from "./navbar/Icon";
import { Glyph } from "./run-history/presentation";
import "./case-library/workspace.css";
import type { TestCaseSummary, TestCaseCoverage } from "@/lib/types";
import { ExportDialog, ImportDialog } from "./TestCaseIODialogs";
import GenerateTestCasesDialog from "./GenerateTestCasesDialog";
import DedupTestCasesDialog from "./DedupTestCasesDialog";
import SyncButton from "./sync/SyncButton";

type Props = { testCases: TestCaseSummary[]; coverage?: TestCaseCoverage; importSource?: "qase" };

const STATUS_FILTERS = ["all", "draft", "active", "archived"] as const;

const STATUS_STYLES: Record<string, string> = {
  draft: "bg-slate-500/10 text-slate-400 border border-slate-500/20",
  active: "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20",
  archived: "bg-amber-500/10 text-amber-400 border border-amber-500/20",
};

const PRIORITY_STYLES: Record<string, string> = {
  critical: "bg-rose-500/10 text-rose-400",
  high: "bg-amber-500/10 text-amber-400",
  medium: "bg-slate-500/10 text-slate-400",
  low: "bg-slate-500/5 text-slate-500",
};

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function parseTags(tags: string): string[] {
  try {
    const parsed = JSON.parse(tags);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const RESULT_BADGE: Record<string, string> = {
  passed: "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20",
  failed: "bg-rose-500/10 text-rose-400 border border-rose-500/20",
};

export default function TestCasesListClient({ testCases: initial, coverage, importSource }: Props) {
  const { user } = useAuth();
  const editable = can(user?.activeWorkspace, "cases:write");
  const canMerge = editable && can(user?.activeWorkspace, "cases:delete");
  const navigate = useNavigate();
  const client = useQueryClient();
  const workspace = user?.activeWorkspace;
  const [simple, setSimple] = useState<boolean>();
  const [page, setPage] = useState(0);
  const { view, preview } = useSearch({ from: "/dashboard/test-cases/" });
  const compact = (view || preview) ? false : simple ?? user?.compactMode;
  const [scope, setScope] = useState<string[]>([]);
  const { projectId } = useProjects();
  const [target, setTarget] = useState(projectId);
  const library = useQuery({
    queryKey: ["case-library", workspace?.id, user?.id, { projectId }],
    queryFn: ({ signal }) => fetchJson<Library>(inProject("/api/case-library", projectId), { signal }),
    enabled: !!workspace,
    staleTime: 0,
  });
  const testCases = library.data?.cases ?? initial;
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [priorityFilter, setPriorityFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState("");
  const pageSize = 50;
  const pageQuery = useQuery({
    ...testCasesQueryOptions({
      projectId, priority: priorityFilter === "all" ? undefined : priorityFilter,
      status: statusFilter === "all" ? undefined : statusFilter,
      tag, search, offset: page * pageSize, limit: pageSize + 1,
    }),
    enabled: !!compact,
  });
  const rows = pageQuery.data?.slice(0, pageSize) ?? [];
  const [exportOpen, setExportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [dedupOpen, setDedupOpen] = useState(false);

  function closeImport() {
    setImportOpen(false);
    if (importSource) void navigate({ to: "/dashboard/test-cases", search: {}, replace: true });
  }
  function handleGenerated(_count: number) {
    window.location.reload();
  }
  function handleMerged() {
    // Don't reload immediately — the dedup dialog stays open so the user
    // can merge multiple clusters in a row. Reload when they Close.
  }

  const filtered = testCases.filter((tc) => {
    if (statusFilter !== "all" && tc.status !== statusFilter) return false;
    if (priorityFilter !== "all" && tc.priority !== priorityFilter) return false;
    if (tag && !parseTags(tc.tags).includes(tag)) return false;
    if (search && !tc.title.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const selection = useProjectSelection("testCaseIds", filtered);
  async function createTestCase() {
    const title = newTitle.trim();
    if (!title || creating) return;
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/api/test-cases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, workspaceId: workspace?.id, projectId: target }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error || "Failed to create");
        setCreating(false);
        return;
      }
      const data = await res.json();
      void client.invalidateQueries({ queryKey: ["projects"] });
      setNewTitle("");
      navigate({ to: "/dashboard/test-cases/$id", params: { id: data.id } });
    } catch {
      setError("Network error");
    }
    setCreating(false);
  }

  return (
    <>

        <div className="tl-workspace">
          <header className="tl-header">
            <h1 className="font-display" aria-label="Manage your test cases">Test cases</h1>
            {coverage && coverage.total > 0 && (
              <div className="tl-coverage">
                <span aria-hidden="true"><i style={{ width: (coverage.passing / coverage.total) * 100 + "%" }} /></span>
                <span><b>{coverage.passing}</b> / {coverage.total} passing</span>
              </div>
            )}
            <button type="button" className="tl-text" onClick={() => {
              if (view || preview) void navigate({ to: "/dashboard/test-cases", search: {}, replace: true });
              setSimple(!compact);
            }}>
              <Icon name={compact ? "suite" : "doc"}/>
              {compact ? "Show case library" : "Simple list"}
            </button>
            <SyncButton />
            <button type="button" onClick={() => setImportOpen(true)} className="tl-btn"
              title="Import test cases from another tool or a CSV/JSON file">Import</button>
            <button type="button" onClick={() => setExportOpen(true)} className="tl-btn"
              title="Export test cases as JSON or CSV">Export</button>
          </header>

          {editable && <form className="tl-create" onSubmit={e => {e.preventDefault();void createTestCase();}}>
            <input type="text" value={newTitle} onChange={e => setNewTitle(e.target.value)}
              aria-label="New test case title" placeholder="New test case title" maxLength={200} className="tl-field" />
            <ProjectSelect value={target} onChange={setTarget} />
            <button type="submit" disabled={creating || !newTitle.trim()} className="tl-btn tl-primary">
              <Icon name="plus"/>{creating ? "Creating…" : "Create Test Case"}
            </button>
            <button type="button" onClick={() => setGenerateOpen(true)} className="tl-btn"
              title="Generate test cases with AI from recorded flows and run history">
              <Icon name="ai"/>Generate with AI
            </button>
            <button type="button" onClick={() => setDedupOpen(true)} className="tl-btn"
              title="Use AI to find duplicate test cases in your library">
              <Glyph name="search"/>Find duplicates
            </button>
          </form>}
          {error && <p role="alert" className="my-2 text-sm text-rose-400">{error}</p>}

          {!compact && workspace ? library.data ? (
            <CaseLibrary key={workspace.id} account={user!.id} viewId={view} previewId={preview} data={library.data} workspace={workspace} onScope={setScope} />
          ) : library.error ? (
            <p className="mt-6 text-sm text-rose-400" role="alert">
              {library.error.message} <button type="button" className="underline" onClick={() => void library.refetch()}>Retry</button>
            </p>
          ) : <p role="status" className="mt-6 text-sm text-slate-400">Loading case library…</p> : <>
          {selection.controls}
          <div className="tl-simple-tools">
            <div className="flex gap-1">
              {STATUS_FILTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={statusFilter === s} onClick={() => { setPage(0); setStatusFilter(s); }}
                  className={`rounded-full px-3 py-1 text-xs font-bold capitalize transition-colors ${
                    statusFilter === s
                      ? "bg-cyan-500/10 text-cyan-400 border border-cyan-500/30"
                      : "bg-white/5 text-slate-400 border border-transparent hover:bg-white/10"
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
            <select
              value={priorityFilter}
              onChange={(e) => { setPage(0); setPriorityFilter(e.target.value); }}
              title="Filter by priority"
              className="rounded-lg border border-white/10 bg-slate-900 px-3 py-1.5 text-xs text-white outline-none focus:border-cyan-500"
            >
              <option value="all" className="bg-slate-900 text-white">All priorities</option>
              <option value="critical" className="bg-slate-900 text-white">Critical</option>
              <option value="high" className="bg-slate-900 text-white">High</option>
              <option value="medium" className="bg-slate-900 text-white">Medium</option>
              <option value="low" className="bg-slate-900 text-white">Low</option>
            </select>
            <select className="project-select" value={tag} aria-label="Filter by tag" onChange={e => { setPage(0); setTag(e.target.value); }}>
              <option value="">All tags</option>
              {[...new Set(testCases.flatMap(item => parseTags(item.tags)))].sort().map(item => <option key={item} value={item}>{item}</option>)}
            </select>
            <input
              value={search}
              onChange={(e) => { setPage(0); setSearch(e.target.value); }}
              type="search" aria-label="Search title" placeholder="Search title..."
              className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs outline-none focus:border-cyan-500 text-white placeholder:text-slate-500 w-48"
            />
          </div>

          <div className="tl-simple">
            {pageQuery.error ? <p role="alert">{pageQuery.error.message}</p> : pageQuery.isLoading ? (
              <p role="status">Loading cases…</p>
            ) : !rows.length ? (
              <div className="rounded-xl border border-white/5 bg-white/5 px-6 py-8 text-center text-sm text-slate-400">
                {testCases.length === 0 ? "No test cases yet. Create one above to get started." : "No test cases match your filters."}
              </div>
            ) : (
              rows.map((tc) => {
                const tags = parseTags(tc.tags);
                return (
                  <div key={tc.id} className="project-row">{selection.check(tc.id, tc.title)}
                    <Link
                      to="/dashboard/test-cases/$id" params={{ id: tc.id }}
                      className="group flex items-center justify-between rounded-xl border border-white/5 bg-white/[0.03] px-6 py-5 transition-all hover:bg-white/10 hover:border-white/20"
                    >
                      <div className="min-w-0 flex-1">
                        <strong className="block font-display text-lg tracking-tight text-white group-hover:text-cyan-300 transition-colors truncate">{tc.title}</strong><ProjectBadge id={tc.projectId} />
                        <div className="mt-2 flex flex-wrap gap-2 text-[10px] font-bold uppercase tracking-widest">
                          <span className={`rounded-full px-2.5 py-0.5 ${STATUS_STYLES[tc.status] || STATUS_STYLES.draft}`}>{tc.status}</span>
                          <span className={`rounded-full px-2.5 py-0.5 ${PRIORITY_STYLES[tc.priority] || PRIORITY_STYLES.medium}`}>{tc.priority}</span>
                          {tc._count?.steps ? <span className="bg-white/5 px-2.5 py-0.5 rounded-full text-slate-400">{tc._count.steps} steps</span> : null}
                          {tc.flow && <span className="bg-cyan-500/10 text-cyan-400 px-2.5 py-0.5 rounded-full">{tc.flow.name}</span>}
                          {tc.latestResult ? (
                            <span className={`px-2.5 py-0.5 rounded-full ${RESULT_BADGE[tc.latestResult.status] || RESULT_BADGE.failed}`}>{tc.latestResult.status}</span>
                          ) : (
                            <span className="bg-white/5 text-slate-500 px-2.5 py-0.5 rounded-full border border-white/10">untested</span>
                          )}
                        </div>
                        {tags.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {tags.map((tag) => (
                              <span key={tag} className="rounded-full bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 text-[10px] font-medium text-indigo-300">{tag}</span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-3 shrink-0 ml-4">
                        <span className="text-xs text-slate-500">{timeAgo(tc.updatedAt)}</span>
                        <svg className="h-5 w-5 text-slate-600 transition-colors group-hover:text-cyan-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                        </svg>
                      </div>
                    </Link>
                  </div>
                );
              })
            )}
            {(page > 0 || (pageQuery.data?.length ?? 0) > pageSize) && <div className="flex items-center justify-end gap-3 text-sm">
              <button type="button" className="tl-btn" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
              <span>Page {page + 1}</span>
              <button type="button" className="tl-btn" disabled={(pageQuery.data?.length ?? 0) <= pageSize} onClick={() => setPage(page + 1)}>Next</button>
            </div>}
          </div>
          </>}
        </div>

        {exportOpen && (
          <ExportDialog
            selectedIds={compact || !library.data ? filtered.map((tc) => tc.id) : scope}
            onClose={() => setExportOpen(false)}
          />
        )}
        {(importOpen || importSource) && (
          <ImportDialog
            initialSource={importSource}
            onClose={closeImport}
            onImported={() => {
              void client.invalidateQueries({ queryKey: ["test-cases"] });
              void client.invalidateQueries({ queryKey: ["case-library"] });
              void client.invalidateQueries({ queryKey: ["suites"] });
            }}
          />
        )}
        {editable && generateOpen && (
          <GenerateTestCasesDialog
            onClose={() => setGenerateOpen(false)}
            onSaved={(count) => {
              setGenerateOpen(false);
              handleGenerated(count);
            }}
          />
        )}
        {editable && dedupOpen && (
          <DedupTestCasesDialog
            canMerge={canMerge}
            cases={
              new Map(
                testCases.map((tc) => [
                  tc.id,
                  {
                    id: tc.id,
                    title: tc.title,
                    description: tc.description,
                    priority: tc.priority,
                    tags: parseTags(tc.tags),
                  },
                ]),
              )
            }
            onClose={() => {
              setDedupOpen(false);
              // Any merges that happened need a refresh to reflect.
              // Cheap to reload after dialog closes.
              window.location.reload();
            }}
            onMerged={handleMerged}
          />
        )}
    </>
  );
}
