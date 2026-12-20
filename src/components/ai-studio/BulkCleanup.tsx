import { useEffect, useRef, useState } from "react";
import type { CleanupResult } from "@/lib/ai-studio";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { button, Disclosure, message, preview, primary, ReviewDraft, useDestination, Warnings, type Review } from "./shared";

type Row = { result: CleanupResult; review: Review } | { error: string };

export function BulkCleanup({ ids }: { ids: string[] }) {
  const workspace = useAuth().user?.activeWorkspace;
  const [selection, setSelection] = useState<{ workspaceId: string; ids: string[] }>();
  if (!workspace || !can(workspace, "cases:write")) return null;
  return <>
    <button type="button" className={button} disabled={!ids.length}
      onClick={() => setSelection({ workspaceId: workspace.id, ids: [...new Set(ids)] })}>AI cleanup</button>
    {selection?.workspaceId === workspace.id && <CleanupDialog {...selection} close={() => setSelection(undefined)} />}
  </>;
}

function CleanupDialog({ ids, workspaceId, close }: { ids: string[]; workspaceId: string; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const stop = useRef(true);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [index, setIndex] = useState(0);
  const destination = useDestination(workspaceId);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { stop.current = true; dialog?.close(); };
  }, []);
  const saved = rows.filter(row => "review" in row && row.review.saved).length;
  const failed = rows.filter(row => "error" in row).length;
  const skipped = rows.filter(row => "review" in row && row.review.rejected).length;
  const saving = rows.some(row => "review" in row && row.review.saving);
  function requestClose() {
    if (saving) return;
    if (running || rows.length > saved + failed + skipped) setConfirmClose(true);
    else close();
  }
  async function run(retry?: number) {
    if (!destination.target || running) return;
    setRunning(true);
    stop.current = false;
    try {
      for (let i = retry ?? rows.length; i < ids.length && !stop.current; i++) {
        try {
          const result = await preview<CleanupResult>({ ...destination.target, task: "cleanup", id: ids[i] });
          setRows(previous => {
            const next = [...previous];
            next[i] = { result, review: { draft: result.proposed } };
            return next;
          });
        } catch (error) {
          setRows(previous => {
            const next = [...previous];
            next[i] = { error: message(error) };
            return next;
          });
          setIndex(i);
          break;
        }
        if (retry !== undefined) break;
      }
    } finally { setRunning(false); setStopping(false); }
  }
  const current = rows[index];
  const remaining = ids.length - rows.length;
  return <dialog ref={ref} aria-labelledby="cleanup-heading" onCancel={event => { event.preventDefault(); requestClose(); }}
    className="m-auto max-h-[92dvh] w-[min(58rem,95vw)] overflow-y-auto rounded-2xl border border-white/15 bg-slate-950 text-sm text-slate-200 shadow-2xl backdrop:bg-black/75">
    <header className="sticky top-0 z-10 space-y-2 border-b border-white/10 bg-slate-950 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="cleanup-heading" className="text-lg font-semibold text-white">AI cleanup · {ids.length} selected</h3>
        <button type="button" className={button} disabled={saving} onClick={requestClose}>Close</button>
      </div>
      {confirmClose && <div className="flex flex-wrap items-center gap-3" role="alert">
        Discard unsaved previews? An active request may still finish.
        <button type="button" className={button} disabled={saving} onClick={close}>Discard & close</button>
        <button type="button" className={primary} onClick={() => setConfirmClose(false)}>Keep reviewing</button>
      </div>}
      {rows.length > 0 && <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} disabled={!index} onClick={() => setIndex(index - 1)}>Previous</button>
        <span>{index + 1} of {rows.length} reviewed or ready</span>
        <button type="button" className={button} disabled={index + 1 === rows.length} onClick={() => setIndex(index + 1)}>Next</button>
        <span className="text-slate-400" role="status">{saved} saved · {skipped} skipped · {failed} failed</span>
      </div>}
    </header>
    <div className="space-y-4 p-4">
      <p>Generate one preview per case, then compare and approve drafts individually. Nothing is replaced. You can stop after the current case.</p>
      <Disclosure destination={destination} data="case titles, instructions and expected results" />
      {running ? <div className="flex flex-wrap items-center gap-3">
        <span role="status">Generating {rows.length + 1} of {ids.length}…</span>
        <button type="button" className={button} disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }}>
          {stopping ? "Stopping…" : "Stop after this case"}</button>
      </div> : remaining > 0 && <button type="button" className={primary} disabled={!destination.target}
        onClick={() => void run()}>{rows.length ? "Continue with " : "Generate previews for "}{remaining} {remaining === 1 ? "case" : "cases"}</button>}
      {current && ("error" in current ? <div role="alert" className="space-y-2">
        <p className="text-rose-300">Case {index + 1} · {current.error}</p>
        <button type="button" className={button} disabled={running || !destination.target} onClick={() => void run(index)}>Retry this case</button>
      </div> : <>
        <Warnings items={current.result.warnings} />
        <ReviewDraft key={index} workspaceId={workspaceId} original={current.result.original} review={current.review}
          update={review => setRows(items => items.map((row, i) => i === index ? { ...current, review } : row))} />
      </>)}
    </div>
  </dialog>;
}
