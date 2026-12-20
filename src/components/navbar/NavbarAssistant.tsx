import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { Disclosure, ReviewDraft, Warnings, message, preview, useDestination, type Review } from "@/components/ai-studio/shared";
import type { Candidate, RunAnswer, RunOption } from "@/lib/ai-studio";
import type { HostedAIPilot } from "@/lib/ai-settings";
import { redact } from "@/lib/ai-mask";
import { useAuth, type ActiveWorkspace } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import { can } from "@/lib/permissions";

const tools = { failure: "Ask about a failure", summary: "Summarize a run", spec: "Generate tests" };
type Tool = keyof typeof tools;
type RunList = { workspaceId: string; runs: RunOption[] };
const field = "mt-1.5 block w-full min-w-0 max-w-full rounded-lg border border-[var(--workspace-border)] bg-[var(--workspace-input)] px-3 py-2 text-sm text-[var(--workspace-text)]";
const link = "text-[var(--workspace-accent)] underline-offset-4 hover:underline";
const muted = "text-[var(--workspace-muted)]";

type Props = { onClose: () => void; pilot?: HostedAIPilot };

export default function NavbarAssistant({ onClose, pilot }: Props) {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  if (!workspace || (!can(workspace, "runs:review") && !can(workspace, "cases:write"))) return null;
  if (user.hosted && (!can(workspace, "cases:write") || pilot?.workspaceId !== workspace.id)) return null;
  return <Assistant key={workspace.id} workspace={workspace} pilot={pilot} onClose={onClose} />;
}

function Assistant({ workspace, pilot, onClose }: Props & { workspace: ActiveWorkspace }) {
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const response = useRef<HTMLElement>(null);
  const heading = useId();
  const path = useLocation({ select: location => location.pathname });
  const current = /^\/dashboard\/runs\/([^/]+)\/?$/.exec(path)?.[1] ?? "";
  const destination = useDestination(workspace.id);
  const allowed: Tool[] = pilot ? ["spec"] : (Object.keys(tools) as Tool[]).filter(key => can(workspace, key === "spec" ? "cases:write" : "runs:review"));
  const target = pilot ? { workspaceId: workspace.id, provider: pilot.provider, model: pilot.model } : destination.target;
  const [choice, setChoice] = useState<Tool>(current ? "summary" : allowed[0]);
  const task = allowed.includes(choice) ? choice : allowed[0];
  const generating = task === "spec";
  const [filter, setFilter] = useState("");
  const [selection, setSelection] = useState(current);
  const [question, setQuestion] = useState("");
  const [specification, setSpecification] = useState("");
  const [consent, setConsent] = useState(false);
  const [answer, setAnswer] = useState<RunAnswer>();
  const [reviews, setReviews] = useState<Review[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = reviews.some(item => item.saving);
  const pending = reviews.some(item => !item.saved && !item.rejected);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    if (answer) response.current?.scrollIntoView({ block: "nearest" });
  }, [answer]);

  const runs = useQuery({
    queryKey: ["assistant-runs", workspace.id, task, filter, current],
    enabled: !generating, retry: false,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ task, search: filter, current });
      return fetchJson<RunList>("/api/ai-studio/runs?" + params.toString(), { signal, cache: "no-store", headers: { "X-Workspace": workspace.id } });
    },
  });
  const options = runs.data?.workspaceId === workspace.id ? runs.data.runs : [];
  const selected = options.find(item => item.id === selection);
  const masked = pilot ? redact(specification) : "";
  const tooLong = pilot && new TextEncoder().encode(JSON.stringify({ specification: masked })).length > 16_000;
  const ready = generating
    ? !pending && (pilot ? !!masked && !tooLong && consent && !pilot.paused && pilot.used < pilot.limit : !!specification.trim())
    : !!selected;
  const prompt = task === "failure" ? "What could explain this failure? What should I check first?" : "Summarize this run and flag any risks.";

  function reset() {
    setAnswer(undefined);
    setError("");
  }

  async function ask() {
    if (!ready || !target || busy || saving) return;
    setBusy(true);
    reset();
    try {
      const stamp = { ...target, task };
      if (generating) {
        if (pilot) setConsent(false);
        const result = await preview<{ cases: Candidate[]; warnings: string[] }>({
          ...stamp, specification: pilot ? masked : specification, ...(pilot && { consent: true }),
        });
        setReviews(result.cases.map(draft => ({ draft })));
        setWarnings(result.warnings);
      } else if (selected) {
        setAnswer(await fetchJson<RunAnswer>("/api/ai-studio/run-preview", {
          method: "POST", headers: { "Content-Type": "application/json", "X-Workspace": workspace.id },
          body: JSON.stringify({ ...stamp, id: selected.id, question: question.trim() || prompt }),
        }));
      }
    } catch (cause) { setError(message(cause)); }
    finally {
      setBusy(false);
      if (pilot) {
        void client.invalidateQueries({ queryKey: ["ai-status", workspace.id] });
        void client.invalidateQueries({ queryKey: ["hosted-pilot", workspace.id] });
        void client.invalidateQueries({ queryKey: ["hosted-admin"] });
      }
    }
  }

  return <dialog ref={dialog} aria-labelledby={heading} onCancel={event => {
    event.preventDefault();
    if (!saving) onClose();
  }} className="m-auto max-h-[90dvh] w-[calc(100%_-_24px)] max-w-2xl overflow-y-auto overscroll-contain rounded-2xl border border-[var(--workspace-border)] bg-[var(--workspace-panel)] p-0 text-sm text-[var(--workspace-text)] shadow-2xl backdrop:bg-black/60">
    <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-[var(--workspace-border)] bg-[var(--workspace-panel)] px-5 py-3">
      <h2 className="text-lg font-semibold" id={heading}>AI assistant</h2>
      <button type="button" onClick={onClose} disabled={saving} className="rounded-md px-2 py-1.5 hover:bg-[var(--workspace-hover)]" aria-label="Close AI assistant">Close</button>
    </div>
    <div className="min-w-0 space-y-4 p-4 sm:p-5" onClick={event => {
      if ((event.target as Element).closest("a")) onClose();
    }}>
      {allowed.length > 1 ? <div role="group" aria-label="Assistant tasks" className="flex flex-wrap gap-1">
        {allowed.map(key => <button type="button" key={key} aria-pressed={key === task} disabled={busy || saving}
          className={"rounded-lg px-3 py-2 font-medium " + (key === task ? "bg-[var(--workspace-accent-soft)] text-[var(--workspace-accent)]" : muted + " hover:bg-[var(--workspace-hover)]")}
          onClick={() => { if (key !== task) { setChoice(key); setQuestion(""); reset(); } }}>
          {tools[key]}</button>)}
      </div> : <h3 className="font-semibold">{tools[task]}</h3>}
      <fieldset className="min-w-0 space-y-4" disabled={busy || saving || (generating && pending)}>
        {generating ? <label className="block">Requirements or acceptance criteria
          <textarea rows={5} maxLength={16000} className={field} value={specification} placeholder="Describe what should happen, including edge cases."
            onChange={e => { setSpecification(e.target.value); setConsent(false); reset(); }} />
        </label> : <>
          <div className="grid min-w-0 gap-3 sm:grid-cols-[1fr_2fr]">
            <label className="min-w-0">Find a run
              <input type="search" maxLength={140} className={field} value={filter} placeholder="Test name or run ID"
                onChange={e => { setFilter(e.target.value); setSelection(""); reset(); }} />
            </label>
            <label className="min-w-0">{task === "failure" ? "Failed run" : "Completed run"}
              <select className={field} value={selected?.id ?? ""} onChange={e => { setSelection(e.target.value); reset(); }}>
                <option value="">{runs.isPending ? "Loading…" : options.length ? "Select a run" : "No matching runs"}</option>
                {options.map(run => <option key={run.id} value={run.id}>{run.id.slice(-6)} · {run.flow.name} · {run.status} · {new Date(run.createdAt).toLocaleString()}</option>)}
              </select>
            </label>
          </div>
          {runs.isError && <p role="alert">Unable to load runs. <button type="button" className={link} onClick={() => void runs.refetch()}>Try again</button></p>}
          {selected && <Link to="/dashboard/runs/$id" params={{ id: selected.id }} className={link + " block break-words"}>
            View run · {selected.flow.name} ↗
            <span className={"block text-xs sm:hidden " + muted}>{new Date(selected.createdAt).toLocaleString()} · {selected.status}</span>
          </Link>}
          <label className="block">Question <span className={muted}>(optional)</span>
            <textarea className={field} rows={2} maxLength={2000} placeholder={prompt} value={question}
              onChange={e => { setQuestion(e.target.value); reset(); }} />
          </label>
        </>}
      </fieldset>
      {pilot ? <section className="space-y-3 rounded-xl border border-[var(--workspace-border)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">What OpenAI will receive</h3>
          <span className={"text-xs " + muted}>{pilot.used} of {pilot.limit} requests used this month</span>
        </div>
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--workspace-input)] p-3">
          {masked || "Your requirements will appear here after masking."}
        </p>
        <p className={muted}>Review this text and remove any private details that masking missed. OpenAI may retain content in abuse monitoring logs for up to 30 days. Failed requests count toward your allowance.</p>
        {pilot.paused || pilot.used >= pilot.limit ? <p role="status">AI generation is paused until the first day of next month at 00:00 UTC.</p>
          : tooLong ? <p role="alert">Shorten your requirements to 16 KB or less.</p>
          : <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={consent} disabled={busy || pending || saving || !masked}
              onChange={event => setConsent(event.target.checked)} />
            <span>I approve sending the text above to OpenAI ({pilot.model}) for this request.</span>
          </label>}
      </section> : <>
        <Disclosure destination={destination} data={generating ? "your requirements" : "the question, outcome, timings, attempt number, step counts and up to five categorized failures"} />
        {destination.issue && can(workspace, "integrations:manage") && <Link to="/dashboard/settings" search={{ tab: "ai" }} className={link}>AI settings</Link>}
      </>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" disabled={!ready || busy || saving || !target} onClick={() => void ask()}
          className="rounded-lg bg-[var(--workspace-accent)] px-4 py-2 font-semibold text-[var(--workspace-accent-ink)] disabled:opacity-50">
          {busy ? "Generating…" : pilot ? "Send & preview tests" : generating ? "Preview tests" : task === "failure" ? "Ask assistant" : "Generate summary"}
        </button>
        {!pilot && <Link className={link} to="/dashboard/studio" search={{ tab: "ai" }}>AI Studio ↗</Link>}
      </div>
      {error && <p role="alert" className="text-red-700 dark:text-rose-300">{error}</p>}
      {!generating && selected && answer && <section ref={response} role="status" className="space-y-3 break-words rounded-xl border border-[var(--workspace-border)] p-4">
        <h3 className="font-semibold">{task === "failure" ? "Failure analysis" : "Run summary"}</h3>
        <p>{answer.answer}</p>
        {answer.evidence.length > 0 && <ul className={"list-disc space-y-1 pl-5 " + muted}>{answer.evidence.map((fact, i) => <li key={i}>{fact}</li>)}</ul>}
        <p><strong>Next step</strong> · {answer.nextStep}</p>
        <p className={muted}>Check the run evidence before acting. Raw errors, screenshots and selectors were excluded.</p>
      </section>}
      {generating && <>
        {pending && <p role="status">Approve or skip each draft. Closing the assistant discards unsaved edits.</p>}
        <Warnings items={warnings} />
        {reviews.map((review, i) => <ReviewDraft key={i} workspaceId={workspace.id} review={review}
          update={next => setReviews(items => items.map((item, j) => i === j ? next : item))} />)}
      </>}
    </div>
  </dialog>;
}
