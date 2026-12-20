import { ItemProject } from "@/components/Projects";
import Icon from "./navbar/Icon";
import { Glyph, RunStatus } from "./run-history/presentation";
import "./execution-detail.css";
import { can } from "@/lib/permissions";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { motion } from "framer-motion";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { fadeUp, staggerContainer } from "@/lib/motion";
import { flowSourceClass } from "@/lib/source-style";
import { runFlowConfig, RunFlowDialog } from "./flow-detail/RunFlowDialog";
import type { PrivateLocationSummary, RunSummary } from "@/lib/types";
import { StepEditor } from "./flow-detail/StepEditor";
import { StepReviewPanel } from "./flow-detail/StepReviewPanel";
import type { FlowStep as RunnerFlowStep } from "@/lib/runner/types";
import { useAuth } from "@/lib/auth";
import { NativeStepSummary, defaultMobileStep } from "./flow-detail/NativeStepEditor";

// rrweb-player + the snapshot bundle aren't cheap; only load on tab switch.
const FlowReplayTab = lazy(() => import("./FlowReplayTab"));
const FlowCoachTab = lazy(() => import("./FlowCoachTab"));
const FlowCompositionTab = lazy(() => import("./FlowCompositionTab"));
const DefinitionHistory = lazy(() => import("./DefinitionHistory"));
const GenerateTestCasesDialog = lazy(() => import("./GenerateTestCasesDialog"));
const AutomationExportDialog = lazy(() => import("./automation/AutomationExportDialog"));

export type FlowStep = RunnerFlowStep;

export type FlowDetail = {
  projectId?: string | null;
  id: string;
  name: string;
  source: string;
  stepCount: number;
  steps: FlowStep[];
  createdAt: string;
  updatedAt: string;
  healedMap?: Record<string, string>;
  setupSteps: FlowStep[];
  teardownSteps: FlowStep[];
  fragmentIds: string[];
  dependencies: string[];
  networkMocks: Array<Record<string, unknown>>;
  externalTestKey?: string | null;
};

interface FlowDetailClientProps {
  flow: FlowDetail;
  locations: PrivateLocationSummary[];
  runs: RunSummary[];
}

const ACTION_COLORS: Record<string, string> = {
  click: "bg-cyan-500/10 text-cyan-300 border border-cyan-500/20",
  input: "bg-emerald-500/10 text-emerald-300 border border-emerald-500/20",
  navigate: "bg-purple-500/10 text-purple-300 border border-purple-500/20",
  keypress: "bg-amber-500/10 text-amber-300 border border-amber-500/20",
  select: "bg-blue-500/10 text-blue-300 border border-blue-500/20",
  assert: "bg-violet-500/10 text-violet-300 border border-violet-500/20",
  wait: "bg-slate-500/10 text-slate-300 border border-slate-500/20",
  api: "bg-sky-500/10 text-sky-300 border border-sky-500/20",
  mobile: "bg-cyan-400/10 text-cyan-200 border border-cyan-400/25",
};

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function actionColor(action: string) {
  return ACTION_COLORS[action] || "bg-white/5 text-slate-300 border border-white/10";
}

/**
 * Imported flows store the source file in the name as " (path/to/file)".
 * Strip it from the displayed title and surface it as a separate metadata pill.
 */
function splitNameAndFile(rawName: string): { title: string; file: string | null } {
  const match = rawName.match(/^(.+?)\s*\((.+)\)\s*$/);
  if (!match) return { title: rawName, file: null };
  const [, title, file] = match;
  // Heuristic: only treat the parenthetical as a file path if it looks like one
  if (/[\\/]/.test(file) || /\.(spec|test)\.(ts|js|tsx|jsx|mjs|cjs)$/.test(file)) {
    return { title: title.trim(), file: file.trim() };
  }
  return { title: rawName, file: null };
}

function shortenFilePath(file: string): string {
  // Show the last two segments to keep it scannable, e.g. "tests/example.spec.ts"
  const parts = file.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return parts.join("/");
  return parts.slice(-2).join("/");
}

export default function FlowDetailClient({ flow, locations, runs }: FlowDetailClientProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const editable = can(user?.activeWorkspace, "flows:write");
  const canRun = can(user?.activeWorkspace, "runs:execute");
  const canCreateCases = can(user?.activeWorkspace, "cases:write");
  const runConfig = runFlowConfig(flow);

  const [showRunDialog, setShowRunDialog] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"steps" | "composition" | "replay" | "coach" | "history">("steps");

  // Step editor state. `editing` toggles the Steps tab between read-only
  // and editable. The draft lives inside an undo history so every edit is
  // reversible; `historyIndex` is the cursor — past entries are everything
  // before it, future entries are everything after. `dragIndex` powers
  // drag-to-reorder via the native HTML5 DnD API (no extra dependency).
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState<FlowStep[][]>([flow.steps]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const draftSteps = history[historyIndex] ?? [];
  const canUndo = historyIndex > 0;
  const canRedo = historyIndex < history.length - 1;

  // Re-seed the draft when the underlying flow prop changes (after a save
  // round-trip, query invalidation pushes new data through). Without this,
  // the editor would silently keep showing the pre-save snapshot. Skip
  // while editing to avoid clobbering in-flight changes.
  useEffect(() => {
    if (!editing) {
      setHistory([flow.steps]);
      setHistoryIndex(0);
    }
  }, [flow.steps, editing]);

  // Keyboard shortcuts: Ctrl/Cmd+Z = undo, Shift+Ctrl/Cmd+Z = redo. Only
  // active in edit mode and when the user isn't in a text input (otherwise
  // the browser's native field-undo wins, which is what they want).
  useEffect(() => {
    if (!editing) return;
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      const meta = e.ctrlKey || e.metaKey;
      if (!meta || e.key.toLowerCase() !== "z") return;
      e.preventDefault();
      if (e.shiftKey) {
        setHistoryIndex((i) => Math.min(i + 1, history.length - 1));
      } else {
        setHistoryIndex((i) => Math.max(i - 1, 0));
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [editing, history.length]);

  /**
   * Push a new draft snapshot, dropping any redo history past the cursor
   * (standard linear-undo semantics — branching after redo loses the
   * branch). Bounded at 50 entries so a long editing session can't pin
   * tens of MB of step JSON in memory.
   */
  function applyDraft(updater: (prev: FlowStep[]) => FlowStep[]) {
    setHistory((h) => {
      const truncated = h.slice(0, historyIndex + 1);
      const next = updater(truncated[truncated.length - 1] ?? []);
      const appended = [...truncated, next];
      const trimmed = appended.length > 50 ? appended.slice(appended.length - 50) : appended;
      setHistoryIndex(trimmed.length - 1);
      return trimmed;
    });
  }

  function undo() {
    if (canUndo) setHistoryIndex(historyIndex - 1);
  }
  function redo() {
    if (canRedo) setHistoryIndex(historyIndex + 1);
  }

  const saveStepsMutation = useMutation({
    mutationFn: async (steps: FlowStep[]) => {
      const res = await fetch(`/api/flows/${flow.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ steps }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["flows"] });
      setEditing(false);
      setSaveError(null);
    },
    onError: (err) => {
      setSaveError(err instanceof Error ? err.message : "Save failed");
    },
  });

  function startEditing() {
    setHistory([flow.steps]);
    setHistoryIndex(0);
    setSaveError(null);
    setEditing(true);
  }

  function cancelEditing() {
    setHistory([flow.steps]);
    setHistoryIndex(0);
    setSaveError(null);
    setEditing(false);
  }

  function updateStep(index: number, patch: Partial<FlowStep>) {
    applyDraft((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  function deleteStep(index: number) {
    applyDraft((prev) => prev.filter((_, i) => i !== index));
  }

  function draftAssertion(selector: string) {
    if (!editable || saveStepsMutation.isPending) return;
    const check: FlowStep = {
      id: crypto.randomUUID(), action: "assert", assertion_type: "visible", selector,
      tag_name: "", timestamp: Date.now(), url: "", source: "manual",
    };
    if (editing) {
      applyDraft(prev => [...prev, check]);
    } else {
      setHistory([flow.steps, [...flow.steps, check]]);
      setHistoryIndex(1);
      setSaveError(null);
      setEditing(true);
    }
    const index = (editing ? draftSteps : flow.steps).length;
    requestAnimationFrame(() => document.getElementById("review-step-" + index)?.focus());
  }

  function addStepAt(index: number, kind?: "browser" | "native") {
    // New steps default to a click since that's the most common authored
    // action. The user can flip the action immediately via the select.
    const newStep: FlowStep = {
      id: `step_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      action: kind === "native" ? "mobile" : "click",
      ...(kind === "native" ? { mobile: defaultMobileStep() } : {}),
      selector: "",
      value: "",
      tag_name: "",
      timestamp: Date.now(),
      url: "",
      source: "manual",
    };
    applyDraft((prev) => {
      const next = [...prev];
      next.splice(index, 0, newStep);
      return next;
    });
  }

  function duplicateStep(index: number) {
    applyDraft((prev) => {
      const source = prev[index];
      if (!source) return prev;
      const copy: FlowStep = {
        ...source,
        id: `step_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
        source: "manual",
      };
      const next = [...prev];
      next.splice(index + 1, 0, copy);
      return next;
    });
  }

  function moveStep(from: number, to: number) {
    if (from === to || from < 0 || to < 0) return;
    applyDraft((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  const [editingName, setEditingName] = useState(false);
  const [name, setName] = useState(flow.name);
  const { title: displayTitle, file: sourceFile } = splitNameAndFile(flow.name);

  const totalRuns = runs.length;
  const passedRuns = runs.filter((r) => r.status === "passed").length;
  const failedRuns = runs.filter((r) => r.status === "failed" || r.status === "error").length;
  const outcomes = passedRuns + failedRuns;
  const passRate = outcomes ? Math.round((passedRuns / outcomes) * 100) : null;
  const completedRuns = runs.filter((r) => r.duration != null);
  const avgDurationMs =
    completedRuns.length > 0
      ? Math.round(completedRuns.reduce((acc, r) => acc + (r.duration ?? 0), 0) / completedRuns.length)
      : null;
  const lastRun = runs[0];

  const renameMutation = useMutation({
    mutationFn: async (newName: string) => {
      const res = await fetch(`/api/flows/${flow.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["flows"] });
      setEditingName(false);
    },
  });

  function commitName() {
    const trimmed = name.trim();
    if (!trimmed || trimmed === flow.name) {
      setName(flow.name);
      setEditingName(false);
      return;
    }
    renameMutation.mutate(trimmed);
  }

  return (
    <motion.div
      variants={staggerContainer}
      initial="hidden"
      animate="show"
      className="execution-detail"
    >
      {/* Header */}
      <motion.header variants={fadeUp}>
        <Link to="/dashboard/flows" className="ed-back">← All tests</Link>
        <div className="ed-head">
          <div className="ed-title">
            {editable && editingName ? (
              <input
                autoFocus
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onBlur={commitName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitName();
                  if (e.key === "Escape") {
                    setName(flow.name);
                    setEditingName(false);
                  }
                }}
                aria-label="Flow name"
                className="w-full rounded-lg border border-cyan-500/40 bg-obsidian/60 px-3 py-2 font-display text-3xl font-bold text-white outline-none sm:text-4xl"
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditingName(true)}
                disabled={!editable}
                className="group block max-w-full text-left disabled:cursor-default"
                title={sourceFile ? `${displayTitle}\n${sourceFile}` : editable ? "Click to rename" : undefined}
              >
                <h1 className="font-display">
                  {displayTitle}
                </h1>
              </button>
            )}
            <div className="ed-meta">
              <ItemProject kind="flowIds" item={flow} />
              <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest ${flowSourceClass(flow.source)}`}>
                {flow.source}
              </span>
              {sourceFile && (
                <span
                  title={sourceFile}
                  className="rounded-md bg-white/5 border border-white/10 px-2 py-0.5 font-mono text-[11px] text-slate-400 max-w-[280px] truncate"
                >
                  {shortenFilePath(sourceFile)}
                </span>
              )}
              <span>{flow.steps.length} {flow.steps.length === 1 ? "step" : "steps"}</span>
              <span>·</span>
              <span>Created {new Date(flow.createdAt).toLocaleDateString()}</span>
              {flow.updatedAt !== flow.createdAt && (
                <>
                  <span>·</span>
                  <span>Updated {timeAgo(flow.updatedAt)}</span>
                </>
              )}
            </div>
          </div>
          <div className="ed-actions">
            <a href={`/dashboard/testing-lab?area=investigate&tool=debug&flowId=${flow.id}`}>Debug journey</a>
            <button type="button" onClick={() => setExportOpen(true)}>
              <Glyph name="external" /> Export automation
            </button>
            <button type="button" onClick={() => setGenerateOpen(true)} disabled={!canCreateCases}
              title="Generate test cases for this flow with AI, grounded in its steps and run history">
              <Icon name="ai" /> Generate test cases
            </button>
            <button type="button" onClick={() => setShowRunDialog(true)}
              disabled={!canRun || !!flow.externalTestKey} className="ed-primary"
              title={flow.externalTestKey ? "This test runs externally. Upload a fresh result in Settings → Reporters." : undefined}>
              <Icon name="run" /> Run flow
            </button>
            {flow.externalTestKey && <p className="basis-full text-xs leading-5 text-amber-200">This test runs in your external framework.{editable && canRun && <> <a href="/dashboard/settings?tab=reporters" className="underline">Upload its results in Settings → Reporters</a>.</>}</p>}
          </div>
        </div>
      </motion.header>

      <motion.section variants={fadeUp} aria-label="Recent performance" className="ed-performance">
        <div>
          <span>{totalRuns ? `Last ${totalRuns} ${totalRuns === 1 ? "run" : "runs"}` : "Run history"}</span>
          <div className="ed-results">
            {runs.length ? runs.slice().reverse().map(run =>
              <Link key={run.id} to="/dashboard/runs/$id" params={{ id: run.id }}
                aria-label={`${run.status} run, ${new Date(run.createdAt).toLocaleString()}`}
                data-status={run.status} title={`${run.status} · ${new Date(run.createdAt).toLocaleString()}`}>
                <span/>
              </Link>
            ) : <strong>No runs yet</strong>}
          </div>
        </div>
        <div>
          <span>Pass rate</span><strong>{passRate == null ? "—" : passRate + "%"}</strong>
          {outcomes > 0 && <small>{passedRuns} passed · {failedRuns} failed</small>}
        </div>
        <div><span>Avg duration</span><strong>{avgDurationMs == null ? "—" : (avgDurationMs / 1000).toFixed(1) + "s"}</strong></div>
        <div><span>Last run</span><strong>{lastRun ? timeAgo(lastRun.createdAt) : "—"}</strong></div>
      </motion.section>

      <div className="ed-layout" data-side={!editing && activeTab === "steps" && !!(runs.length || locations.length)}>
        <motion.article variants={fadeUp} className="ed-panel">
          <div className="ed-toolbar">
            <div className="ed-tabs">
              {(["steps", "composition", "replay", "coach", "history"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={activeTab === tab}
                  onClick={() => setActiveTab(tab)}
                  className={`relative px-3 pb-3 text-sm font-semibold transition-colors ${
                    activeTab === tab ? "text-white" : "text-slate-400 hover:text-white"
                  }`}
                >
                  {tab === "steps" ? "Steps" : tab === "composition" ? "Composition" : tab === "replay" ? "Replay" : tab === "history" ? "History" : "✦ Coach"}
                </button>
              ))}
            </div>
            <div className="ed-edit">
              {activeTab === "steps" && !editing && (
                <button
                  type="button"
                  onClick={startEditing}
                  disabled={!editable}
                  className="rounded-md border border-white/10 bg-white/5 px-3 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/10"
                >
                  Edit
                </button>
              )}
              {activeTab === "steps" && editing && (
                <>
                  <button
                    type="button"
                    onClick={undo}
                    disabled={!canUndo || saveStepsMutation.isPending}
                    title="Undo (Ctrl+Z)"
                    aria-label="Undo"
                    className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed"
                  >
                    ↶ Undo
                  </button>
                  <button
                    type="button"
                    onClick={redo}
                    disabled={!canRedo || saveStepsMutation.isPending}
                    title="Redo (Shift+Ctrl+Z)"
                    aria-label="Redo"
                    className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed"
                  >
                    ↷ Redo
                  </button>
                  <button
                    type="button"
                    onClick={cancelEditing}
                    disabled={saveStepsMutation.isPending}
                    className="rounded-md border border-white/10 bg-white/5 px-3 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/10 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => saveStepsMutation.mutate(draftSteps)}
                    disabled={!editable || saveStepsMutation.isPending}
                    className="rounded-md bg-cyan-500 px-3 py-1 text-[11px] font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
                  >
                    {saveStepsMutation.isPending ? "Saving…" : "Save"}
                  </button>
                </>
              )}
              <span className="text-[11px] font-medium text-slate-500">
                {(editing ? draftSteps : flow.steps).length} step
                {(editing ? draftSteps : flow.steps).length === 1 ? "" : "s"}
              </span>
            </div>
          </div>
          {activeTab === "steps" && user?.activeWorkspace && !runConfig.nativeRequired && !flow.externalTestKey && (
            <StepReviewPanel key={flow.id} workspaceId={user.activeWorkspace.id} steps={editing ? draftSteps : flow.steps}
              onAssertion={editable && !saveStepsMutation.isPending ? draftAssertion : undefined} />
          )}
          {activeTab === "history" ? (<Suspense fallback={<p className="p-6 text-sm text-slate-400">Loading history…</p>}><DefinitionHistory entityType="flow" entityId={flow.id} /></Suspense>) : activeTab === "composition" ? (
            <Suspense fallback={<p className="p-6 text-sm text-slate-400">Loading composition…</p>}>
              <fieldset disabled={!editable} className="min-w-0">
              <FlowCompositionTab
                flowId={flow.id}
                setupSteps={flow.setupSteps}
                teardownSteps={flow.teardownSteps}
                fragmentIds={flow.fragmentIds}
                dependencies={flow.dependencies}
                networkMocks={flow.networkMocks}
              />
              </fieldset>
            </Suspense>
          ) : activeTab === "replay" ? (
            <div className="p-6">
              <Suspense fallback={<p className="text-sm text-slate-400">Loading replay…</p>}>
                <FlowReplayTab flowId={flow.id} steps={flow.steps} />
              </Suspense>
            </div>
          ) : activeTab === "coach" ? (
            <div className="p-6">
              <Suspense fallback={<p className="text-sm text-slate-400">Loading coach…</p>}>
                <fieldset disabled={!editable} className="min-w-0"><FlowCoachTab flowId={flow.id} flowName={flow.name} /></fieldset>
              </Suspense>
            </div>
          ) : editing ? (
            <StepEditor
              steps={draftSteps}
              flowId={flow.id}
              recordedUrl={runConfig.recordedUrl}
              dragIndex={dragIndex}
              onDragIndex={setDragIndex}
              onUpdate={updateStep}
              onDelete={deleteStep}
              onAdd={addStepAt}
              onDuplicate={duplicateStep}
              onMove={moveStep}
              onImport={(imported) => applyDraft((previous) => [...previous, ...imported])}
              error={saveError}
            />
          ) : (
            <>
          <ol className="ed-steps">
            {flow.steps.map((step, i) => {
              const healed = flow.healedMap?.[step.id];
              return (
                <li key={step.id || i} id={"review-step-" + i} tabIndex={-1} className="scroll-mt-20 px-6 py-4 focus:bg-cyan-300/5 focus:outline-cyan-300">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white/5 text-[11px] font-bold text-slate-400">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-1.5">
                        <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ${actionColor(step.action)}`}>
                          {step.action}
                        </span>
                        {step.action === "assert" && (
                          <span className="text-xs font-medium text-violet-200">
                            {step.assertion_type === "url" ? "URL contains" : (step.assertion_type ?? "exists").replaceAll("_", " ")}
                          </span>
                        )}
                        {step.tag_name && step.tag_name !== "body" && (
                          <span className="font-mono text-[10px] text-slate-500">
                            &lt;{step.tag_name}&gt;
                          </span>
                        )}
                      </div>
                      <code className="block break-all font-mono text-xs text-slate-300">
                        {step.selector}
                      </code>
                      {step.action === "mobile" && step.mobile && <NativeStepSummary mobile={step.mobile} />}
                      {step.value && (
                        <div className="mt-1.5 flex items-center gap-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Value</span>
                          <code className="break-all font-mono text-xs text-emerald-300">
                            {step.value}
                          </code>
                        </div>
                      )}
                      {step.text_content && (
                        <p className="mt-1 truncate text-[11px] italic text-slate-500">
                          &ldquo;{step.text_content}&rdquo;
                        </p>
                      )}
                      {healed && (
                        <p className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-indigo-500/20 bg-indigo-500/10 px-2 py-1 text-[10px] font-medium text-indigo-300">
                          <span>Healed</span>
                          <span className="font-mono text-indigo-400/70">was {healed}</span>
                        </p>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
            </>
          )}
        </motion.article>
        {!!(runs.length || locations.length) && (
          <motion.div variants={fadeUp} className="ed-side">
            {runs.length > 0 && <section className="ed-panel">
              <header>
                <h2>Recent runs</h2>
                <Link to="/dashboard/runs" search={{ flowId: flow.id, days: "all" }}>View all <Glyph name="right" /></Link>
              </header>
              <ul>{runs.slice(0,5).map(run=>
                <li key={run.id}>
                  <Link to="/dashboard/runs/$id" params={{ id:run.id }} className="ed-recent">
                    <RunStatus status={run.status}/>
                    <span>{run.duration != null ? (run.duration / 1000).toFixed(1) + "s" : ""}</span>
                    <time dateTime={run.createdAt} title={new Date(run.createdAt).toLocaleString()}>{timeAgo(run.createdAt)}</time>
                    <span className="ed-target" title={run.targetUrl}>{run.environment} · {run.targetUrl}</span>
                  </Link>
                </li>)}</ul>
            </section>}
            {locations.length > 0 && <section className="ed-panel">
              <header><h2>Available locations</h2><Link to="/dashboard/locations">Locations <Glyph name="right"/></Link></header>
              <ul>{locations.map(loc=><li key={loc.id} className="ed-location">
                <span>{loc.name}</span><span data-status={loc.active && loc.status === "online" ? "passed" : "offline"}>
                  {loc.active && loc.status === "online" ? "Online" : "Offline"}</span>
              </li>)}</ul>
            </section>}
          </motion.div>
        )}
      </div>

      {canRun && !flow.externalTestKey && (
        <RunFlowDialog
          key={flow.id}
          flow={runConfig}
          locations={locations}
          open={showRunDialog}
          onClose={() => setShowRunDialog(false)}
        />
      )}

      {exportOpen && <Suspense fallback={null}><AutomationExportDialog flowId={flow.id} flowName={flow.name} editable={editable} onClose={() => setExportOpen(false)} /></Suspense>}

      {canCreateCases && generateOpen && (
        <Suspense fallback={null}>
          <GenerateTestCasesDialog
            flowId={flow.id}
            flowName={flow.name}
            onClose={() => setGenerateOpen(false)}
            onSaved={() => {
              setGenerateOpen(false);
              navigate({ to: "/dashboard/test-cases" });
            }}
          />
        </Suspense>
      )}
    </motion.div>
  );
}
