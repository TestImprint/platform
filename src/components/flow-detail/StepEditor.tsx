import { validateSelector } from "./validate-selector";
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useState,
} from "react";
import { BrowserContextEditor, ExecutionContextEditor } from "../browser-cloud/BrowserContextEditor";
import WebAuthnEditor from "../browser-cloud/WebAuthnEditor";
import type { FlowStep } from "@/lib/runner/types";
import { AdvancedStepEditor, defaultAdvancedStep } from "./AdvancedStepEditor";
import { ApiCollectionImport, ApiStepEditor } from "./ApiStepEditor";
import { NativeStepEditor, defaultMobileStep } from "./NativeStepEditor";

const ElementPickerDialog = lazy(() => import("../ElementPickerDialog"));

const EDITABLE_ACTIONS = [
  "click",
  "dblclick",
  "right_click",
  "input",
  "navigate",
  "keypress",
  "select",
  "wait",
  "assert",
  "api",
  "mobile",
  "advanced",
  "browserContext",
  "webauthn",
] as const;

const ASSERTION_TYPES = [
  { value: "exists", label: "Element exists" },
  { value: "visible", label: "Element is visible" },
  { value: "absent", label: "Element is absent" },
  { value: "url", label: "URL contains" },
  { value: "text_equals", label: "Text equals" },
  { value: "text_contains", label: "Text contains" },
  { value: "value_equals", label: "Input value equals" },
  { value: "count", label: "Element count equals" },
] as const;

/* ── Step editor ─────────────────────────────────────────────────────────── */

/**
 * Editable steps list. Drag-to-reorder uses the native HTML5 DnD API so
 * we don't pull in a third-party DnD lib for what's a relatively narrow
 * surface. Each row owns its own form fields driven by the parent's
 * onUpdate callback — so the editor is fully controlled and the parent
 * keeps the canonical draft state.
 */
export function StepEditor({
  steps,
  flowId,
  recordedUrl,
  dragIndex,
  onDragIndex,
  onUpdate,
  onDelete,
  onAdd,
  onDuplicate,
  onMove,
  onImport,
  error,
}: {
  steps: FlowStep[];
  flowId: string;
  recordedUrl: string;
  dragIndex: number | null;
  onDragIndex: (i: number | null) => void;
  onUpdate: (index: number, patch: Partial<FlowStep>) => void;
  onDelete: (index: number) => void;
  onAdd: (index: number, kind?: "browser" | "native") => void;
  onDuplicate: (index: number) => void;
  onMove: (from: number, to: number) => void;
  onImport: (steps: FlowStep[]) => void;
  error: string | null;
}) {
  return (
    <div className="p-6">
      {error && (
        <p className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}
      {steps.length === 0 ? (
        <div className="rounded-lg border border-white/10 bg-white/5 p-6 text-center text-sm text-slate-400">
          No steps yet. Add one to get started.
        </div>
      ) : (
        <ol className="space-y-2">
          {steps.map((step, i) => (
            <StepEditorRow
              key={step.id || i}
              index={i}
              step={step}
              flowId={flowId}
              recordedUrl={recordedUrl}
              isDragging={dragIndex === i}
              onDragStart={() => onDragIndex(i)}
              onDragEnd={() => onDragIndex(null)}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragIndex == null || dragIndex === i) return;
                onMove(dragIndex, i);
                onDragIndex(i);
              }}
              onUpdate={(patch) => onUpdate(i, patch)}
              onDelete={() => onDelete(i)}
              onDuplicate={() => onDuplicate(i)}
            />
          ))}
        </ol>
      )}
      <div className="mt-4 flex flex-wrap justify-center gap-3">
        <button
          type="button"
          onClick={() => onAdd(steps.length, "browser")}
          className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-4 py-2 text-sm font-medium text-cyan-300 hover:bg-cyan-500/20"
        >
          + Add step
        </button>
        <button type="button" onClick={() => onAdd(steps.length, "native")} className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-4 py-2 text-sm font-medium text-cyan-300 hover:bg-cyan-500/20">+ Add native step</button>
      </div>
      <ApiCollectionImport onImport={onImport} />
    </div>
  );
}

type ProbeResult = {
  count: number;
  sample: Array<{ tag: string; text: string; attrs: Record<string, string> }>;
  probedUrl: string;
};

type SuggestResult = {
  diagnosis: string;
  candidates: Array<{ selector: string; confidence: number; rationale: string }>;
  probedUrl: string;
  probeMatchCount: number;
};

function StepEditorRow({
  index,
  step,
  flowId,
  recordedUrl,
  isDragging,
  onDragStart,
  onDragEnd,
  onDragOver,
  onUpdate,
  onDelete,
  onDuplicate,
}: {
  index: number;
  step: FlowStep;
  flowId: string;
  recordedUrl: string;
  isDragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onUpdate: (patch: Partial<FlowStep>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
}) {
  const showAssertionType = step.action === "assert";
  const assertionKind = step.assertion_type ?? "exists";
  const basic = !["api", "mobile", "advanced", "browserContext", "webauthn"].includes(step.action);
  const showSelector = basic && step.action !== "navigate" && !(showAssertionType && assertionKind === "url");
  const showValue = basic && !["click", "dblclick", "right_click"].includes(step.action) &&
    !(showAssertionType && ["exists", "absent"].includes(assertionKind));
  const assertionPlaceholder = assertionKind === "url" ? "URL substring, e.g. /dashboard"
    : assertionKind === "visible" ? "Optional text the visible element must contain"
    : assertionKind === "count" ? "Number of matches, including 0"
    : "Expected value";
  const selectorVerdict = useMemo(
    () => (showSelector ? validateSelector(step.selector) : null),
    [showSelector, step.selector],
  );

  // Probe state — null while idle, "loading" during the request, then a
  // result or an error string. Reset whenever the selector changes so a
  // stale "12 matches" badge doesn't sit around after the user edits.
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  // AI-suggestion state — siblings of probe state. Reset alongside probe
  // when the selector changes; otherwise old candidates would keep
  // pointing at a now-irrelevant selector.
  const [suggesting, setSuggesting] = useState(false);
  const [suggestions, setSuggestions] = useState<SuggestResult | null>(null);
  const [suggestError, setSuggestError] = useState<string | null>(null);

  useEffect(() => {
    setProbeResult(null);
    setProbeError(null);
    setSuggestions(null);
    setSuggestError(null);
  }, [step.selector]);

  async function probeSelector() {
    if (!step.selector.trim()) return;
    setProbing(true);
    setProbeError(null);
    setProbeResult(null);
    try {
      const res = await fetch(`/api/flows/${flowId}/selector-probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selector: step.selector }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<ProbeResult> & { error?: string };
      if (!res.ok) {
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      setProbeResult(body as ProbeResult);
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : "Probe failed");
    } finally {
      setProbing(false);
    }
  }

  async function askAiToFix() {
    if (!step.selector.trim()) return;
    setSuggesting(true);
    setSuggestError(null);
    setSuggestions(null);
    try {
      const res = await fetch(`/api/flows/${flowId}/selector-suggest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selector: step.selector,
          action: step.action,
          text_content: step.text_content,
          value: step.value,
          tag_name: step.tag_name,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<SuggestResult> & { error?: string };
      if (!res.ok) {
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      setSuggestions(body as SuggestResult);
    } catch (err) {
      setSuggestError(err instanceof Error ? err.message : "Suggestion failed");
    } finally {
      setSuggesting(false);
    }
  }

  function applySuggestion(selector: string) {
    onUpdate({ selector });
    // Clear the existing probe / suggestion state since the selector now
    // changed; the user will re-Test against the fresh selector.
    setProbeResult(null);
    setProbeError(null);
    setSuggestions(null);
    setSuggestError(null);
  }

  return (
    <li
      id={"review-step-" + index}
      tabIndex={-1}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      className={`scroll-mt-20 rounded-lg border bg-white/[0.03] p-3 transition-opacity focus:outline-cyan-300 ${
        isDragging ? "opacity-40 border-cyan-500/40" : "border-white/10"
      }`}
    >
      <div className="flex items-start gap-3">
        <div
          className="mt-1 flex h-7 w-5 shrink-0 cursor-grab items-center justify-center rounded text-slate-500 hover:text-slate-300"
          title="Drag to reorder"
          aria-label="Drag handle"
        >
          ⋮⋮
        </div>
        <span className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white/5 text-[11px] font-bold text-slate-400">
          {String(index + 1).padStart(2, "0")}
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={step.action}
              onChange={(e) => onUpdate({ action: e.target.value, assertion_type: undefined, ...(e.target.value === "assert" ? { value: "" } : {}), ...(e.target.value === "api" && !step.api ? { api: { method: "GET", url: recordedUrl || "/", assertions: { status: 200 } } } : {}), ...(e.target.value === "mobile" && !step.mobile ? { mobile: defaultMobileStep() } : {}), ...(e.target.value === "advanced" && !step.advanced ? { advanced: defaultAdvancedStep() } : {}), ...(e.target.value === "browserContext"&&!step.browserContext?{browserContext:{command:"switchTab",name:"main"}}:{}), ...(e.target.value === "webauthn"&&!step.webauthn?{webauthn:{command:"create",name:"passkey"}}:{}) })}
              aria-label="Action"
              className="rounded-md border border-white/10 bg-slate-900 px-2 py-1 text-xs font-mono uppercase tracking-wider text-white outline-none focus:border-cyan-500/50"
            >
              {EDITABLE_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {a === "mobile" ? "Native mobile action" : a}
                </option>
              ))}
              {!EDITABLE_ACTIONS.includes(step.action as (typeof EDITABLE_ACTIONS)[number]) && (
                // Preserve non-editable actions (e.g. native_click) so the
                // dropdown still reflects what's in the JSON. Switching off
                // is a one-way trip though — desired.
                <option value={step.action}>{step.action}</option>
              )}
            </select>
            {showAssertionType && (
              <select
                value={assertionKind}
                onChange={(e) => onUpdate({
                  assertion_type: e.target.value,
                  ...(["exists", "absent"].includes(e.target.value) ? { value: "" } : { value: step.value ?? "" }),
                  ...(e.target.value === "url" ? { selector: "" } : {}),
                })}
                aria-label="Assertion type"
                className="rounded-md border border-violet-500/30 bg-slate-900 px-2 py-1 text-xs text-violet-200 outline-none focus:border-violet-400/60"
              >
                {!ASSERTION_TYPES.some((item) => item.value === assertionKind) && (
                  <option disabled value={assertionKind}>Unsupported assertion</option>
                )}
                {ASSERTION_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={onDuplicate}
              className="ml-auto rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/10"
              aria-label={`Duplicate step ${index + 1}`}
              title="Duplicate this step below"
            >
              Duplicate
            </button>
            <button
              type="button"
              onClick={onDelete}
              className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
              aria-label={`Delete step ${index + 1}`}
            >
              Delete
            </button>
          </div>

          {step.action === "browserContext" && <BrowserContextEditor step={step} onChange={onUpdate} />}
          {step.action === "webauthn" && <WebAuthnEditor step={step} onChange={onUpdate} />}
          {!["mobile","api","browserContext"].includes(step.action)&&<ExecutionContextEditor step={step} onChange={onUpdate} />}
          {step.action === "advanced" && <AdvancedStepEditor step={step} onChange={onUpdate} />}
          {step.action === "api" && <ApiStepEditor api={step.api ?? { method: "GET", url: recordedUrl || "/" }} onChange={(api) => onUpdate({ api })} />}
          {step.action === "mobile" && <NativeStepEditor mobile={step.mobile ?? defaultMobileStep()} onChange={(mobile) => onUpdate({ mobile })} />}

          {showSelector && (
            <div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={step.selector}
                  onChange={(e) => onUpdate({ selector: e.target.value })}
                  placeholder="CSS selector — e.g. button[data-testid='submit']"
                  spellCheck={false}
                  aria-label="Selector"
                  aria-invalid={selectorVerdict?.kind === "error" ? true : undefined}
                  className={`flex-1 rounded-md border bg-obsidian/50 px-2 py-1.5 font-mono text-xs text-slate-200 placeholder-slate-500 outline-none ${
                    selectorVerdict?.kind === "error"
                      ? "border-rose-500/50 focus:border-rose-400"
                      : selectorVerdict?.kind === "ok"
                        ? "border-emerald-500/30 focus:border-emerald-400/60"
                        : "border-white/10 focus:border-cyan-500/50"
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="shrink-0 rounded-md border border-violet-500/30 bg-violet-500/10 px-2.5 py-1 text-[11px] font-medium text-violet-300 hover:bg-violet-500/20"
                  title="Open a live browser and click an element to capture its selector"
                >
                  Pick
                </button>
                <button
                  type="button"
                  onClick={probeSelector}
                  disabled={
                    probing ||
                    !step.selector.trim() ||
                    selectorVerdict?.kind === "error"
                  }
                  className="shrink-0 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-40 disabled:cursor-not-allowed"
                  title="Run this selector against the flow's recorded URL and show how many elements match"
                >
                  {probing ? "Testing…" : "Test"}
                </button>
              </div>
              {pickerOpen && (
                <Suspense fallback={null}>
                  <ElementPickerDialog
                    initialUrl={recordedUrl || ""}
                    onPick={(selector) => onUpdate({ selector })}
                    onClose={() => setPickerOpen(false)}
                  />
                </Suspense>
              )}
              {selectorVerdict?.kind === "error" && (
                <p className="mt-1 font-mono text-[10px] text-rose-400">
                  {selectorVerdict.message}
                </p>
              )}
              {probeError && (
                <p className="mt-1.5 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-300">
                  {probeError}
                </p>
              )}
              {probeResult && (
                <ProbeResultPanel
                  result={probeResult}
                  onAskAi={askAiToFix}
                  aiBusy={suggesting}
                />
              )}
              {suggestError && (
                <p className="mt-1.5 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-300">
                  AI suggestion failed: {suggestError}
                </p>
              )}
              {suggestions && (
                <SuggestionsPanel
                  result={suggestions}
                  onApply={applySuggestion}
                />
              )}
            </div>
          )}

          {showValue && (
            <input
              type="text"
              value={step.value || ""}
              onChange={(e) => onUpdate({ value: e.target.value })}
              placeholder={
                step.action === "navigate"
                  ? "URL — e.g. https://example.com"
                  : step.action === "input"
                    ? "Value to type"
                    : step.action === "keypress"
                      ? "Key — e.g. Enter, Escape, Tab"
                      : step.action === "wait"
                        ? "Timeout in ms (or leave blank for default)"
                        : step.action === "assert"
                          ? assertionPlaceholder
                          : "Value"
              }
              aria-label="Value"
              className="w-full rounded-md border border-white/10 bg-obsidian/50 px-2 py-1.5 font-mono text-xs text-emerald-300 placeholder-slate-500 outline-none focus:border-cyan-500/50"
            />
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * Shows the result of a live selector probe — match count + a peek at the
 * first few elements so the user can confirm the selector targets what
 * they think it does. Color-coded by match count (zero = problem, one =
 * unique, many = warning that the selector isn't specific enough).
 */
function ProbeResultPanel({
  result,
  onAskAi,
  aiBusy,
}: {
  result: ProbeResult;
  onAskAi: () => void;
  aiBusy: boolean;
}) {
  const tone =
    result.count === 0
      ? "border-rose-500/30 bg-rose-500/5 text-rose-300"
      : result.count === 1
        ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-300"
        : "border-amber-500/30 bg-amber-500/5 text-amber-300";
  const headline =
    result.count === 0
      ? "0 matches — selector doesn't target anything on the recorded page"
      : result.count === 1
        ? "1 match — uniquely targets one element"
        : `${result.count} matches — selector is ambiguous, the runner will use the first match`;

  // Offer AI assistance whenever the probe didn't return a unique match.
  // For zero matches the user definitely wants help; for many matches the
  // AI can usually narrow it down with attribute discriminators.
  const showAiButton = result.count !== 1;

  return (
    <div className={`mt-1.5 rounded-md border px-2.5 py-2 text-[11px] ${tone}`}>
      <div className="flex items-start gap-2">
        <p className="flex-1 font-medium">{headline}</p>
        {showAiButton && (
          <button
            type="button"
            onClick={onAskAi}
            disabled={aiBusy}
            className="shrink-0 rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50"
            title="Ask AI to suggest a better selector based on the live page DOM"
          >
            {aiBusy ? "Thinking…" : "✦ Ask AI to fix"}
          </button>
        )}
      </div>
      {result.sample.length > 0 && (
        <ul className="mt-1.5 space-y-1">
          {result.sample.map((s, i) => (
            <li key={i} className="font-mono text-[10px] text-slate-400">
              <span className="text-slate-300">&lt;{s.tag}&gt;</span>
              {Object.entries(s.attrs).slice(0, 2).map(([k, v]) => (
                <span key={k} className="ml-1 text-slate-500">
                  {k}=<span className="text-slate-400">"{v}"</span>
                </span>
              ))}
              {s.text && <span className="ml-2 italic text-slate-500">"{s.text}"</span>}
            </li>
          ))}
          {result.count > result.sample.length && (
            <li className="text-[10px] text-slate-500">…and {result.count - result.sample.length} more</li>
          )}
        </ul>
      )}
    </div>
  );
}

/**
 * Renders Claude's selector candidates for the user to pick from.
 *
 * Each candidate shows the proposed selector, a confidence pill, and the
 * one-sentence rationale. Clicking "Use this" populates the row's selector
 * field — the user can then re-Test against it to confirm.
 */
function SuggestionsPanel({
  result,
  onApply,
}: {
  result: SuggestResult;
  onApply: (selector: string) => void;
}) {
  return (
    <div className="mt-1.5 rounded-md border border-cyan-500/30 bg-gradient-to-br from-cyan-500/[0.05] to-transparent px-2.5 py-2 text-[11px] text-slate-200">
      <div className="flex items-baseline gap-1.5">
        <span className="text-cyan-400">✦</span>
        <span className="font-bold uppercase tracking-widest text-cyan-300 text-[10px]">AI suggestion</span>
      </div>
      <p className="mt-1 italic text-slate-300">{result.diagnosis}</p>
      {result.candidates.length === 0 ? (
        <p className="mt-2 text-[10px] text-slate-500">
          No plausible candidate found in the page DOM. Try the Pick button to capture a selector by clicking the element.
        </p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {result.candidates.map((c, i) => {
            const pct = Math.round(c.confidence * 100);
            const confTone =
              c.confidence >= 0.8
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                : c.confidence >= 0.5
                  ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                  : "bg-slate-500/15 text-slate-300 border-slate-500/30";
            return (
              <li key={i} className="rounded-md border border-white/10 bg-white/[0.03] p-2">
                <div className="flex items-start gap-2">
                  <code className="flex-1 break-all font-mono text-[11px] text-emerald-300">{c.selector}</code>
                  <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-bold ${confTone}`}>
                    {pct}%
                  </span>
                  <button
                    type="button"
                    onClick={() => onApply(c.selector)}
                    className="shrink-0 rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-300 hover:bg-cyan-500/20"
                  >
                    Use this
                  </button>
                </div>
                <p className="mt-1 text-[10px] text-slate-400">{c.rationale}</p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
