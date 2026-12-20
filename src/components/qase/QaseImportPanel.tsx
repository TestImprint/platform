import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ImportSummary } from "../TestCaseIODialogs";
import { canManage, field, hint, primary, secondary, settingsUrl, useQase, type Connection } from "./shared";
import { importSelection, readPage, selectResults, updateSelection, type Page, type Progress, type Selection } from "./bulk";

type Props = {
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onClose: () => void;
  onImported: () => void;
  onComplete: (summary: ImportSummary) => void;
};
const action = "min-h-8 text-xs! font-semibold text-cyan-200 hover:underline disabled:cursor-not-allowed disabled:text-slate-500 disabled:no-underline";
const check = "size-4 shrink-0 accent-cyan-300";
const initialPage: Page = { search: "", offset: 0, limit: 20 };

export function QaseImportPanel(props: Props) {
  const { workspace, connection, query } = useQase();
  if (!workspace || query.isPending) return <p role="status" className={hint}>Checking Qase connection…</p>;
  if (query.isError) return <div role="alert" className="text-sm text-rose-300">{query.error.message}
    <button type="button" className={secondary + " ml-2"} onClick={() => void query.refetch()}>Retry</button>
  </div>;
  if (!connection?.enabled) return <div className="grid gap-2 rounded-lg border border-white/10 p-4 text-sm leading-6 text-slate-300">
    <p>{connection ? "Qase is disabled for this workspace." : "This workspace has no Qase project connected."}</p>
    {canManage(workspace) ? <a href={settingsUrl} className="text-cyan-300 hover:underline">Manage Qase in Integrations →</a>
      : <p>Ask someone with Manage integrations to {connection ? "enable" : "connect"} Qase in Settings.</p>}
  </div>;

  return <Picker key={[workspace.id, connection.code, connection.updatedAt].join("/")}
    {...props} workspaceId={workspace.id} project={connection} busy={props.busy || query.isFetching} />;
}

function Picker({ project, workspaceId, busy, setBusy, onClose, onComplete, onImported }: Props & { project: Connection; workspaceId: string }) {
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(initialPage);
  const [review, setReview] = useState(false);
  const [reviewPage, setReviewPage] = useState(0);
  const [selected, setSelected] = useState<Selection>(() => new Map());
  const [replaceMatching, setReplace] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [confirm, setConfirm] = useState(false);
  const anchor = useRef<number | null>(null);
  const task = useRef<AbortController | null>(null);
  const { search, limit, offset } = page;
  const { code } = project;
  const source = { code, workspaceId, connectionUpdatedAt: project.updatedAt };
  const cases = useQuery({
    queryKey: ["qase", workspaceId, "cases", code, project.updatedAt, search, offset, limit],
    queryFn: ({ signal }) => readPage(source, page, signal),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  useEffect(() => () => { task.current?.abort(); }, []);
  const data = cases.data;
  const reviewing = review && selected.size > 0;
  const position = reviewing ? Math.min(reviewPage, Math.floor((selected.size - 1) / limit)) * limit : offset;
  const rows = reviewing ? [...selected.values()].slice(position, position + limit) : data?.cases ?? [];
  const total = reviewing ? selected.size : data?.total ?? 0;
  const eligible = rows.filter(row => replaceMatching || !row.existing);
  const pageCount = eligible.filter(row => selected.has(row.id)).length;
  const allOnPage = !!eligible.length && eligible.length === pageCount;
  const locked = !!progress || busy || (!reviewing && cases.isFetching);
  const pendingSearch = !reviewing && term.trim() !== search;
  const skipCount = rows.length - eligible.length;
  const matched = [...selected.values()].filter(row => row.existing).length;

  function reset() {
    setMessage(undefined);
    setConfirm(false);
    anchor.current = null;
  }
  function showResults(next: Page) {
    reset();
    setReview(false);
    setPage(next);
  }
  function paginate(next: number) {
    reset();
    if (reviewing) setReviewPage(next / limit);
    else setPage({ ...page, offset: next });
  }
  function changeSelection(next: Selection) {
    setSelected(next);
    setConfirm(false);
    setMessage(undefined);
    if (reviewing) anchor.current = null;
    if (!next.size) setReview(false);
  }
  function toggle(index: number, add: boolean, shift: boolean) {
    const start = shift && anchor.current !== null ? anchor.current : index;
    const range = rows.slice(Math.min(start, index), Math.max(start, index) + 1);
    anchor.current = index;
    changeSelection(updateSelection(selected, range, page, add, replaceMatching));
  }
  async function run(kind: Progress["kind"]) {
    if (locked || task.current || (kind === "select" && !data)) return;
    reset();
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    setProgress({ kind, done: 0, total: kind === "select" ? total : selected.size });
    try {
      if (kind === "select") {
        const { next, skipped } = await selectResults(source, search, total, selected, replaceMatching, controller.signal, setProgress);
        changeSelection(next);
        setMessage({ text: skipped === total
          ? "All matching cases have already been imported."
          : (total - skipped) + " selected from these results." + (skipped ? " " + skipped + " already imported." : "") });
      } else {
        const { remaining, summary, problem } = await importSelection(source, selected, replaceMatching, controller.signal, setProgress);
        if (!remaining.size) {
          onComplete(summary);
        } else {
          changeSelection(remaining);
          onImported();
          setReviewPage(0);
          setMessage({ error: !!problem, text: (problem || "Import stopped.") + " " +
            summary.created + " created, " + summary.replaced + " replaced, " + summary.skipped + " skipped. " +
            remaining.size + " still selected. Review before retrying." });
          void cases.refetch();
        }
      }
    } catch (err) {
      setMessage(controller.signal.aborted
        ? { text: "Selection canceled. Previous choices kept." }
        : { error: true, text: err instanceof Error ? err.message : "Unable to load the Qase selection." });
    } finally {
      task.current = null;
      setBusy(false);
      setProgress(undefined);
    }
  }

  return <div data-qase-picker className="flex min-h-[25rem] min-w-0 flex-1 flex-col gap-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className="font-mono text-cyan-200">{code}</span>
      <strong className="min-w-0 flex-1 truncate text-white" title={project.title}>{project.title}</strong>
      <span role="status" className="font-semibold tabular-nums text-cyan-200">{selected.size} selected</span>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {!reviewing ? <form className="flex min-w-[min(100%,15rem)] flex-1 gap-2" onSubmit={event => {
        event.preventDefault();
        if (locked) return;
        showResults({ ...page, search: term.trim(), offset: 0 });
        if (!pendingSearch && !offset) void cases.refetch();
      }}>
        <input className={field} type="search" aria-label="Search Qase cases" placeholder="Search Qase cases"
          value={term} maxLength={200} disabled={busy} onChange={event => {
            const next = event.currentTarget.value;
            setTerm(next);
            if (!next && search) showResults({ ...page, search: "", offset: 0 });
          }} />
        <button type="submit" className={secondary + " shrink-0"} disabled={locked}>Search</button>
      </form> : <p className="flex-1 text-sm font-semibold text-white">Selected cases</p>}
      <button type="button" className={secondary + (reviewing ? " text-cyan-200!" : "")}
        disabled={busy || !selected.size} onClick={() => { reset(); setReviewPage(0); setReview(!reviewing); }}>
        {reviewing ? "Back to results" : "Review selection"}
      </button>
    </div>

    <div className="flex min-h-32 flex-1 flex-col overflow-hidden rounded-xl border border-white/10">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-0 border-b border-white/10 bg-slate-800/55 px-3 py-1.5">
        {reviewing ? <button type="button" className={action} disabled={locked}
          onClick={() => changeSelection(updateSelection(selected, rows, page, false, replaceMatching))}>
          Remove this page
        </button> : <label className="flex min-h-8 cursor-pointer items-center gap-2 text-sm font-semibold text-white">
          <input type="checkbox" className={check} aria-label="Select page"
            ref={input => { if (input) input.indeterminate = pageCount > 0 && !allOnPage; }}
            disabled={locked || !eligible.length || pendingSearch} checked={allOnPage}
            onChange={() => { anchor.current = null; changeSelection(updateSelection(selected, eligible, page, !allOnPage, replaceMatching)); }} />
          Select page
          <span className="text-xs font-normal tabular-nums text-slate-400">{pageCount}/{eligible.length}</span>
        </label>}
        {pendingSearch ? <span className={hint}>Press Search to update results</span> : !reviewing && total > 0 && <button type="button" disabled={locked}
          className={action} onClick={() => void run("select")}>Select all {total} {total === 1 ? "result" : "results"}</button>}
        {selected.size > 0 && <button type="button" disabled={locked} className={action + " ml-auto text-slate-300!"}
          onClick={() => { reset(); changeSelection(new Map()); }}>Clear selection</button>}
      </div>
      {!reviewing && cases.isError ? <div role="alert" className="my-auto p-4 text-center text-sm text-rose-300">{cases.error.message}
        <button type="button" className={secondary + " ml-2"} onClick={() => void cases.refetch()}>Retry</button>
      </div> : !reviewing && !data ? <p role="status" className={hint + " m-auto"}>Loading cases…</p> : rows.length ?
        <fieldset key={[search, position, limit, reviewing].join("/")} disabled={locked || pendingSearch}
          className="min-h-0 min-w-0 flex-1 divide-y divide-white/10 overflow-y-auto overscroll-contain">
          <legend className="sr-only">Select Qase test cases</legend>
          {rows.map((item, index) => {
            const reference = code + "-" + item.id;
            return <label key={item.id} className="flex cursor-pointer select-none items-start gap-3 px-3 py-2.5 hover:bg-white/5 has-checked:bg-cyan-400/[0.07] has-disabled:cursor-not-allowed sm:items-center">
              <input type="checkbox" aria-label={"Select " + reference} className={check + " mt-0.5 sm:mt-0"}
                checked={selected.has(item.id)} disabled={item.existing && !replaceMatching}
                onChange={event => toggle(index, event.target.checked, (event.nativeEvent as MouseEvent).shiftKey)} />
              <span className="flex min-w-0 flex-1 flex-col gap-x-4 sm:flex-row sm:items-center">
                <span className="min-w-0 flex-1 text-sm leading-5 text-white"><span className="mr-2 font-mono text-xs text-cyan-200">{reference}</span>{item.title}</span>
                <span className={hint + " shrink-0"}>{item.existing && <span className="mr-2 text-amber-200">Already imported</span>}
                  {item.priority} priority · {item.steps} {item.steps === 1 ? "step" : "steps"}
                </span>
              </span>
            </label>;
          })}
        </fieldset> : <p role="status" className={hint + " m-auto p-4"}>No cases found. Try a different search.</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-3 py-2">
        <label className="flex items-center gap-2 text-xs text-slate-400">
          <span className="hidden sm:inline">Rows per page</span>
          <select aria-label="Rows per page" className="rounded-md border border-white/15 bg-slate-900 px-1.5 py-1.5 text-xs text-white" value={limit}
            disabled={locked} onChange={event => {
              reset();
              setReviewPage(0);
              setPage({ ...page, limit: Number(event.target.value), offset: 0 });
            }}>{[20, 50, 100].map(size => <option key={size} value={size}>{size}</option>)}</select>
        </label>
        <span className="text-xs tabular-nums text-slate-300">{total ? (position + 1) + "–" + (position + rows.length) + " of " + total : "0 results"}</span>
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Previous page" disabled={locked || pendingSearch || !position}
            className={secondary + " min-h-8! px-2!"} onClick={() => paginate(Math.max(0, position - limit))}>‹<span className="ml-1 hidden sm:inline">Previous</span></button>
          <button type="button" aria-label="Next page" disabled={locked || pendingSearch || position + rows.length >= total}
            className={secondary + " min-h-8! px-2!"} onClick={() => paginate(position + limit)}><span className="mr-1 hidden sm:inline">Next</span>›</button>
        </div>
      </div>
    </div>
    {progress ? <div role="status" className="space-y-2">
      <div className="flex items-center justify-between gap-2 text-sm text-slate-200">
        <span>{progress.kind === "import" ? "Importing" : "Selecting"} {progress.done} of {progress.total}</span>
        <button type="button" className={action} disabled={progress.stopping} onClick={() => {
          task.current?.abort();
          setProgress({ ...progress, stopping: true });
        }}>{progress.kind === "select" ? "Cancel selection" : progress.stopping ? "Stopping…" : "Stop after batch"}</button>
      </div>
      <progress className="block h-1.5 w-full accent-cyan-300" max={progress.total} value={progress.done} />
    </div> : <>
      {message && <div role={message.error ? "alert" : "status"} className={message.error ? "text-xs text-rose-200" : "text-xs text-cyan-200"}>{message.text}</div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-200">
          <input type="checkbox" checked={replaceMatching} disabled={busy} className={check}
            onChange={event => {
              reset();
              setReplace(event.target.checked);
              if (!event.target.checked) changeSelection(new Map([...selected].filter(([, row]) => !row.existing)));
            }} />
          Replace matching test cases
        </label>
        <span className={hint + " ml-auto hidden sm:block"}>{reviewing ? "Uncheck a case to remove it" : "Shift-click to select a range"}</span>
      </div>
      {confirm ? <div className="text-sm text-amber-200" role="alert">
        Import {selected.size} selected cases and overwrite matching local steps? {matched} matches found at selection time.
      </div> : <p className={hint + " -mt-2"}>{replaceMatching ? "Matching local cases and steps will be overwritten." :
        skipCount ? skipCount + " already imported on this page. Matching cases are skipped." :
          "Already imported cases are skipped. Selections stay checked across pages and searches."}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" className={secondary} onClick={confirm ? () => setConfirm(false) : onClose}>{confirm ? "Back" : "Cancel"}</button>
        <button type="button" className={primary} disabled={locked || !selected.size}
          onClick={() => replaceMatching && !confirm ? setConfirm(true) : void run("import")}>
          {confirm ? "Confirm replacement" : "Import selected cases"}
        </button>
      </div>
    </>}
  </div>;
}
