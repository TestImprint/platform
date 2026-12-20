import { useDraftProject, ProjectSelect } from "@/components/Projects";
import { useEffect, useRef, useState } from "react";

/**
 * AI test-case generation dialog.
 *
 * Two modes share one dialog:
 *
 *   1. "from-flow" — locked to a specific flow id (passed in via the
 *      Flow detail entry point). User just clicks Generate.
 *   2. "from-prompt" — free-text prompt input. The server matches the
 *      prompt against existing flows and grounds the generation in
 *      whichever ones are relevant.
 *
 * After Generate, the dialog shows a list of candidate test cases. Each
 * candidate has a checkbox; the user reviews + checks the ones they want
 * and clicks "Save N test cases". We POST each accepted candidate as a
 * full test case (with inline steps) and report the count back to the
 * caller via onSaved.
 */

type GeneratedStep = {
  instruction: string;
  expectedResult: string | null;
};

type GeneratedCase = {
  title: string;
  description: string | null;
  priority: "critical" | "high" | "medium" | "low";
  tags: string[];
  steps: GeneratedStep[];
  suggestedFlowId: string | null;
};

type GenerationResponse = {
  testCases: GeneratedCase[];
  notes: string;
  candidateFlowCount?: number;
};

type DraftKey = "generate" | number;
const TIMEOUT_MESSAGE = "The AI request timed out. Your input is still here. Try a shorter request or try again later.";

// One lap lasts longer than the request deadline, even on a slow model.
const DRAFT_JOKES = [
  "A flaky test walks into a bar. Sometimes.",
  "My AI joined a band. It plays the training set.",
  "“Works on my machine” is how laptops get shipped.",
  "The first rule of recursion is to read the first rule.",
  "QA saw “Do not press” and took it personally.",
  "My AI asked for a raise. It wanted more cache.",
  "I know 10 jokes about binary. You just heard one.",
  "A bug’s natural predator is a screen share.",
  "An AI wrote a haiku. It had six fingers.",
  "“Nobody would do that” is my favorite test plan.",
  "A SQL query walks into a bar and joins two tables.",
  "The AI passed the Turing test, then failed the CAPTCHA.",
  "Every typo is a unit test for autocorrect.",
  "QA ordered a coffee. Then zero coffees. Then −1.",
  "I told the chatbot to be brief. It replied “k”.",
  "The bug was last seen wearing a feature flag.",
  "My robot vacuum is great at finding edge cases.",
  "My rubber duck just asked for a code review.",
];

function DraftJoke() {
  const [index, setIndex] = useState(() => Math.floor(Math.random() * DRAFT_JOKES.length));
  const [paused, setPaused] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    if (paused) return;
    const interval = window.setInterval(() => setIndex(i => (i + 1) % DRAFT_JOKES.length), 8_000);
    return () => window.clearInterval(interval);
  }, [paused]);

  const label = paused ? "Resume jokes" : "Pause jokes";
  return (
    <div className="flex w-full items-center gap-2 border-t border-cyan-500/15 pt-2">
      <span aria-hidden="true" className="font-mono text-sm text-cyan-400">//</span>
      <p role="note" aria-label="QA joke" aria-live="off" className="flex min-h-[3.75rem] flex-1 items-center text-[13px] leading-5 text-slate-300 sm:min-h-10">
        {DRAFT_JOKES[index]}
      </p>
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={() => setPaused(value => !value)}
        className="grid size-8 shrink-0 place-items-center rounded-md text-slate-400 hover:bg-white/10 hover:text-cyan-200 focus-visible:outline-cyan-400"
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 fill-current">
          <path d={paused ? "M4 2v12l10-6z" : "M3 2h3v12H3zM10 2h3v12h-3z"} />
        </svg>
      </button>
    </div>
  );
}

function DraftProgress({ refining, onCancel }: { refining?: boolean; onCancel: () => void }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const interval = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(interval);
  }, []);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-cyan-500/25 bg-cyan-500/5 p-3">
      <div>
        <div className="flex items-center gap-2 text-sm font-semibold text-cyan-200">
          <span aria-hidden="true" className="size-3.5 rounded-full border-2 border-cyan-400/30 border-t-cyan-300 motion-safe:animate-spin" />
          <span role="status">{refining ? "Refining test case…" : "Generating test cases…"}</span>
          <span role="timer" className="font-mono text-xs tabular-nums text-slate-300">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </span>
        </div>
        <p className="mt-1 text-xs text-slate-400">Local models can take over a minute.</p>
      </div>
      <button
        type="button"
        onClick={onCancel}
        className="rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10"
      >
        Cancel
      </button>
      <DraftJoke />
    </div>
  );
}

const PRIORITY_BADGE: Record<GeneratedCase["priority"], string> = {
  critical: "bg-rose-500/10 text-rose-300 border border-rose-500/30",
  high: "bg-amber-500/10 text-amber-300 border border-amber-500/30",
  medium: "bg-cyan-500/10 text-cyan-300 border border-cyan-500/30",
  low: "bg-slate-500/10 text-slate-300 border border-slate-500/30",
};

type Props = {
  // Provide flowId for from-flow mode; omit to start in from-prompt mode.
  flowId?: string;
  flowName?: string;
  onClose: () => void;
  onSaved: (count: number) => void;
};

export default function GenerateTestCasesDialog({
  flowId,
  flowName,
  onClose,
  onSaved,
}: Props) {
  const initialMode: "from-flow" | "from-prompt" = flowId ? "from-flow" : "from-prompt";
  const [creationProject, setCreationProject] = useDraftProject();
  const [mode, setMode] = useState(initialMode);
  const [prompt, setPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Server response, kept around for the notes/header. The actual cards
  // live in `cases` so the user can edit/refine without round-tripping
  // through the AI again.
  const [result, setResult] = useState<GenerationResponse | null>(null);
  // Editable working copy of the generated cases. Initialized from the
  // server response on each successful generate.
  const [cases, setCases] = useState<GeneratedCase[]>([]);
  // Selection is a Set of array indices into `cases`. Default every
  // generated case to selected — user deselects what they don't want.
  const [accepted, setAccepted] = useState<Set<number>>(new Set());
  const [refineState, setRefineState] = useState<Map<number, { busy?: boolean; error?: string }>>(new Map());
  const [nudges, setNudges] = useState<Map<number, string>>(new Map());
  const requests = useRef(new Map<DraftKey, AbortController>());
  const busy = generating || [...refineState.values()].some((r) => r.busy);

  useEffect(() => {
    const active = requests.current;
    return () => {
      for (const controller of active.values()) controller.abort();
      active.clear();
    };
  }, []);

  // Re-default selection + working copy whenever a fresh generation lands.
  useEffect(() => {
    if (result) {
      setCases(result.testCases.map((tc) => ({ ...tc, steps: tc.steps.map((s) => ({ ...s })) })));
      setAccepted(new Set(result.testCases.map((_, i) => i)));
      setRefineState(new Map());
      setNudges(new Map());
    } else {
      setCases([]);
      setAccepted(new Set());
      setRefineState(new Map());
      setNudges(new Map());
    }
  }, [result]);

  function cancel(key: DraftKey, message?: string) {
    requests.current.get(key)?.abort();
    requests.current.delete(key);
    if (key === "generate") {
      setGenerating(false);
      setError(message ?? null);
    } else {
      setRefineState((prev) => new Map(prev).set(key, { error: message }));
    }
  }

  async function requestDraft(key: DraftKey) {
    if (saving || requests.current.has(key)) return;
    const context = mode === "from-flow" ? { mode, flowId } : { mode, prompt: prompt.trim() };
    if (mode === "from-prompt" && !context.prompt) {
      setError("Type a prompt first.");
      return;
    }
    const body = key === "generate" ? context : { current: cases[key], nudge: nudges.get(key)?.trim(), context };
    if ("nudge" in body && (!body.nudge || !body.current)) return;
    setError(null);
    if (key === "generate") setGenerating(true);
    else setRefineState((prev) => new Map(prev).set(key, { busy: true }));

    const controller = new AbortController();
    requests.current.set(key, controller);
    // Leave room for the server to return a specific timeout first. The
    // browser must also recover if the response never makes it back.
    const timeout = window.setTimeout(() => cancel(key, TIMEOUT_MESSAGE), 130_000);
    controller.signal.addEventListener("abort", () => window.clearTimeout(timeout), { once: true });
    try {
      const url = key === "generate" ? "/api/test-cases/generate" : "/api/test-cases/generate/refine";
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const json = await res.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!res.ok) {
        cancel(key, res.status === 504 ? TIMEOUT_MESSAGE : typeof json?.error === "string"
          ? json.error : "TestImprint couldn't complete the AI request. Please try again.");
        return;
      }
      const drafts = key === "generate" ? json?.testCases : [json?.testCase];
      if (!Array.isArray(drafts) || !drafts.length || drafts.some((tc) =>
        typeof tc?.title !== "string" || !Array.isArray(tc.steps) || !Array.isArray(tc.tags))) {
        cancel(key, "The AI response was incomplete. Try again with a shorter request.");
        return;
      }
      if (key === "generate") {
        setResult(json);
        setGenerating(false);
      } else {
        setCases((prev) => prev.map((c, i) => i === key ? json.testCase : c));
        setNudges((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
        toggleRefineOpen(key);
      }
    } catch {
      if (!controller.signal.aborted) cancel(key, "The connection was interrupted. Check your network and try again.");
    } finally {
      window.clearTimeout(timeout);
      if (requests.current.get(key) === controller) requests.current.delete(key);
    }
  }

  async function saveAccepted() {
    const toSave = [...accepted].map((i) => cases[i]).filter(Boolean);
    if (toSave.length === 0) return;
    setError(null);
    setSaving(true);
    try {
      // Persist sequentially to keep the API contract simple — the
      // existing POST /api/test-cases endpoint takes one case at a time
      // and parallelizing buys us ~50ms in exchange for harder error UX.
      for (const c of toSave) {
        const res = await fetch("/api/test-cases", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: creationProject, title: c.title,
            description: c.description ?? undefined,
            status: "active",
            priority: c.priority,
            tags: c.tags,
            flowId: c.suggestedFlowId ?? undefined,
            steps: c.steps,
          }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j.error || `HTTP ${res.status}`);
        }
      }
      onSaved(toSave.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  function updateCase(i: number, patch: Partial<GeneratedCase>) {
    setCases((prev) => prev.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  }

  function updateStep(i: number, j: number, patch: Partial<GeneratedStep>) {
    setCases((prev) =>
      prev.map((c, idx) =>
        idx === i
          ? { ...c, steps: c.steps.map((s, sj) => (sj === j ? { ...s, ...patch } : s)) }
          : c,
      ),
    );
  }

  function addStep(i: number) {
    setCases((prev) =>
      prev.map((c, idx) =>
        idx === i
          ? { ...c, steps: [...c.steps, { instruction: "", expectedResult: null }] }
          : c,
      ),
    );
  }

  function removeStep(i: number, j: number) {
    setCases((prev) =>
      prev.map((c, idx) =>
        idx === i ? { ...c, steps: c.steps.filter((_, sj) => sj !== j) } : c,
      ),
    );
  }

  function toggleRefineOpen(i: number) {
    setRefineState((prev) => {
      const next = new Map(prev);
      if (next.has(i)) next.delete(i);
      else next.set(i, {});
      return next;
    });
  }

  function toggleAccepted(i: number) {
    setAccepted((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/85 backdrop-blur-sm p-4"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !saving) onClose();
      }}
      role="dialog"
      aria-label="Generate test cases with AI"
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 bg-obsidian p-6 shadow-[0_24px_80px_rgba(0,0,0,0.6)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h3 className="font-display text-lg font-bold text-white">
              ✦ Generate test cases with AI
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Grounded in your workspace&rsquo;s recorded flows, run history, and AI triage.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-slate-400 hover:text-white"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Mode selector — when flowId is fixed (entry from a flow detail
            page), we lock the mode but show a clear from-flow context badge. */}
        {!flowId && (
          <div className="mb-4 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setMode("from-flow");
                setResult(null);
                setError(null);
              }}
              className={`rounded-lg border px-3 py-2 text-xs font-bold transition-colors ${
                mode === "from-flow"
                  ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                  : "border-white/10 bg-white/5 text-slate-400 hover:bg-white/10"
              }`}
              disabled
              title="Select a flow from the Flows page to generate test cases for it"
            >
              From a flow
            </button>
            <button
              type="button"
              disabled={busy || saving}
              onClick={() => {
                setMode("from-prompt");
                setResult(null);
                setError(null);
              }}
              className={`rounded-lg border px-3 py-2 text-xs font-bold transition-colors ${
                mode === "from-prompt"
                  ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                  : "border-white/10 bg-white/5 text-slate-400 hover:bg-white/10"
              }`}
            >
              From a prompt
            </button>
          </div>
        )}

        {flowId && (
          <div className="mb-4 rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 text-xs text-slate-300">
            Generating test cases grounded in <strong className="text-cyan-300">{flowName ?? "this flow"}</strong>.
            We&rsquo;ll pull its steps, recent runs, and any failure triage.
          </div>
        )}

        {mode === "from-prompt" && !flowId && (
          <div className="mb-4">
            <label htmlFor="gen-prompt" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
              What should we test?
            </label>
            <textarea
              id="gen-prompt"
              value={prompt}
              readOnly={busy}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g. checkout flow with promo code, mobile signup edge cases, search results pagination"
              rows={3}
              maxLength={1000}
              className="w-full resize-none rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              We&rsquo;ll match this against your recorded flows and ground the generation in any that fit.
            </p>
          </div>
        )}

        {generating && <DraftProgress onCancel={() => cancel("generate")} />}
        {!result && !generating && (
          <button
            type="button"
            onClick={() => requestDraft("generate")}
            disabled={mode === "from-prompt" && !prompt.trim()}
            className="rounded-lg bg-cyan-500 px-5 py-2.5 text-sm font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
          >
            Generate
          </button>
        )}

        {error && (
          <p role="alert" className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {error}
          </p>
        )}

        {result && (
          <div className="mt-4 space-y-3">
            <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 text-xs text-slate-300">
              <span className="font-bold text-cyan-300">Notes:</span> {result.notes}
              {typeof result.candidateFlowCount === "number" && result.candidateFlowCount > 0 && (
                <span className="ml-2 text-slate-500">
                  · {result.candidateFlowCount} matching flow{result.candidateFlowCount === 1 ? "" : "s"} considered
                </span>
              )}
            </div>

            <div className="text-[10px] font-bold uppercase tracking-widest text-slate-500">
              Review, edit, refine — then save the ones you want
            </div>

            {cases.map((tc, i) => {
              const checked = accepted.has(i);
              const refine = refineState.get(i);
              const nudge = nudges.get(i) ?? "";
              return (
                <article
                  key={i}
                  className={`rounded-xl border p-4 transition-colors ${
                    checked
                      ? "border-cyan-500/30 bg-cyan-500/[0.04]"
                      : "border-white/10 bg-white/[0.02]"
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      aria-label={`Save test case "${tc.title || `#${i + 1}`}"`}
                      checked={checked}
                      onChange={() => toggleAccepted(i)}
                      className="mt-1 h-4 w-4 shrink-0 rounded border-white/20 bg-slate-900 accent-cyan-500"
                    />
                    <div className="min-w-0 flex-1 space-y-2.5">
                      {/* Title — inline editable */}
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={tc.title}
                          readOnly={refine?.busy}
                          onChange={(e) => updateCase(i, { title: e.target.value })}
                          maxLength={200}
                          aria-label="Test case title"
                          className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1 py-0.5 text-sm font-bold text-white outline-none hover:border-white/10 focus:border-cyan-500/50 focus:bg-obsidian/50"
                        />
                        <select
                          value={tc.priority}
                          disabled={refine?.busy}
                          onChange={(e) =>
                            updateCase(i, {
                              priority: e.target.value as GeneratedCase["priority"],
                            })
                          }
                          aria-label="Priority"
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest cursor-pointer outline-none focus:ring-2 focus:ring-cyan-500/30 ${PRIORITY_BADGE[tc.priority]}`}
                        >
                          <option value="critical" className="bg-slate-900">critical</option>
                          <option value="high" className="bg-slate-900">high</option>
                          <option value="medium" className="bg-slate-900">medium</option>
                          <option value="low" className="bg-slate-900">low</option>
                        </select>
                        {tc.suggestedFlowId && (
                          <span className="rounded-full border border-emerald-500/20 bg-emerald-500/5 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                            ↪ links to flow
                          </span>
                        )}
                      </div>

                      {/* Description — inline editable */}
                      <textarea
                        value={tc.description ?? ""}
                        readOnly={refine?.busy}
                        onChange={(e) =>
                          updateCase(i, { description: e.target.value || null })
                        }
                        placeholder="Description (optional context, preconditions)"
                        rows={2}
                        aria-label="Description"
                        className="w-full resize-none rounded-md border border-transparent bg-transparent px-1 py-0.5 text-xs text-slate-300 placeholder-slate-600 outline-none hover:border-white/10 focus:border-cyan-500/50 focus:bg-obsidian/50"
                      />

                      {/* Tags — inline editable, comma-separated */}
                      <div>
                        <input
                          type="text"
                          value={tc.tags.join(", ")}
                          readOnly={refine?.busy}
                          onChange={(e) => {
                            const tags = e.target.value
                              .split(",")
                              .map((t) => t.trim())
                              .filter(Boolean)
                              .slice(0, 6);
                            updateCase(i, { tags });
                          }}
                          placeholder="Tags (comma separated)"
                          aria-label="Tags"
                          className="w-full rounded-md border border-transparent bg-transparent px-1 py-0.5 font-mono text-[11px] text-slate-400 placeholder-slate-600 outline-none hover:border-white/10 focus:border-cyan-500/50 focus:bg-obsidian/50"
                        />
                      </div>

                      {/* Steps — editable */}
                      <div className="rounded-md border border-white/5 bg-obsidian/40 p-2">
                        <div className="mb-1.5 flex items-center justify-between">
                          <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500">
                            {tc.steps.length} step{tc.steps.length === 1 ? "" : "s"}
                          </span>
                          <button
                            type="button"
                            onClick={() => addStep(i)}
                            disabled={refine?.busy}
                            className="rounded border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:bg-white/10"
                          >
                            + Add step
                          </button>
                        </div>
                        <ol className="space-y-1.5">
                          {tc.steps.map((s, j) => (
                            <li
                              key={j}
                              className="rounded border border-white/5 bg-obsidian/60 p-1.5"
                            >
                              <div className="flex items-start gap-1.5">
                                <span className="mt-1 font-mono text-[10px] text-slate-500 shrink-0">
                                  {j + 1}.
                                </span>
                                <div className="min-w-0 flex-1 space-y-1">
                                  <input
                                    type="text"
                                    value={s.instruction}
                                    readOnly={refine?.busy}
                                    onChange={(e) =>
                                      updateStep(i, j, { instruction: e.target.value })
                                    }
                                    placeholder="What to do"
                                    aria-label={`Step ${j + 1} instruction`}
                                    className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-[11px] text-slate-200 placeholder-slate-600 outline-none hover:border-white/10 focus:border-cyan-500/50"
                                  />
                                  <input
                                    type="text"
                                    value={s.expectedResult ?? ""}
                                    readOnly={refine?.busy}
                                    onChange={(e) =>
                                      updateStep(i, j, {
                                        expectedResult: e.target.value || null,
                                      })
                                    }
                                    placeholder="Expected result (optional)"
                                    aria-label={`Step ${j + 1} expected result`}
                                    className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-[11px] italic text-slate-400 placeholder-slate-600 outline-none hover:border-white/10 focus:border-cyan-500/50"
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => removeStep(i, j)}
                                  disabled={refine?.busy}
                                  aria-label={`Remove step ${j + 1}`}
                                  className="shrink-0 text-slate-500 hover:text-rose-400"
                                  title="Remove step"
                                >
                                  ×
                                </button>
                              </div>
                            </li>
                          ))}
                        </ol>
                      </div>

                      {/* Refine controls */}
                      {refine?.busy ? (
                        <DraftProgress refining onCancel={() => cancel(i)} />
                      ) : <div className="flex items-center justify-end gap-2 border-t border-white/5 pt-2">
                        <button
                          type="button"
                          onClick={() => toggleRefineOpen(i)}
                          disabled={saving}
                          className="rounded border border-violet-500/30 bg-violet-500/10 px-2 py-1 text-[10px] font-bold text-violet-200 hover:bg-violet-500/20"
                        >
                          ✦ {refine ? "Cancel refine" : "Refine with AI"}
                        </button>
                      </div>}
                      {refine && !refine.busy && (
                        <div className="rounded-md border border-violet-500/20 bg-violet-500/5 p-2">
                          <input
                            type="text"
                            value={nudge}
                            onChange={(e) =>
                              setNudges((prev) => new Map(prev).set(i, e.target.value))
                            }
                            placeholder="e.g. make this more thorough, simpler, focus on edge cases"
                            maxLength={500}
                            aria-label="Refine nudge"
                            className="w-full rounded border border-violet-500/20 bg-obsidian/60 px-2 py-1 text-[11px] text-slate-200 placeholder-slate-500 outline-none focus:border-violet-500/50"
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && nudge.trim()) {
                                e.preventDefault();
                                void requestDraft(i);
                              }
                            }}
                          />
                          {refine.error && <p role="alert" className="mt-2 text-xs text-rose-300">{refine.error}</p>}
                          <div className="mt-1.5 flex justify-end">
                            <button
                              type="button"
                              onClick={() => requestDraft(i)}
                              disabled={saving || !nudge.trim()}
                              className="rounded bg-violet-500 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-violet-400 disabled:opacity-50"
                            >
                              Refine
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setResult(null);
                  setError(null);
                }}
                disabled={saving || busy}
                className="rounded-lg border border-white/10 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-white/5 disabled:opacity-50"
              >
                Regenerate
              </button>
<ProjectSelect value={creationProject} onChange={setCreationProject} />
              <button
                type="button"
                onClick={saveAccepted}
                disabled={saving || busy || accepted.size === 0}
                className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
              >
                {saving
                  ? "Saving…"
                  : `Save ${accepted.size} test case${accepted.size === 1 ? "" : "s"}`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
