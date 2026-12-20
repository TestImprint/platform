import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { languages, type Analysis, type Automation, type Candidate, type Language } from "@/lib/ai-studio";
import { useAuth, type ActiveWorkspace } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import { can } from "@/lib/permissions";
import { button, Disclosure, field, message, panel, preview, primary, ReviewDraft, useDestination, Warnings, type Review } from "./shared";
import { UsagePanel } from "./UsagePanel";

type Sources = {
  workspaceId: string;
  cases: { id: string; title: string; externalId: string | null; _count: { steps: number } }[];
  requirements: { id: string; key: string; title: string; description: string | null }[];
};
const tools = {
  spec: "Generate tests",
  automation: "Manual to automation",
  gaps: "Coverage gaps",
  usage: "Usage & budgets",
};
type Tool = keyof typeof tools;
type Task = Exclude<Tool, "usage">;

export default function AIStudio() {
  const workspace = useAuth().user?.activeWorkspace;
  return workspace ? <Studio workspace={workspace} key={workspace.id} /> : null;
}

function Studio({ workspace }: { workspace: ActiveWorkspace }) {
  const write = can(workspace, "cases:write");
  const [tool, setTool] = useState<Tool>(write ? "spec" : "usage");
  const current = write ? tool : "usage";
  return <section className="min-w-0 space-y-5 text-sm text-slate-300">
    <div className="studio-switcher">
      <div className="work-tabs" role="group" aria-label="AI tools">
        {(Object.keys(tools) as Tool[]).filter(key => write || key === "usage").map(key =>
          <button type="button" key={key} aria-pressed={current === key} onClick={() => setTool(key)}>
            {tools[key]}</button>)}
      </div>
      {write && <Link className="work-link" to="/dashboard/test-cases">Select cases for AI cleanup ↗</Link>}
    </div>
    {write ? <Workshop workspaceId={workspace.id} task={current === "usage" ? undefined : current} />
      : <p>Creating AI proposals requires permission to write test cases.</p>}
    {current === "usage" && <UsagePanel workspaceId={workspace.id} manage={can(workspace, "integrations:manage")} />}
  </section>;
}

function Workshop({ workspaceId, task }: { workspaceId: string; task?: Task }) {
  const destination = useDestination(workspaceId);
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState("");
  const [language, setLanguage] = useState<Language>("Playwright");
  const [specification, setSpecification] = useState("");
  const [drafts, setDrafts] = useState<Review[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [analysis, setAnalysis] = useState<Analysis>();
  const [automation, setAutomation] = useState<Automation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const query = useQuery({
    queryKey: ["ai-studio-sources", workspaceId, search],
    enabled: !!task, retry: false,
    queryFn: ({ signal }) => fetchJson<Sources>("/api/ai-studio/sources?search=" + encodeURIComponent(search), { signal, cache: "no-store" }),
  });
  const sources = query.data?.workspaceId === workspaceId ? query.data : undefined;
  const source = sources?.cases.find(item => item.id === selection);
  const pending = drafts.some(review => !review.rejected && !review.saved);
  function edit(value: string) { setSpecification(value); setAnalysis(undefined); setError(""); }
  async function read(file: File) {
    setReading(true);
    setError("");
    try {
      if (file.size > 64_000) throw new Error("Choose a text file of up to 64 KB.");
      const value = await file.text();
      if (!value.trim() || value.includes("\0") || value.includes("\uFFFD")) throw new Error("Choose a nonempty UTF-8 text file.");
      if (value.length > 16_000) throw new Error("Shorten this specification to 16,000 characters.");
      edit(value);
    } catch (cause) { setError(message(cause)); } finally { setReading(false); }
  }
  async function generate() {
    if (!task || !destination.target || busy) return;
    setBusy(true);
    setError("");
    const stamp = { ...destination.target, task };
    try {
      if (task === "spec") {
        const result = await preview<{ cases: Candidate[]; warnings: string[] }>({ ...stamp, specification });
        setDrafts(result.cases.map(draft => ({ draft })));
        setWarnings(result.warnings);
      } else if (task === "gaps") {
        setAnalysis(await preview<Analysis>({ ...stamp, specification, search: filter }));
      } else {
        setAutomation(await preview<Automation>({ ...stamp, id: selection, language }));
      }
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  if (!task) return null;
  const converting = task === "automation";
  const compare = task === "gaps";
  const locked = task === "spec" && pending;
  const ready = converting ? !!source?._count.steps : !!specification.trim() && specification.length <= 16000;
  return <div className="space-y-4">
    <div className={panel + " studio-source"}>
      <div className="space-y-1">
        <h3 className="work-heading">{converting ? "Turn a manual case into a browser test" : compare ? "Find missing coverage" : "Draft cases from a specification"}</h3>
        <p className="text-slate-400">{converting ? "Preview a Playwright-based script. No script runs in TestImprint."
          : compare ? "Compare requirements against up to 50 recently edited, unarchived cases. Only the first three steps of each are sampled."
          : "Start with an existing requirement, paste acceptance criteria or open a text file. Review up to six suggestions individually."}</p>
      </div>
      <fieldset disabled={busy || reading || locked} className="min-w-0 space-y-4">
        <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(8rem,1fr)_minmax(0,2fr)]">
          <label className="min-w-0">{converting ? "Find by title" : "Find by key or title"}
            <input className={field} type="search" value={search} maxLength={140} placeholder="Search workspace"
              onChange={e => { setSearch(e.target.value); setSelection(""); setAutomation(undefined); }} />
          </label>
          {converting ? <label className="min-w-0">Manual case
            <select className={field} value={selection} onChange={e => { setSelection(e.target.value); setAutomation(undefined); setError(""); }}>
              <option value="">{query.isFetching ? "Loading…" : sources?.cases.length ? "Choose a case" : "No matching cases"}</option>
              {sources?.cases.map(item => <option key={item.id} value={item.id} disabled={!item._count.steps}>
                {item.externalId ? item.externalId + " · " : ""}{item.title} · {item._count.steps} steps</option>)}
            </select>
          </label> : <label className="min-w-0">Load a requirement (replaces text below)
            <select className={field} value="" onChange={e => {
              const item = sources?.requirements.find(r => r.id === e.target.value);
              if (item) edit([item.title, item.description].filter(Boolean).join("\n\n"));
            }}>
              <option value="">{query.isFetching ? "Loading…" : sources?.requirements.length ? "Choose a requirement" : "No matching requirements"}</option>
              {sources?.requirements.map(r => <option key={r.id} value={r.id}>{r.key} · {r.title}</option>)}
            </select>
          </label>}
        </div>
        {query.isError && <p role="alert">Unable to load workspace sources. <button className="underline" type="button" onClick={() => void query.refetch()}>Try again</button></p>}
        {converting ? <div className="flex flex-wrap items-center gap-2">
          {languages.map(v => <button type="button" key={v} aria-pressed={v === language}
            className={v === language ? primary : button} onClick={() => { setLanguage(v); setAutomation(undefined); }}>
            {v === "Playwright" ? "Playwright · TypeScript" : v === "Pytest" ? "Pytest · Python" : ".NET · C# / NUnit"}</button>)}
        </div> : <>
          <label className="block">Requirements or acceptance criteria
            <textarea className={field} value={specification} rows={6} maxLength={16000} placeholder="Describe the behavior and the outcomes a tester should verify." onChange={e => edit(e.target.value)} />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
            <label className="min-w-0">Open text locally · TXT, MD, CSV or JSON
              <input className="mt-1 block w-full file:mr-2 file:rounded-md file:border file:border-white/15 file:bg-transparent file:px-3 file:py-2 file:text-slate-200"
                type="file" accept=".txt,.md,.csv,.json,text/plain" onChange={e => {
                  const file = e.target.files?.[0]; if (file) void read(file); e.target.value = "";
                }} />
            </label>
            <span className={specification.length > 16000 ? "text-rose-300" : ""}>{specification.length.toLocaleString()} / 16,000 characters</span>
          </div>
          {compare && <label className="block">Limit comparison to case titles containing
            <input className={field} maxLength={140} value={filter} placeholder="All case titles" onChange={e => { setFilter(e.target.value); setAnalysis(undefined); }} />
          </label>}
        </>}
      </fieldset>
      <Disclosure destination={destination} data={converting ? "the case title, instructions and expected results" : compare ? "the supplied text and sampled case titles, instructions and expected results" : "the supplied text"} />
      {error && <p className="text-rose-300" role="alert">{error}</p>}
      <button type="button" className={primary} disabled={!destination.target || !ready || busy || reading || locked} onClick={() => void generate()}>
        {busy ? "Generating…" : converting ? "Generate proposal" : compare ? "Analyze coverage" : "Generate suggestions"}
      </button>
      {locked && <p role="status" className="text-xs text-slate-400">Approve or skip each suggestion before starting another set. Leaving AI Studio discards unsaved changes.</p>}
    </div>
    {task === "spec" && <>
      <Warnings items={warnings} />
      {drafts.map((review, i) => <ReviewDraft key={i} workspaceId={workspaceId} review={review}
        update={next => setDrafts(items => items.map((item, j) => i === j ? next : item))} />)}
    </>}
    {compare && analysis && <Gaps value={analysis} />}
    {converting && automation && source && <Proposal value={automation} />}
  </div>;
}

function Gaps({ value }: { value: Analysis }) {
  return <section className={panel}>
    <h3 className="font-semibold text-white">{value.gaps.length} possible gaps · sampled {value.compared.length} of {value.total}</h3>
    <p>These are leads for review. A case may cover the behavior outside the sample.</p>
    {value.gaps.map((gap, i) => <article key={i} className="space-y-2 border-t border-white/10 pt-3">
      <h4 className="font-semibold text-white">{gap.title}</h4>
      <p>{gap.reason}</p>
      {value.compared.filter(item => gap.relatedIds.includes(item.id)).map(item =>
        <Link className="block text-cyan-200 hover:underline" key={item.id} to="/dashboard/test-cases/$id" params={{ id: item.id }} target="_blank">Related · {item.title} ↗</Link>)}
    </article>)}
    <details><summary className="cursor-pointer text-cyan-200">Review sampled cases</summary>
      {value.compared.map(item => <Link className="block py-1 hover:underline" key={item.id} to="/dashboard/test-cases/$id" params={{ id: item.id }} target="_blank">{item.title} ↗</Link>)}
    </details>
  </section>;
}

function Proposal({ value }: { value: Automation }) {
  function download() {
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(new Blob([value.source], { type: "text/plain" }));
    anchor.download = value.filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  }
  return <section className={panel}>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="font-semibold text-white">Proposed script</h3>
      <button type="button" className={button} onClick={download}>Download {value.filename}</button>
    </header>
    <p>Review actions, replace placeholders, verify locators and set TEST_URL to your test environment. Unresolved steps deliberately fail.</p>
    <Warnings items={value.warnings} />
    <pre className="max-h-96 overflow-auto rounded-lg bg-slate-950 p-3 text-xs leading-relaxed text-slate-200"><code>{value.source}</code></pre>
  </section>;
}
