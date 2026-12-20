import { useState } from "react";
import { caseFormats, type CaseFormat, type CasePreview } from "@/lib/case-formats";
import { fetchJson } from "@/lib/fetch-json";
import type { SyncFile } from "@/lib/sync";
import type { ImportSummary } from "./TestCaseIODialogs";

type Props = {
  format: CaseFormat;
  canManageSuites: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onComplete: (summary: ImportSummary) => void;
};

function post<T>(sourceType: CaseFormat, files: SyncFile[], options: Record<string, unknown>) {
  return fetchJson<T>("/api/test-cases/io/import", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sourceType, files, ...options }),
  });
}

export function CaseFilesImport({ format, canManageSuites, busy, setBusy, onComplete }: Props) {
  const [files, setFiles] = useState<SyncFile[]>([]);
  const [preview, setPreview] = useState<CasePreview>();
  const [selected, setSelected] = useState(new Set<string>());
  const [replace, setReplace] = useState(false);
  const [includeSuites, setIncludeSuites] = useState(canManageSuites);
  const [error, setError] = useState("");
  const rows = preview?.cases ?? [];
  const available = rows.filter(row => !row.protected && (!row.existing || replace));
  const replacements = rows.filter(row => row.existing && selected.has(row.id)).length;
  const xml = format === "junit" || format === "xunit";

  async function read(input: File[]) {
    if (!input.length || busy) return;
    setPreview(undefined);
    setFiles([]);
    setReplace(false);
    setError("");
    setBusy(true);
    try {
      if (input.length > 50 || input.reduce((sum, file) => sum + file.size, 0) > 4 * 1024 * 1024) {
        throw new Error("Choose up to 50 files totaling 4 MiB or less.");
      }
      const sources = await Promise.all(input.map(async file => {
        const bytes = await file.arrayBuffer();
        try {
          return { path: file.name, content: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
        } catch {
          throw new Error("Save " + file.name + " as UTF-8 and try again.");
        }
      }));
      const result = await post<CasePreview>(format, sources, { preview: true });
      setFiles(sources);
      setSelected(new Set(result.cases.filter(row => !row.existing).map(row => row.id)));
      setPreview(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the files.");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!preview || !selected.size || busy) return;
    setBusy(true);
    setError("");
    try {
      onComplete(await post<ImportSummary>(format, files, {
        caseIds: [...selected], revision: preview.revision,
        includeSuites: canManageSuites && includeSuites, replaceMatching: replace,
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="min-w-0 space-y-4" disabled={busy}>
      <div className="rounded-xl border border-dashed border-cyan-300/30 bg-cyan-400/[0.04] p-4">
        <label htmlFor="case-files" className="mb-2 block text-sm font-semibold text-white">Test files</label>
        <input id="case-files" type="file" multiple accept={caseFormats[format].accept}
          className="block w-full text-xs text-slate-300 file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-cyan-300 file:px-3 file:py-2 file:font-semibold file:text-slate-950 hover:file:bg-cyan-200"
          onClick={event => { event.currentTarget.value = ""; }}
          onChange={event => {
            void read(Array.from(event.currentTarget.files ?? []));
          }} />
        <p className="mt-2 text-xs leading-5 text-slate-400">
          {xml ? "Imports case definitions only. Results and logs stay in the file." :
            "Preview static test definitions without running your code. Generated tests may be omitted."}
          {" "}Up to 50 UTF-8 files, 4 MiB total.
        </p>
      </div>
      {busy && !preview && <p role="status" className="text-sm text-cyan-200">Reading test definitions…</p>}
      {preview && <>
        {preview.warnings.length > 0 && <div className="max-h-24 space-y-1 overflow-y-auto text-xs leading-5 text-amber-200">
          {preview.warnings.map((warning, i) => <p key={i}>{warning}</p>)}
        </div>}
        <div className="overflow-hidden rounded-xl border border-white/10">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white/5 px-3 py-2 text-xs">
            <span aria-live="polite" className="font-semibold text-slate-200">{selected.size} of {rows.length} selected</span>
            <div className="flex gap-3 text-cyan-300">
              <button type="button" disabled={!available.length} onClick={() => setSelected(new Set(available.map(row => row.id)))}>Select all</button>
              <button type="button" onClick={() => setSelected(new Set())}>Clear</button>
            </div>
          </div>
          <div className="max-h-60 divide-y divide-white/10 overflow-y-auto overscroll-contain">
            {rows.map(row => (
              <label key={row.id} className="flex cursor-pointer items-start gap-3 p-3 text-sm hover:bg-white/[0.03] has-[:disabled]:cursor-default">
                <input type="checkbox" checked={selected.has(row.id)} disabled={row.protected || (row.existing && !replace)}
                  className="mt-1 h-4 w-4 shrink-0 accent-cyan-400"
                  onChange={event => {
                    const next = new Set(selected);
                    if (event.target.checked) next.add(row.id);
                    else next.delete(row.id);
                    setSelected(next);
                  }} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="font-medium text-slate-100">{row.title}</span>
                  {row.existing && <span className="ml-2 text-xs text-amber-200">
                    {row.protected ? "Linked to another source" : row.existingTitle && row.existingTitle !== row.title ? "Matches “" + row.existingTitle + "”" : "Already imported"}
                  </span>}
                  <span className="mt-0.5 block text-xs text-slate-400">
                    {row.file}{row.suite && " · " + row.suite} · {row.steps} {row.steps === 1 ? "step" : "steps"}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </div>
        {rows.some(row => row.suite) && (canManageSuites ? (
          <label className="flex items-center gap-2 text-sm text-slate-300">
            <input type="checkbox" className="accent-cyan-400" checked={includeSuites} onChange={event => setIncludeSuites(event.target.checked)} />
            Keep suite structure and create missing suites
          </label>
        ) : <p className="text-xs text-slate-400">Your role allows case imports without changing suites.</p>)}
        {rows.some(row => row.existing && !row.protected) && (
          <label className="flex items-center gap-2 text-sm text-slate-300">
            <input type="checkbox" className="accent-cyan-400" checked={replace} onChange={event => {
              setReplace(event.target.checked);
              if (!event.target.checked) setSelected(new Set(rows.filter(row => !row.existing && selected.has(row.id)).map(row => row.id)));
            }} />
            Allow replacing matching cases I select
          </label>
        )}
        {replacements > 0 && <p className="text-xs text-amber-200">This will replace {replacements} existing {replacements === 1 ? "case" : "cases"}, including steps.</p>}
      </>}
      {error && <p role="alert" className="break-words rounded-lg bg-rose-400/10 p-3 text-sm text-rose-200">{error}</p>}
      {preview && <button type="button" disabled={!selected.size || busy} onClick={() => void save()}
        className="w-full rounded-lg bg-cyan-300 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-cyan-200 disabled:cursor-not-allowed disabled:opacity-50">
        {busy ? "Importing…" : "Import selected cases"}
      </button>}
    </fieldset>
  );
}
