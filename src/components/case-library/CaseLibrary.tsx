import { MoveProject, ProjectBadge } from "@/components/Projects";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { BulkCleanup } from "@/components/ai-studio/BulkCleanup";
import { fetchJson } from "@/lib/fetch-json";
import type { ActiveWorkspace } from "@/lib/auth";
import { can } from "@/lib/permissions";
import {
  columnNames, healthNames, stageNames, emptyFilter, tagsOf, type Filter, type Library, type LibraryCase,
} from "@/lib/case-library";
import { LibraryTree, dragCase } from "./LibraryTree";
import { LibraryActions, type Open } from "./LibraryActions";
import { Glyph } from "../run-history/presentation";
import { Inspector } from "./Inspector";
import { automation, button, field, folderPaths, Options, priorities, primary, statuses, type Submit } from "./ui";

type Sort = Filter["sort"];
type Props = { account: string; viewId?: string; previewId?: string; data: Library; workspace: ActiveWorkspace; onScope: (ids: string[]) => void };
const numberSort = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const externalId = (row: LibraryCase) => row.externalId?.replace(/^qase:([^:]+):(\d+)$/, "$1-$2") ?? "";
const tone: Record<string, string> = {
  low: "text-slate-400", high: "text-amber-300", critical: "text-rose-300", medium: "text-slate-300",
  failed: "text-rose-300", passed: "text-emerald-300", Published: "text-emerald-300", "In review": "text-cyan-300",
};
const header = "px-2 py-3 text-left text-xs font-semibold text-slate-400";
const select = field + " text-xs!";

export function CaseLibrary({ account, viewId, previewId, data, workspace, onScope }: Props) {
  const client = useQueryClient();
  const editable = can(workspace, "cases:write");
  const organize = can(workspace, "suites:write");
  const manager = can(workspace, "quality:manage");
  const navigate = useNavigate();
  const historyKey = ["case-navigation", account, workspace.id];
  const savedView = data.views.find(v => v.id === viewId);
  const [filter, setFilter] = useState(() => savedView?.filter ?? (previewId ? emptyFilter : client.getQueryData<Filter>(historyKey) ?? emptyFilter));
  const applied = useRef<string | undefined>(undefined);
  const [selected, setSelected] = useState(new Set<string>());
  const [inspectId, setInspectId] = useState(previewId ?? "");
  const [action, setAction] = useState<Parameters<Open>[0]>();
  const [more, setMore] = useState(false);
  const [limit, setLimit] = useState(25);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const folders = useMemo(() => folderPaths(data.folders), [data.folders]);
  const preview = data.cases.find(row => row.id === inspectId);
  const names = useMemo(() => new Map(data.members.map(m => [m.id, m.name])), [data.members]);
  const suites = useMemo(() => new Map(folders.map(f => [f.id, f.label])), [folders]);
  const values = useMemo(() => (row: LibraryCase, key: Sort): string => {
    switch (key) {
      case "health": return row.health.map(issue => healthNames[issue]).join(", ") || "Healthy";
      case "review": return stageNames[row.review.stage];
      case "assignee": return names.get(row.assigneeId ?? "") ?? "Unassigned";
      case "result": return row.latestResult?.status ?? "Untested";
      case "steps": return String(row._count?.steps ?? 0);
      case "automation": return row.automationStatus || "Not automated";
      case "updated": return row.updatedAt;
      case "folder": return suites.get(row.suiteId ?? "") ?? "Unfiled";
      case "tags": return tagsOf(row.tags).join(", ") || "—";
      default: return row[key];
    }
  }, [names, suites]);
  const matches = useMemo(() => {
    const folderIds = new Set(folders.filter(f => f.path.some(n => n.id === filter.folder)).map(f => f.id));
    const needle = filter.search.toLowerCase().trim();
    const rows = data.cases.filter(row => {
      if (filter.folder && (filter.folder === "none" ? !!row.suiteId : !folderIds.has(row.suiteId ?? ""))) return false;
      if (filter.status && filter.status !== row.status) return false;
      if (filter.priority && filter.priority !== row.priority) return false;
      if (filter.assignee && filter.assignee !== (row.assigneeId ?? "none")) return false;
      if (filter.automation && filter.automation !== values(row, "automation")) return false;
      if (filter.reviewer && filter.reviewer !== row.review.stage) return false;
      if (filter.health === "healthy") { if (row.health.length) return false; }
      else if (filter.health === "any") { if (!row.health.length) return false; }
      else if (filter.health && !row.health.some(key => key === filter.health)) return false;
      return !needle || [row.title, externalId(row), ...tagsOf(row.tags), ...Object.values(row.fields)]
        .some(value => value.toLowerCase().includes(needle));
    });
    const key = filter.sort;
    const compare = (a: LibraryCase, b: LibraryCase) => {
      if (key === "priority") return priorities.indexOf(a.priority) - priorities.indexOf(b.priority);
      if (key === "health") return a.health.length - b.health.length;
      return numberSort.compare(values(a, key), values(b, key));
    };
    return rows.sort((a, b) => filter.desc ? compare(b, a) : compare(a, b));
  }, [data.cases, filter, folders, values]);
  const selection = useMemo(() => data.cases.filter(r => selected.has(r.id)), [data.cases, selected]);
  const selectedIds = useMemo(() => selection.map(row => row.id), [selection]);
  useEffect(() => { onScope(selectedIds.length ? selectedIds : matches.map(r => r.id)); }, [matches, selectedIds, onScope]);
  const pages = Math.max(1, Math.ceil(matches.length / limit));
  const page = Math.min(index, pages - 1);
  const start = page * limit;
  const rows = matches.slice(start, start + limit);
  const pageSelected = rows.filter(row => selected.has(row.id)).length;
  const matchingSelected = matches.filter(row => selected.has(row.id)).length;
  const chosen = selection.length;
  const extraFilters = [filter.reviewer, filter.assignee, filter.automation].filter(Boolean).length;
  const folderName = filter.folder ? suites.get(filter.folder) ?? (filter.folder === "none" ? "Unfiled" : "Unavailable folder") : "All cases";
  // Reopen a saved view or a pending review even when the library is already mounted.
  useEffect(() => {
    const key = savedView ? "view:" + savedView.id : previewId ? "preview:" + previewId : undefined;
    if (key && applied.current !== key) {
      setFilter(savedView?.filter ?? emptyFilter);
      setMore(Boolean(savedView));
      setIndex(0);
      setSelected(new Set());
      setInspectId(previewId ?? "");
    }
    applied.current = key;
  }, [savedView, previewId]);
  function leaveShortcut() {
    if (viewId || previewId) void navigate({ to: "/dashboard/test-cases", search: {}, replace: true });
  }
  function update(patch: Partial<Filter>) {
    if (viewId) leaveShortcut();
    setFilter(old => ({ ...old, ...patch }));
    setIndex(0);
  }
  function choose(list: LibraryCase[], checked: boolean) {
    const next = new Set(selected);
    for (const row of list) {
      if (checked) next.add(row.id); else next.delete(row.id);
    }
    setSelected(next);
  }
  const open: Open = next => { setError(""); setAction(next); };
  function close() { setAction(undefined); setError(""); }
  const submit: Submit = async (body, path = "change") => {
    if (busy) return false;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const remove = path.startsWith("views/");
      await fetchJson("/api/case-library/" + path, remove ? { method: "DELETE" } : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: workspace.id, ...(path === "change" ? { action: body } : body) }),
      });
      await Promise.all(["case-library", "test-cases", "suites"].map(key => client.invalidateQueries({ queryKey: [key] })));
      setAction(undefined);
      setNotice(remove ? "View removed." : path === "views" ? "View saved." :
        path === "folders" ? "Folder saved." : "Changes saved.");
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Changes could not be saved.");
      return false;
    } finally { setBusy(false); }
  };
  function sortHeader(key: Sort) {
    const active = filter.sort === key;
    return <th key={key} className={header} scope="col" aria-sort={active ? filter.desc ? "descending" : "ascending" : "none"}>
      <button className="whitespace-nowrap hover:text-white" onClick={() => update({ sort: key, desc: active && !filter.desc })}>
        {key === "title" ? "Test case" : columnNames[key]} {active ? filter.desc ? "↓" : "↑" : ""}
      </button>
    </th>;
  }
  return <section aria-label="Case library" className="tl-library">
    {((viewId && !savedView) || (previewId && !data.cases.some(row => row.id === previewId))) &&
      <p role="status" className="mb-3 text-amber-300">This shortcut is no longer available. <button className="underline" onClick={leaveShortcut}>Dismiss</button></p>}
    <div className="tl-controls">
      <label className="tl-search"><Glyph name="search"/><input type="search" maxLength={200} aria-label="Search cases"
        placeholder="Search cases, IDs, tags or fields" value={filter.search} onChange={e => update({ search: e.target.value })} /></label>
      <select aria-label="Saved views" className={select + " sm:max-w-48"} value="" onChange={e => {
        const saved = data.views.find(v => v.id === e.target.value);
        if (saved) void navigate({ to: "/dashboard/test-cases", search: { view: saved.id } });
      }}>
        <option value="" disabled>Saved views ({data.views.length})</option>
        {data.views.map(v => <option key={v.id} value={v.id}>{v.name} · {v.shared ? "Shared" : "Private"}</option>)}
      </select>
      <button className={button} onClick={() => open({ kind: "view" })}>Save view</button>
      <button className={button} onClick={() => open({ kind: "columns" })}>Columns</button>
      {editable && <button disabled={chosen > 1000} className={button} onClick={() => open({ kind: "shared", rows: selection })}>Shared steps</button>}
      {editable && manager && <button className={button} onClick={() => open({ kind: "fields" })}>Custom fields</button>}
    </div>
    <div className="tl-collection">
      <LibraryTree folders={folders} selection={selected} data={data} filter={filter} update={update} open={open} submit={submit} organize={organize} editable={editable} />
      <div className={"grid min-w-0 items-start gap-3 " + (preview ? "xl:grid-cols-[minmax(0,1fr)_19rem]" : "")}>
        <div className="tl-results">
          <header className="space-y-3 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="min-w-0 truncate font-semibold text-white" title={folderName}>{folderName} <span className="text-sm font-medium text-slate-400">· {matches.length} of {data.cases.length}</span></h2>
              <button className="text-xs font-medium text-cyan-300 hover:underline" onClick={() => { update(emptyFilter); setMore(false); }}>Reset filters</button>
            </div>
            <div className="tl-filters flex flex-wrap items-center gap-2">
              <select aria-label="Filter by priority" className={select} value={filter.priority} onChange={e => update({ priority: e.target.value })}>
                <option value="">All priorities</option><Options items={priorities} />
              </select>
              <select aria-label="Filter by status" className={select} value={filter.status} onChange={e => update({ status: e.target.value })}>
                <option value="">All statuses</option><Options items={statuses} />
              </select>
              <select aria-label="Filter by health" className={select + " sm:max-w-44"} value={filter.health} onChange={e => update({ health: e.target.value })}>
                <option value="">All health checks</option><option value="any">Needs attention</option><option value="healthy">Healthy</option>
                {Object.entries(healthNames).map(([k, name]) => <option key={k} value={k}>{name}</option>)}
              </select>
              <button aria-expanded={more} className={button + " text-xs"} onClick={() => setMore(!more)}>
                {more ? "Fewer filters" : "More filters"}{extraFilters ? " (" + extraFilters + ")" : ""}
              </button>
              {more && <>
                <select aria-label="Filter by approval" className={select} value={filter.reviewer} onChange={e => update({ reviewer: e.target.value })}>
                  <option value="">All approvals</option>
                  {Object.entries(stageNames).map(([k, name]) => <option key={k} value={k}>{name}</option>)}
                </select>
                <select aria-label="Filter by assignee" className={select} value={filter.assignee} onChange={e => update({ assignee: e.target.value })}>
                  <option value="">All assignees</option><option value="none">Unassigned</option>
                  {data.members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
                <select aria-label="Filter by automation" className={select} value={filter.automation} onChange={e => update({ automation: e.target.value })}>
                  <option value="">All automation</option><Options items={automation} />
                </select>
              </>}
            </div>
          </header>
          {chosen > 0 && <div className="flex flex-wrap items-center gap-3 border-t border-white/10 bg-cyan-500/10 p-3 text-xs">
            <strong className="text-cyan-300" aria-live="polite">{chosen} selected{chosen > matchingSelected ? " · " + (chosen - matchingSelected) + " outside filters" : ""}</strong>
            {matchingSelected < matches.length && <button className="text-cyan-300 hover:underline" onClick={() => choose(matches, true)}>Select all {matches.length} matches</button>}
            <button onClick={() => setSelected(new Set())} className="text-slate-300 hover:underline">Clear selection</button>
            {editable && <>
              <button className={primary} disabled={chosen > 1000 || busy} onClick={() => open({ kind: "edit", rows: selection })}>Edit selected</button>
              <MoveProject ids={selectedIds} kind="testCaseIds" clear={() => setSelected(new Set())} />
              <BulkCleanup ids={selectedIds} />
              {chosen > 1000 && <p className="text-amber-300">Edit up to 1,000 cases per batch.</p>}
            </>}
          </div>}
          {!action && error && <p role="alert" className="p-3 text-rose-400">{error} <button className="underline" onClick={() => {
            setError(""); void client.invalidateQueries({ queryKey: ["case-library"] });
          }}>Refresh</button></p>}
          {(notice || busy) && <div role="status" className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-cyan-300">
            {busy ? "Saving…" : notice}{!busy && <button onClick={() => setNotice("")} aria-label="Dismiss message">×</button>}
          </div>}
          <div className="tl-table">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="sticky top-0 z-10 bg-slate-900">
                <tr>
                  <th scope="col" className="pl-3 pr-1">
                    <input aria-label="Select all cases on this page" className="size-4 accent-cyan-400" type="checkbox" disabled={!rows.length}
                      ref={el => { if (el) el.indeterminate = pageSelected > 0 && pageSelected < rows.length; }}
                      checked={rows.length > 0 && pageSelected === rows.length} onChange={e => choose(rows, e.target.checked)} />
                  </th>
                  {sortHeader("title")}
                  <th scope="col" className={header}><span className="sr-only">Preview</span></th>
                  {filter.columns.map(sortHeader)}
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {rows.map(row => <tr key={row.id} draggable={editable}
                  onDragStart={e => { e.dataTransfer.setData(dragCase, row.id); e.dataTransfer.effectAllowed = "move"; }}
                  className={row === preview ? "bg-cyan-400/15" : selected.has(row.id) ? "bg-cyan-500/5" : "hover:bg-white/5"}>
                  <td className="pl-3 pr-1"><input type="checkbox" className="size-4 accent-cyan-400" aria-label={"Select " + row.title} checked={selected.has(row.id)}
                    onChange={e => choose([row], e.target.checked)} /></td>
                  <td className="w-full min-w-40 px-2 py-3 sm:min-w-48">
                    <Link to="/dashboard/test-cases/$id" params={{ id: row.id }} onClick={() => client.setQueryData(historyKey, filter)} draggable={false} className="text-sm font-medium text-white hover:text-cyan-300 [overflow-wrap:anywhere]">{row.title}</Link> <ProjectBadge id={row.projectId} />
                    {(row.externalId || row.flow) && <p className="mt-1 text-[11px] text-slate-400 [overflow-wrap:anywhere]">
                      {[externalId(row), row.flow?.name].filter(Boolean).join(" · ")}
                    </p>}
                  </td>
                  <td className="pr-2"><button aria-label={"Preview " + row.title} aria-pressed={row === preview} title={"Preview " + row.title} className="tl-eye"
                    onClick={() => { setError(""); if (previewId) leaveShortcut(); setInspectId(row === preview ? "" : row.id); }}>
                      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3.5"/></svg>
                    </button></td>
                  {filter.columns.map(key => {
                    const value = values(row, key);
                    const style = key === "health" ? row.health.length ? "text-amber-300" : "text-emerald-300" : tone[value] ?? "";
                    return <td data-column={key} data-label={columnNames[key]} key={key} title={value} className={"max-w-40 truncate px-2 py-3 " + style}>
                      {key === "updated" ? new Date(value).toLocaleDateString() : key === "health" && row.health.length ? row.health.length + (row.health.length === 1 ? " issue" : " issues") : value}
                    </td>;
                  })}
                </tr>)}
              </tbody>
            </table>
            {!rows.length && <p className="p-8 text-center text-slate-400">{!data.cases.length ? "No test cases yet. Create one above to get started." : "No test cases match your filters."}</p>}
          </div>
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 p-3 text-xs text-slate-400">
            <select className={select} aria-label="Cases per page" value={limit} onChange={e => { setLimit(Number(e.target.value)); setIndex(0); }}>
              {[25, 50, 100].map(n => <option value={n} key={n}>{n} per page</option>)}
            </select>
            <span className="tabular-nums">{matches.length ? start + 1 : 0}–{start + rows.length} of {matches.length}</span>
            <div className="flex gap-2">
              <button className={button} disabled={!page} onClick={() => setIndex(page - 1)}>Previous</button>
              <button className={button} disabled={page + 1 >= pages} onClick={() => setIndex(page + 1)}>Next</button>
            </div>
          </footer>
        </div>
        {preview && <Inspector key={preview.id} row={preview} data={data} close={() => { setInspectId(""); if (previewId) leaveShortcut(); }} editable={editable} manager={manager}
          submit={submit} open={open} busy={busy} error={error} />}
      </div>
    </div>
    {action && <LibraryActions action={action} close={close} submit={submit} data={data} filter={filter} folders={folders} update={update} busy={busy} error={error} editable={editable} />}
  </section>;
}
