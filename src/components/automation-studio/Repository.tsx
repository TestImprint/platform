import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ActiveWorkspace } from "@/lib/auth";
import { can } from "@/lib/permissions";
import type { Snapshot, SnapshotReview } from "@/lib/automation-studio";
import type { SyncPreview, SyncResult } from "@/lib/sync";
import { base, button, Field, Heading, input, link, panel, post, primary, split, useTask } from "./ui";

async function readSnapshot(file: File): Promise<Snapshot> {
  if (file.size > 10 * 1024 * 1024) throw new Error("Choose a snapshot up to 10 MiB.");
  const data = JSON.parse(await file.text());
  if (!data || !["playwright", "cypress"].includes(data.source) || !Array.isArray(data.files) ||
    !data.files.length || data.files.length > 50 || typeof data.project !== "string" ||
    data.files.some((item: unknown) => !item || typeof item !== "object" || !("path" in item) || typeof item.path !== "string" ||
      !("content" in item) || typeof item.content !== "string") ||
    (data.commit !== undefined && typeof data.commit !== "string")) throw new Error("Choose a JSON snapshot from the Git helper.");
  return { source: data.source, project: data.project, commit: data.commit, files: data.files };
}
async function readDirectory(picked: File[], source: Snapshot["source"]) {
  const tests = source === "playwright" ? /\.(spec|test)\.(?:[cm]?[jt]s|[jt]sx)$/i : /\.(cy|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i;
  const matches = picked.map(file => ({ file, path: file.webkitRelativePath.split("/").slice(1).join("/") }))
    .filter(({ path }) => tests.test(path) && !path.split("/").some(segment => segment.startsWith(".") || segment === "node_modules"));
  if (!matches.length) throw new Error("No matching tests found. Choose a directory with .spec, .test or .cy files.");
  if (matches.length > 50 || matches.reduce((size, entry) => size + entry.file.size, 0) > 4194304) throw new Error("Select a directory with up to 50 matching files and 4 MiB.");
  return Promise.all(matches.map(async ({ file, path }) => ({ path, content: new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()) })));
}

export function Repository({ workspace }: { workspace: ActiveWorkspace }) {
  const [snapshot, set] = useState<Snapshot>({ project: "", source: "playwright", files: [] });
  const [review, setReview] = useState<SnapshotReview>();
  const [preview, setPreview] = useState<SyncPreview>();
  const [message, notify] = useState("");
  const [saved, setSaved] = useState(false);
  const [includeSame, showSame] = useState(false);
  const [mode, setMode] = useState<"folder" | "git">("folder");
  const { busy, run, feedback } = useTask();
  const client = useQueryClient();
  const { files, source, project } = snapshot;
  const library = { files, source, project };
  const permitted = can(workspace, "cases:write") && can(workspace, "suites:write");
  function reset(next: Snapshot) {
    set(next); setReview(undefined); setPreview(undefined); setSaved(false); notify("");
  }
  const pulls = new Set(preview?.rows.filter(row => row.state === "pull" && !row.pullBlocked).map(row => row.key));
  // Skip descendants that would need a manual conflict resolution.
  for (let i = 0; i < 12; i++) {
    const count = pulls.size;
    for (const row of preview?.rows ?? []) if (row.dependsOn?.some(key => !pulls.has(key))) pulls.delete(row.key);
    if (count === pulls.size) break;
  }
  const visible = review?.rows.filter(row => includeSame || row.state !== "same");
  return <div className={split}>
    <fieldset className={panel} disabled={busy || !permitted}>
      <Heading>Compare a checkout</Heading>
      <p>Review Playwright or Cypress files against a saved snapshot. Use the same project and directory each time.</p>
      {!permitted && <p>Requires Edit test cases and Edit suites.</p>}
      <div className="flex gap-2">
        {(["folder", "git"] as const).map(value => <button key={value} aria-pressed={mode === value}
          className={mode === value ? primary : button} onClick={() => { reset({ source, project, files: [] }); setMode(value); }}>{value === "folder" ? "Local folder" : "Git snapshot"}</button>)}
      </div>
      {mode === "folder" ? <>
        <Field label="Project"><input className={input} placeholder="checkout-web" maxLength={80} value={project} onChange={e => reset({ ...snapshot, project: e.target.value })} /></Field>
        <Field label="Test framework"><select className={input} value={source} onChange={e => reset({ project, files: [], source: e.target.value as Snapshot["source"] })}>
          <option value="playwright">Playwright · .spec / .test</option><option value="cypress">Cypress · .cy / .spec</option>
        </select></Field>
        <Field label="Checkout directory"><input className={input} key={source} type="file" multiple ref={node => { node?.setAttribute("webkitdirectory", ""); }}
          onChange={e => {
            const picked = Array.from(e.currentTarget.files ?? []);
            reset({ source, project, files: [] });
            if (picked.length) void run(async () => set({ project, source, files: await readDirectory(picked, source) }));
          }} /></Field>
      </> : <>
        <p>Run the helper in your local Git checkout to capture the committed tests.</p>
        <code className="block break-all text-xs text-cyan-300">node /path/to/scripts/automation-snapshot.mjs playwright checkout-web &gt; snapshot.json</code>
        <Field label="Snapshot JSON"><input type="file" accept=".json" className={input} onChange={e => {
          const picked = e.target.files?.[0];
          reset({ project: "", files: [], source });
          if (picked) void run(async () => set(await readSnapshot(picked)));
        }} /></Field>
        {files.length > 0 && <p className="break-all">{project} · {source} · {snapshot.commit?.slice(0, 10)}</p>}
      </>}
      {files.length > 0 && <details><summary className="cursor-pointer text-slate-200">{files.length} files ready for review</summary>
        <ul className="max-h-44 overflow-auto break-all py-2 text-xs">{files.map((file, i) => <li key={i}>{file.path}</li>)}</ul></details>}
      <p className="text-xs leading-5">Preview sends the selected specs to this server for static parsing. Remove secrets first. Limit 50 files and 4 MiB.</p>
      <button className={primary} disabled={!project.trim() || !files.length} onClick={() => void run(async () => {
        reset(snapshot);
        setReview(await post<SnapshotReview>(base + "/repositories/preview", snapshot));
      })}>Preview test changes</button>
      {feedback}
    </fieldset>
    <fieldset className={panel} disabled={busy || !permitted}>
      <Heading>Repository changes</Heading>
      {!review ? <p>Preview a snapshot to see added, changed and deleted tests. The first review establishes a baseline.</p> : <>
        <p>Baseline {review.version ? "v" + review.version : "not set"} {review.baseline?.slice(0, 10)}</p>
        <div className="flex flex-wrap gap-2">{(["added", "changed", "deleted", "same"] as const).map(state =>
          <span key={state} className="rounded-md bg-white/5 px-2 py-1 text-slate-200">{review.rows.filter(row => row.state === state).length} {state}</span>)}</div>
        {review.warnings.map((warning, i) => <p key={i} className="break-words text-amber-300">{warning}</p>)}
        <label className="flex items-center gap-2"><input type="checkbox" checked={includeSame} onChange={e => showSame(e.target.checked)} />Show unchanged tests</label>
        <ul className="max-h-64 divide-y divide-white/10 overflow-auto">
          {visible?.map(row => <li key={row.id} className="flex items-start justify-between gap-3 py-2">
            <div className="min-w-0 break-words text-slate-200">{row.title}<span className="block break-all text-xs text-slate-400">{row.file}</span></div>
            <span className={row.state === "deleted" ? "text-amber-300" : "text-cyan-300"}>{row.state}</span>
          </li>)}
        </ul>
        <p className="text-xs leading-5">Saving replaces the baseline with these files. Library cases stay intact, including cases missing from this snapshot.</p>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={saved} onClick={() => void run(async () => {
            await post(base + "/repositories/accept", { ...snapshot, revision: review.revision });
            setSaved(true);
          })}>{saved ? "Baseline v" + (review.version + 1) + " saved" : "Save as baseline"}</button>
          <button className={primary} onClick={() => void run(async () => {
            setPreview(undefined); notify("");
            setPreview(await post<SyncPreview>("/api/sync/preview", library));
          })}>Review library sync</button>
        </div>
      </>}
      {preview && <>
        <Heading>Library updates</Heading>
        <p>Only eligible case and suite metadata will be pulled. Handle conflicts and pushes in <a className={link} href="/dashboard/test-cases">Test cases → Sync</a>.</p>
        <ul className="max-h-52 overflow-auto">{preview.rows.filter(row => row.state !== "same").map(row =>
          <li className="break-words py-1" key={row.key}>{pulls.has(row.key) ? "Pull" : "Skip (" + row.state + ")"} · {row.remote?.title ?? row.local?.title} · {row.changes.join(", ")}</li>)}</ul>
        <button className={primary} disabled={!pulls.size} onClick={() => void run(async () => {
          const result = await post<SyncResult>("/api/sync/apply", { ...library, revision: preview.revision, actions: [...pulls].map(key => ({ key, direction: "pull" })) });
          setPreview(undefined);
          notify([result.pulled + " library updates applied.", ...result.errors, ...result.warnings].join(" "));
          await Promise.all(["test-cases", "suites"].map(key => client.invalidateQueries({ queryKey: [key] })));
        })}>Apply {pulls.size} library updates</button>
      </>}
      {message && <p role="status" className="break-words text-slate-200">{message}</p>}
    </fieldset>
  </div>;
}
