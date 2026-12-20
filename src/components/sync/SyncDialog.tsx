import { useEffect, useRef, useState } from "react";
import type { SyncAction, SyncFile, SyncInput, SyncPreview, SyncResult } from "@/lib/sync";
import { fetchJson } from "@/lib/fetch-json";
import { hint, primary, secondary } from "../qase/shared";
import SyncChanges, { Notices } from "./SyncChanges";
import SyncSource, { formats } from "./SyncSource";

function post(body: object): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function download(blob: Blob, fileName: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function Downloads({ files, onSaved }: { files: SyncFile[]; onSaved: () => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<Set<string>>(new Set());

  async function zip() {
    setError("");
    setSaving(true);
    try {
      const response = await fetch("/api/sync/download", post({ files }));
      if (!response.ok || !response.headers.get("content-type")?.includes("application/zip")) {
        throw new Error("Could not create the ZIP. Download individual files below.");
      }
      download(await response.blob(), "testimprint-sync.zip");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm leading-6 text-slate-300">Save these files before closing. They include the IDs needed for the next sync. Review the changes before replacing any original files.</p>
      <button type="button" disabled={saving} className={primary} onClick={zip}>{saving ? "Preparing ZIP…" : "Download ZIP"}</button>
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      <ul className="max-h-52 divide-y divide-white/10 overflow-auto rounded-lg border border-white/10">
        {files.map(file => (
          <li key={file.path} className="flex items-center justify-between gap-2 px-3 py-1">
            <span className="min-w-0 font-mono text-xs text-slate-300">{file.path}</span>
            <button type="button" aria-label={"Download " + file.path} className="p-2 text-sm! text-cyan-200 hover:underline" onClick={() => {
              download(new Blob([file.content], { type: "application/octet-stream" }), file.path.split("/").pop() || file.path);
              const next = new Set(saved).add(file.path);
              setSaved(next);
              if (next.size === files.length) onSaved();
            }}>{saved.has(file.path) ? "Download again" : "Download"}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Comparison = { input: SyncInput; preview: SyncPreview };

export default function SyncDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [comparison, setComparison] = useState<Comparison>();
  const [result, setResult] = useState<SyncResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [applied, setApplied] = useState(false);

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    title.current?.focus();
    ref.current?.scrollTo(0, 0);
  }, [comparison, result, error]);

  function close() {
    if (busy) return;
    if (result?.files.length && !saved && !discard) { setDiscard(true); return; }
    if (applied) window.location.reload();
    else onClose();
  }

  async function preview(read: () => Promise<SyncInput>) {
    setBusy(true);
    setError("");
    try {
      const input = await read();
      const data = await fetchJson<SyncPreview>("/api/sync/preview", post(input));
      setComparison({ input, preview: data });
      setResult(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not compare changes.");
    } finally {
      setBusy(false);
    }
  }

  async function apply(actions: SyncAction[]) {
    if (!comparison || busy) return;
    setBusy(true);
    setApplied(true);
    try {
      const { input, preview } = comparison;
      setResult(await fetchJson<SyncResult>("/api/sync/apply", post({ ...input, revision: preview.revision, actions })));
    } catch (err) {
      // Applying a stale plan or blindly retrying a partial write can duplicate items.
      setComparison(undefined);
      setError((err instanceof Error ? err.message : "Could not confirm the sync.") + " Preview again to check the latest state before retrying.");
    } finally {
      setBusy(false);
    }
  }

  const source = comparison && formats[comparison.input.source] + " · " + (comparison.input.code || comparison.input.project);
  const choosing = comparison && !result;
  return (
    <dialog ref={ref} aria-labelledby="sync-title" onCancel={event => { event.preventDefault(); close(); }}
      className={"m-auto max-h-[94dvh] w-[calc(100%_-_20px)] overflow-auto overscroll-contain rounded-2xl border border-white/15 bg-[#141a23] p-0 text-slate-200 shadow-2xl backdrop:bg-black/75 " +
        (choosing ? "max-w-3xl" : "max-w-xl")}>
      <div className={"flex flex-col gap-4 p-4 [overflow-wrap:anywhere] sm:gap-5 sm:p-6 " + (choosing ? "max-h-[min(92dvh,52rem)]" : "")}>
        <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
          <h2 ref={title} tabIndex={-1} id="sync-title" className="font-display text-xl font-semibold tracking-tight text-white outline-none sm:text-2xl">Sync cases and suites</h2>
          <button type="button" aria-label="Close sync" className="grid size-9 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white" disabled={busy} onClick={close}>
            <svg aria-hidden="true" className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round"><path d="m6 6 12 12M6 18 18 6" /></svg>
          </button>
        </div>
        {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
        <div hidden={!!comparison}>
          <SyncSource busy={busy} onPreview={preview} onEdit={() => setError("")} />
        </div>
        {comparison && source && !result && <SyncChanges preview={comparison.preview} source={source} qase={comparison.input.source === "qase"}
          busy={busy} onBack={() => setComparison(undefined)} onApply={apply} />}
        {result && (
          <>
            <div role="status">
              <h3 className="font-display text-lg font-semibold text-white">{result.errors.length ? "Sync needs attention" : "Sync complete"}</h3>
              <p className={hint}>{source}</p>
              <p className={"mt-2 text-sm font-medium " + (result.errors.length ? "text-amber-200" : "text-emerald-200")}>{result.pulled} pulled · {result.pushed} pushed</p>
            </div>
            <Notices errors messages={result.errors} />
            <Notices messages={result.warnings} />
            {result.files.length > 0 && <Downloads files={result.files} onSaved={() => { setSaved(true); setDiscard(false); }} />}
            {discard && <p role="alert" className="text-sm text-amber-200">Closing will discard the updated files. Download them first to keep the IDs for your next sync.</p>}
            <div className="flex flex-wrap justify-end gap-2 border-t border-white/10 pt-3">
              {result.errors.length > 0 && comparison?.input.source === "qase" && (
                <button type="button" disabled={busy} className={primary} onClick={() => preview(async () => comparison.input)}>
                  {busy ? "Refreshing…" : "Refresh preview"}
                </button>
              )}
              <button type="button" disabled={busy} className={secondary} onClick={close}>{discard ? "Close without saving" : "Done"}</button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
