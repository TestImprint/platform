import { useState } from "react";
import type { ApiImportPreview } from "@/lib/api-import";
import type { FlowStep } from "@/lib/runner/types";

type Entry = ApiImportPreview["entries"][number];

const field = "w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-white/15 dark:bg-black/20 dark:text-slate-100";
const button = "rounded-md border border-slate-300 px-2.5 py-2 text-xs font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-white/15 dark:hover:bg-white/5";
const methodColor: Record<string, string> = {
  GET: "text-emerald-700 dark:text-emerald-300",
  POST: "text-amber-800 dark:text-amber-300",
  PUT: "text-sky-700 dark:text-sky-300",
  PATCH: "text-violet-700 dark:text-violet-300",
  DELETE: "text-rose-700 dark:text-rose-300",
};

// Search only the displayed fields. Bodies, headers and query values never enter the picker.
function display(entry: Entry) {
  const { step, folder } = entry;
  const method = step.api?.method ?? "GET";
  const url = step.api?.url ?? "";
  const endpoint = url.split(/[?#]/, 1)[0].replace(/^((?:https?:)?\/\/)[^/]*@/i, "$1");
  const title = step.text_content && step.text_content !== url ? step.text_content : endpoint;
  return { entry, method, endpoint, title, search: [method, title, folder, endpoint].join(" ").toLowerCase() };
}

export function ApiRequestPicker({ preview, onAdd, onDiscard, creating }: {
  preview: ApiImportPreview;
  onAdd: (steps: FlowStep[]) => void;
  onDiscard: () => void;
  creating: boolean;
}) {
  const { entries, format, warnings } = preview;
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");
  const [selected, setSelected] = useState(() => new Set(entries.length === 1 ? [entries[0].step.id] : []));
  const folders = [...new Set(entries.map(entry => entry.folder).filter(Boolean))];
  const search = query.trim().toLowerCase();
  const filtered = Boolean(search || folder);
  const results = entries.map(display).filter(item =>
    (!folder || item.entry.folder === folder) && item.search.includes(search));
  const checked = results.filter(item => selected.has(item.entry.step.id)).length;
  const hidden = selected.size - checked;

  function change(ids: string[], value: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const id of ids) {
        if (value) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  return <section aria-label="Choose API requests" className="grid min-w-0 gap-3 text-sm text-slate-800 dark:text-slate-200">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{format} · {entries.length} {entries.length === 1 ? "request" : "requests"}</h3>
      <button className="py-1 text-xs underline underline-offset-4" type="button" onClick={onDiscard}>Discard file</button>
    </div>
    <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
      {creating ? "One test, in file order." : "Append in file order."}
      {" "}No requests sent. Scripts, auth and environments are skipped.
      {format !== "OpenAPI" && " Unrecognized status checks default to 200."}
      {" "}Review checks and move secrets to environment variables.
    </p>
    {warnings.length > 0 && <ul className="max-h-24 overflow-auto rounded-lg border border-amber-500/30 bg-amber-500/5 p-2 text-xs leading-5 text-amber-800 dark:text-amber-200">
      {warnings.map((warning, i) => <li key={i} className="break-words">{warning}</li>)}
    </ul>}
    {entries.length > 1 && <>
      <div className={"grid min-w-0 gap-2 " + (folders.length ? "sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : "")}>
        <input type="search" autoFocus aria-label="Search requests" placeholder="Search by name, URL or method" className={field}
          value={query} onChange={event => setQuery(event.target.value)} />
        {folders.length > 0 && <select aria-label="Request folder" className={field} value={folder} onChange={event => setFolder(event.target.value)}>
          <option value="">All folders</option>
          {folders.map(name => <option key={name} value={name}>{name}</option>)}
        </select>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <button type="button" disabled={checked === results.length} className={button}
          onClick={() => change(results.map(item => item.entry.step.id), true)}>
          {filtered ? "Select matches" : "Select all"}
        </button>
        <button type="button" disabled={!selected.size} className={button} onClick={() => setSelected(new Set())}>Clear selection</button>
        {filtered && <button type="button" className="py-2 text-xs text-cyan-800 dark:text-cyan-300"
          onClick={() => { setQuery(""); setFolder(""); }}>Clear filters</button>}
        <span role="status" className="text-xs text-slate-600 dark:text-slate-400 sm:ml-auto">
          {filtered && results.length + " shown · "}{selected.size} of {entries.length} selected
          {hidden > 0 && " · " + hidden + " outside filters"}
        </span>
      </div>
    </>}
    <ul key={JSON.stringify([folder, search])} aria-label="Available requests"
      className="max-h-[min(38dvh,22rem)] min-w-0 divide-y divide-slate-200 overflow-auto rounded-lg border border-slate-300 dark:divide-white/10 dark:border-white/15">
      {!results.length && <li className="px-3 py-5 text-center text-xs">No requests match these filters.</li>}
      {results.map(({ entry, method, title, endpoint }, index) => {
        const id = entry.step.id;
        const active = selected.has(id);
        const status = entry.step.api?.assertions?.status;
        const group = entry.folder || "Top level";
        const start = !index || results[index - 1].entry.folder !== entry.folder;
        return <li key={id} className="min-w-0">
          {folders.length > 0 && start && <h4 className="break-words bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600 dark:bg-white/5 dark:text-slate-300">{group}</h4>}
          <label className={"flex min-w-0 cursor-pointer items-start gap-2 p-3 transition-colors hover:bg-cyan-500/10 " + (active ? "bg-cyan-500/10" : "")}>
            <input type="checkbox" autoFocus={entries.length === 1} className="mt-0.5 size-4 shrink-0 accent-cyan-600 dark:accent-cyan-300"
              aria-label={"Select " + title} aria-describedby={"request-" + id}
              checked={active} onChange={event => change([id], event.target.checked)} />
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
                <span className={"min-w-12 pt-0.5 font-mono text-xs font-semibold " + (methodColor[method] ?? "")}>{method}</span>
                <span className="min-w-0 flex-1 basis-24 break-words font-medium">{title}</span>
                <span className="pt-0.5 text-xs tabular-nums text-slate-600 dark:text-slate-400">
                  Expect {Array.isArray(status) ? status.join(", ") : status ?? "2xx"}
                </span>
              </span>
              <span id={"request-" + id} className="block text-xs leading-5 text-slate-600 dark:text-slate-400 sm:pl-14">
                {folders.length > 0 && <span className="sr-only">{group} · </span>}
                <span className="sr-only">{method}</span>
                {endpoint !== title && <span className="block break-all font-mono">{endpoint}</span>}
                {entry.warnings.map((warning, i) => <span key={i} className="block break-words text-amber-800 dark:text-amber-200">{warning}</span>)}
              </span>
            </span>
          </label>
        </li>;
      })}
    </ul>
    <div className={"flex flex-wrap items-center justify-between gap-2 text-xs " +
      (creating ? "sticky bottom-0 z-10 -mx-2 rounded-lg bg-white p-2 shadow-[0_-4px_14px_rgb(0_0_0/0.14)] dark:bg-[#16191f] sm:static sm:mx-0 sm:bg-transparent sm:p-0 sm:shadow-none dark:sm:bg-transparent" : "")}>
      <span>{selected.size === 1 ? "1 request" : selected.size + " requests"} to add</span>
      <button type="button" className="rounded-lg bg-cyan-300 px-4 py-2.5 font-semibold text-slate-950 hover:bg-cyan-200 disabled:opacity-50"
        disabled={!selected.size} onClick={() => onAdd(entries.filter(entry => selected.has(entry.step.id)).map(entry => entry.step))}>Add selected</button>
    </div>
  </section>;
}
