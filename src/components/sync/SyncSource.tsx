import { useState } from "react";
import type { LocalFormat, SyncFile, SyncInput } from "@/lib/sync";
import { canManage, field, hint, primary, settingsUrl, useQase } from "../qase/shared";

export const formats = { qase: "Qase", playwright: "Playwright", cypress: "Cypress", junit: "JUnit XML", xunit: "xUnit.net XML" };
const xmlFormat = (format: LocalFormat) => format === "junit" || format === "xunit";

async function readFiles(files: File[], format: LocalFormat): Promise<SyncFile[]> {
  if (!files.length || files.length > 50) throw new Error("Choose between 1 and 50 files.");
  if (files.reduce((sum, data) => sum + data.size, 0) > 4 * 1024 * 1024) throw new Error("Choose files totaling 4 MiB or less.");
  if (new Set(files.map(item => item.name.toLowerCase())).size !== files.length) throw new Error("Each file needs a unique name.");
  const extension = xmlFormat(format) ? /\.xml$/i : /\.(?:[jt]sx?|[cm]js)$/i;
  return Promise.all(files.map(async item => {
    if (item.name.length > 240 || !extension.test(item.name)) throw new Error("Choose " + formats[format] + " files with names up to 240 characters.");
    try {
      return { path: item.name, content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await item.arrayBuffer()) };
    } catch {
      throw new Error("Could not read " + item.name + ". Choose a UTF-8 text file.");
    }
  }));
}

type SourceProps = {
  busy: boolean;
  onPreview: (read: () => Promise<SyncInput>) => void;
  onEdit: () => void;
};

export default function SyncSource({ busy, onPreview, onEdit }: SourceProps) {
  const { workspace, query, connection } = useQase();
  const [local, setLocal] = useState(false);
  const [format, setFormat] = useState<LocalFormat>("playwright");
  const [project, setProject] = useState("");
  const [upload, setUpload] = useState(true);
  const [files, setFiles] = useState<File[]>([]);
  const ready = local ? project.trim() && (!upload || files.length) : connection?.enabled && !query.isFetching && !query.isError;
  const choices = [
    { value: false, title: "Qase", description: "Workspace integration" },
    { value: true, title: "Local files", description: "Specs or XML reports" },
  ];
  return (
    <form onChange={onEdit} onSubmit={event => {
      event.preventDefault();
      if (!ready || busy) return;
      onPreview(async () => local
        ? { source: format, project: project.trim(), files: upload ? await readFiles(files, format) : [] }
        : { source: "qase", code: connection?.code });
    }}>
      <fieldset disabled={busy} className="min-w-0 space-y-5">
        <legend className="mb-3 text-sm leading-6 text-slate-300">Compare this workspace with a project. Choose what to pull into TestImprint or push out before anything changes.</legend>
        <div className="grid grid-cols-2 gap-2 sm:gap-3">
          {choices.map(({ value, title, description }) => (
            <label key={title} className={"flex cursor-pointer items-start gap-2 rounded-xl border p-3 sm:gap-3 sm:p-4 " +
              (local === value ? "border-cyan-300/60 bg-cyan-300/5" : "border-white/15 hover:bg-white/5")}>
              <input type="radio" name="source" aria-label={title} checked={local === value} onChange={() => { setLocal(value); setFiles([]); }} className="mt-1 shrink-0 accent-cyan-300" />
              <span className="grid gap-0.5"><strong className="text-sm font-semibold text-white">{title}</strong><span className={hint}>{description}</span></span>
            </label>
          ))}
        </div>
        {local ? (
          <>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-sm text-slate-200">File format
                <select aria-label="File format" className={field} value={format} onChange={event => { setFormat(event.target.value as LocalFormat); setFiles([]); }}>
                  {Object.entries(formats).filter(([key]) => key !== "qase").map(([key, label]) => <option value={key} key={key}>{label}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-sm text-slate-200">Project name
                <input className={field} maxLength={80} placeholder="e.g. Storefront" required value={project} onChange={event => setProject(event.target.value)} />
              </label>
            </div>
            <div className="space-y-3">
              <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-200">
                <label className="flex items-center gap-2"><input type="radio" className="accent-cyan-300" name="mode" checked={upload} onChange={() => setUpload(true)} />Compare files</label>
                <label className="flex items-center gap-2"><input type="radio" className="accent-cyan-300" name="mode" checked={!upload} onChange={() => setUpload(false)} />Start a new export</label>
              </div>
              <div hidden={!upload} className="space-y-2">
                <input key={format} type="file" multiple aria-label="Project files" accept={xmlFormat(format) ? ".xml" : ".js,.ts,.tsx,.jsx,.mjs,.cjs"}
                  className="w-full cursor-pointer rounded-lg border border-dashed border-white/20 bg-black/15 p-3 text-sm! text-slate-300 file:mr-3 file:cursor-pointer file:rounded-md file:bg-white/10 file:px-3 file:py-2 file:text-white"
                  onChange={event => setFiles(Array.from(event.target.files ?? []))} />
                <p className={hint}>Up to 50 files, 4 MiB total. TestImprint processes the contents in memory on this server. Source files are never stored or executed.</p>
              </div>
              <div className="space-y-1 rounded-lg border border-white/10 bg-white/[0.025] p-3 text-xs leading-5 text-slate-300">
                <p>Download the updated files after sync. Reuse the project name, format and embedded IDs to match items next time.</p>
                <p className="text-slate-400">{xmlFormat(format)
                  ? "XML exports contain skipped definitions only. Keep them separate from your test reports."
                  : "Existing test logic stays intact. New tests are skipped placeholders until you implement them."}</p>
              </div>
            </div>
          </>
        ) : (
          <div className="rounded-xl border border-white/10 bg-white/[0.025] p-4 text-sm leading-6">
            {query.isPending ? <p role="status">Checking project…</p> : query.error ? <p role="alert" className="text-rose-300">{query.error.message}</p>
              : connection?.enabled ? (
                <>
                  <p className="flex flex-wrap items-center gap-2"><strong className="text-base text-white">{connection.title}</strong><span className="rounded bg-white/10 px-2 font-mono text-xs leading-6 text-slate-200">{connection.code}</span></p>
                  <p className="mt-1 text-slate-400">Preview cases and suites together. You can write up to 50 changes to Qase per sync.</p>
                </>
              ) : (
                <p>{connection ? "Qase is disabled." : "No Qase project connected."} {workspace && canManage(workspace)
                  ? <a className="text-cyan-300 underline underline-offset-4" href={settingsUrl}>Manage Qase in Settings</a>
                  : "Ask your workspace owner to connect Qase."}</p>
              )}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
          <span className={hint}>Up to 1,000 items per preview</span>
          <button className={primary} type="submit" disabled={!ready}>{busy ? "Comparing…" : "Preview changes"}</button>
        </div>
      </fieldset>
    </form>
  );
}
