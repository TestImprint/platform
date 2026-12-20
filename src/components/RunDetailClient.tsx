import Icon from "./navbar/Icon";
import { Glyph, RunStatus } from "./run-history/presentation";
import "./execution-detail.css";
import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { MobileRunEvidence } from "./run-detail/MobileRunEvidence";
import type { FrozenMobileTarget } from "@/lib/mobile/types";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { motion } from "framer-motion";
import { fadeUp, staggerContainer } from "@/lib/motion";
import { ApiResultPanel } from "./run-detail/ApiResultPanel";
import { SnapshotEvidencePanel } from "./run-detail/SnapshotEvidencePanel";
import { SecurityEvidence } from "./run-detail/SecurityEvidence";
const SnapshotExplorer = lazy(() => import("./run-detail/SnapshotExplorer"));
import {
  AnalysisCard,
  ShareDialog,
  VisualCompareDialog,
  VisualDiffBadge,
} from "./run-detail/RunDetailPanels";
import AdvancedResultPanel from "./run-detail/AdvancedResultPanel";
import ExternalReportEvidence from "./automation/ExternalReportEvidence";

export type StepResult = {
  id: string;
  stepIndex: number;
  action: string;
  selector: string;
  status: string;
  healedSelector: string | null;
  errorMessage: string | null;
  screenshot: string | null;
  // Visual-diff fields. screenshotPath/diffPath are server-side relative
  // paths; the UI fetches them via /api/runs/:id/steps/:index/image. Null
  // when capture failed or the step ran before this feature shipped.
  screenshotPath: string | null;
  diffPixels: number | null;
  diffPercent: number | null;
  diffPath: string | null;
  duration: number | null;
  apiResult?: string | null;
  advancedResult?: string | null;
};

type HealSuggestion = {
  id: string;
  stepIndex: number;
  originalSelector: string;
  suggestedSelector: string;
  confidence: number;
  reasoning: string;
  status: string;
};

type RunAnalysis = {
  id: string;
  category: string;
  summary: string;
  evidence: string;
  suggestedAction: string;
  confidence: number;
  model: string;
  createdAt: string;
};

type QualityVerdict = {
  status: "pending" | "passed" | "failed";
  terminal: boolean;
  effectiveRunId: string;
  reasons: string[];
  attempts: number;
  quarantined: boolean;
};

const QUALITY_REASONS: Record<string, string> = {
  execution_pending: "Waiting for execution or a retry to finish.",
  quality_finalizing: "Collecting final quality results.",
  visual_review_pending: "Visual changes need approval in the Quality Center.",
  visual_rejected: "Visual changes were rejected.",
  execution_failed: "The final execution attempt did not pass.",
  execution_skipped: "The test was skipped and provides no passing release evidence.",
  execution_error: "Execution could not be completed reliably.",
  performance_unavailable: "Required performance measurements are unavailable.",
  performance_budget_failed: "Performance exceeded the configured budget.",
  accessibility_unavailable: "The required accessibility scan could not be completed.",
  accessibility_violations: "The accessibility scan found violations.",
  security_policy_failed: "The final attempt failed the security policy.",
  security_unavailable: "The final attempt lacks required security evidence.",
};

type RunDetail = {
  id: string;
  attempt?: number;
  status: string;
  executionDefinition?: string | null;
  importMetadata?: string | null;
  mobileTarget?: string | null;
  mobileResult?: string | null;
  deviceConfig?: string;
  deviceProfileId?: string | null;
  environmentId?: string | null;
  parameters?: string;
  targetUrl: string;
  environment: string;
  browser: string;
  executionMode: string;
  privateLocationId: string | null;
  privateLocation?: { name: string } | null;
  duration: number | null;
  flowId?: string;
  flowName: string;
  flowSource: string;
  suiteName: string | null;
  flow?: { id?: string; name: string; source: string; stepCount: number };
  suite?: { name: string } | null;
  createdAt: string;
  finishedAt: string | null;
  stepResults: StepResult[];
  healSuggestions: HealSuggestion[];
  analysis?: RunAnalysis | null;
  qualityVerdict?: QualityVerdict | null;
  metrics?: string;
};

type Props = { run: RunDetail };

const STATUS_COLORS: Record<string, string> = {
  passed: "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20",
  failed: "bg-rose-500/10 text-rose-400 border border-rose-500/20",
  healed: "bg-indigo-500/10 text-indigo-400 border border-indigo-500/20",
  running: "bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 animate-pulse",
  pending: "bg-white/5 text-slate-400 border border-white/10",
  skipped: "bg-white/5 text-slate-400 border border-white/10",
  error: "bg-rose-500/10 text-rose-400 border border-rose-500/20",
  approved: "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20",
  rejected: "bg-rose-500/10 text-rose-400 border border-rose-500/20",
};

function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export default function RunDetailClient({ run: initial }: Props) {
  const { user } = useAuth();
  const canEditFlow = can(user?.activeWorkspace, "flows:write");
  const canRun = can(user?.activeWorkspace, "runs:execute");
  const canReview = can(user?.activeWorkspace, "runs:review");
  const canShare = can(user?.activeWorkspace, "runs:share");
  const navigate = useNavigate();
  const [run, setRun] = useState<RunDetail>(() => ({
    ...initial,
    executionMode: initial.executionMode || "cloud",
    privateLocationId: initial.privateLocationId || null,
    privateLocation: initial.privateLocation || null,
    flowName: initial.flowName || initial.flow?.name || "Unknown Flow",
    flowSource: initial.flowSource || initial.flow?.source || "web",
    suiteName: initial.suiteName || initial.suite?.name || null,
    stepResults: initial.stepResults || [],
    healSuggestions: initial.healSuggestions || [],
  }));
  const [healActionPending, setHealActionPending] = useState<string | null>(null);
  const [reRunning, setReRunning] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [visualCompareStep, setVisualCompareStep] = useState<StepResult | null>(null);

  async function analyzeFailure() {
    setAnalyzing(true);
    setAnalyzeError(null);
    try {
      const res = await fetch(`/api/runs/${run.id}/analyze`, { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const analysis = (await res.json()) as RunAnalysis;
      setRun((prev) => ({ ...prev, analysis }));
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : "Failed to analyze");
    } finally {
      setAnalyzing(false);
    }
  }

  // Poll for updates if running/pending. When the run flips to a failure
  // state, keep polling for a short follow-up window so the auto-triage
  // analysis (kicked off by the runner after status update) shows up
  // without a manual refresh.
  useEffect(() => {
    const isLive = run.status === "running" || run.status === "pending" || !run.qualityVerdict?.terminal;
    const awaitingAnalysis = run.status === "failed" && !run.analysis;
    if (!isLive && !awaitingAnalysis) return;

    const startedAt = Date.now();
    const ANALYSIS_WAIT_MS = 30_000;

    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/runs/${run.id}`);
        if (res.ok) {
          const data = (await res.json()) as Partial<RunDetail>;
          setRun((previous) => ({
            ...previous,
            ...data,
            flowName: data.flowName || data.flow?.name || previous.flowName,
            flowSource: data.flowSource || data.flow?.source || previous.flowSource,
            suiteName: data.suiteName || data.suite?.name || previous.suiteName,
            executionMode: data.executionMode || previous.executionMode,
            privateLocationId: data.privateLocationId ?? previous.privateLocationId,
            privateLocation: data.privateLocation ?? previous.privateLocation,
            stepResults: data.stepResults ?? previous.stepResults,
            healSuggestions: data.healSuggestions ?? previous.healSuggestions,
            analysis: data.analysis ?? previous.analysis,
          }));
          const stillLive = data.status === "running" || data.status === "pending" || !data.qualityVerdict?.terminal;
          const stillWaitingForAnalysis =
            data.status === "failed" &&
            !data.analysis &&
            Date.now() - startedAt < ANALYSIS_WAIT_MS;
          if (!stillLive && !stillWaitingForAnalysis) {
            clearInterval(interval);
          }
        }
      } catch {}
    }, 2000);
    return () => clearInterval(interval);
  }, [run.id, run.status, run.analysis, run.qualityVerdict?.terminal]);

  const stepResults = run.stepResults || [];
  const healSuggestions = useMemo(
    () => run.healSuggestions || [],
    [run.healSuggestions],
  );
  const totalSteps = useMemo(() => {
    try {
      const frozen = run.executionDefinition ? JSON.parse(run.executionDefinition) : null;
      if (Array.isArray(frozen?.steps)) return frozen.steps.length;
    } catch { /* Legacy evidence can fall back to its recorded count. */ }
    return run.flow?.stepCount ?? stepResults.length;
  }, [run.executionDefinition, run.flow?.stepCount, stepResults.length]);

  const passedCount = stepResults.filter((s) => s.status === "passed" || s.status === "healed").length;
  const failedSteps = stepResults.filter((s) => s.status === "failed" || s.status === "error");
  const completedCount = stepResults.filter((s) => s.status !== "pending").length;
  const isRunning = run.status === "running" || run.status === "pending";
  const isPrivate = run.executionMode === "private";
  const isExternal = run.executionMode === "external";
  const mobileTarget = useMemo<FrozenMobileTarget | null>(() => {
    try { return run.mobileTarget ? JSON.parse(run.mobileTarget) : null; } catch { return null; }
  }, [run.mobileTarget]);
  const locationName =
    run.privateLocation?.name || (run.privateLocationId ? "Private Location" : null);

  // Map heal suggestions by stepIndex for inline display
  const suggestionsByStep = useMemo(() => {
    const map = new Map<number, HealSuggestion[]>();
    for (const hs of healSuggestions) {
      if (!map.has(hs.stepIndex)) map.set(hs.stepIndex, []);
      map.get(hs.stepIndex)!.push(hs);
    }
    return map;
  }, [healSuggestions]);

  const firstFailure = failedSteps[0];

  async function reviewHeal(suggestionId: string, action: "approve" | "reject") {
    setHealActionPending(suggestionId);
    try {
      const res = await fetch(`/api/healing/${suggestionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        const updated = await res.json();
        setRun((prev) => ({
          ...prev,
          healSuggestions: prev.healSuggestions.map((h) =>
            h.id === suggestionId ? { ...h, status: updated.status } : h,
          ),
        }));
      }
    } finally {
      setHealActionPending(null);
    }
  }

  async function reRun() {
    const flowId = run.flowId || run.flow?.id;
    if (!flowId) return;
    setReRunning(true);
    setRerunError(null);
    try {
      let parameters: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(run.parameters || "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) parameters = parsed as Record<string, unknown>;
      } catch { /* Legacy runs may not contain parameters. */ }
      for (const key of ["githubApp", "__githubChecks", "githubDeliveryId", "githubDispatchRecovered", "__testPlanExecutionId"]) delete parameters[key];
      const mobile = run.mobileTarget ? JSON.parse(run.mobileTarget) as FrozenMobileTarget : null;
      const res = await fetch(`/api/flows/${flowId}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetUrl: run.targetUrl,
          environmentId: run.environmentId || undefined,
          deviceProfileId: run.deviceProfileId || undefined,
          parameters,
          ...(mobile ? { mobileDeviceId: mobile.deviceId, mobileMode: mobile.mode, appBuildId: mobile.appBuildId, mobileOptions: mobile.options } : {}),
          environment: run.environment,
          browser: run.browser,
          locationId: run.privateLocationId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Unable to start another run.");
      navigate({ to: "/dashboard/runs/$id", params: { id: data.id } });
    } catch (error) {
      setRerunError(error instanceof Error ? error.message : "Unable to start another run.");
    } finally {
      setReRunning(false);
    }
  }

  const progressPct = totalSteps > 0 ? Math.round((completedCount / totalSteps) * 100) : 0;

  return (
    <>
        <motion.div
          className="execution-detail ed-run"
          variants={staggerContainer}
          initial="hidden"
          animate="show"
        >
          <motion.header variants={fadeUp}>
            <div className="ed-breadcrumb">
              <Link to="/dashboard/runs" className="ed-back">← All runs</Link>
              <span className="font-mono" title={run.id}>#{run.id.slice(-8)}</span>
              <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString()}</time>
            </div>
            <div className="ed-head">
              <div className="ed-title"><h1 className="font-display">{run.flowName}</h1></div>
              <div className="ed-actions">
                {isExternal && canRun && canEditFlow && <a href="/dashboard/settings?tab=reporters">Upload new results</a>}
                <a href={`/dashboard/testing-lab?area=investigate&runId=${run.id}&tool=workbench`}><Glyph name="search"/>Investigate</a>
                <button type="button" onClick={() => setShareOpen(true)} disabled={!canShare}>
                  <Icon name="external" /> Share
                </button>
                <button type="button" onClick={reRun} disabled={!canRun || reRunning || isRunning || isExternal}
                  title={isExternal ? "Upload a fresh result from the external framework." : undefined} className="ed-primary">
                  <Icon name="refresh" />{reRunning ? "Starting…" : "Re-run"}
                </button>
              </div>
            </div>
            {rerunError && <p role="alert" className="mt-4 text-sm text-rose-300">{rerunError}</p>}
            <div className="ed-run-meta">
              <RunStatus status={run.status}/>
              <span><Glyph name="pending" circle/>{formatDuration(run.duration)}</span>
              {totalSteps > 0 && !isRunning && <span>{passedCount}/{totalSteps} passed</span>}
              <span><Icon name="browser"/>{run.environment} · {mobileTarget?.mode === "native" ? "Native app" : mobileTarget?.browserName || run.browser}</span>
              <span><Glyph name={isExternal ? "external" : isPrivate ? "private" : "cloud"}/>
                {isExternal ? "External results" : isPrivate ? "Private Runner" : "Cloud Runner"}
              </span>
              {locationName && <span>Location: {locationName}</span>}
              {run.suiteName && <span><Icon name="suite"/>{run.suiteName}</span>}
            </div>
            <p className="ed-run-target">Target: <a href={run.targetUrl} target="_blank" rel="noreferrer">{run.targetUrl}</a></p>
          </motion.header>

          <section aria-label="Run verdict and attempt" className="ed-verdict" data-status={run.qualityVerdict?.status}>
            <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div role="status" aria-live="polite" className="flex items-center gap-2"><span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${run.qualityVerdict?.status === "passed" ? "bg-emerald-300" : run.qualityVerdict?.status === "failed" ? "bg-rose-300" : "bg-amber-300"}`} /><p className="text-sm font-semibold text-white">Release gate: {run.qualityVerdict?.status || "unavailable"}</p></div>
                <span className="border-l border-[#515762] pl-4 text-xs text-slate-200">Attempt <strong className="font-mono font-medium">{run.attempt ?? 1}</strong>{run.qualityVerdict && <> of {run.qualityVerdict.attempts}</>} <span className="mx-1 text-slate-500">·</span> <span className="capitalize">{run.status}</span></span>
                {run.qualityVerdict?.quarantined && <span className="text-xs font-medium text-amber-200">Quarantined</span>}
              </div>
              {run.qualityVerdict && run.qualityVerdict.effectiveRunId !== run.id && <button type="button" onClick={() => navigate({ to: "/dashboard/runs/$id", params: { id: run.qualityVerdict!.effectiveRunId } })} className="rounded-md border border-cyan-300/40 bg-[#35454e] px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-[#41545f] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">View final retry evidence</button>}
            </div>
            {!!run.qualityVerdict?.reasons.length && <details className="mt-2 text-xs text-slate-300"><summary className="cursor-pointer leading-5">{QUALITY_REASONS[run.qualityVerdict.reasons[0]] || "A required quality check needs attention."}{run.qualityVerdict.reasons.length > 1 ? ` +${run.qualityVerdict.reasons.length - 1} more` : ""}</summary><ul className="mt-2 space-y-1 border-t border-[#454c57] pt-2 leading-6">{run.qualityVerdict.reasons.map((reason) => <li key={reason}>{QUALITY_REASONS[reason] || "A required quality check needs attention."}</li>)}</ul></details>}
          </section>

          <SecurityEvidence metrics={run.metrics} missing={run.qualityVerdict?.effectiveRunId === run.id && run.qualityVerdict.reasons.includes("security_unavailable")} />
          <Suspense fallback={<p className="mt-5 rounded-xl border border-[#454a53] bg-[#23272e] p-6 text-sm text-slate-300">Loading execution inspector…</p>}><SnapshotExplorer runId={run.id} live={isRunning} steps={stepResults} /></Suspense>

          <SnapshotEvidencePanel raw={run.executionDefinition} deviceConfig={run.mobileTarget ? undefined : run.deviceConfig} />
          <MobileRunEvidence runId={run.id} target={run.mobileTarget} result={run.mobileResult} />
          <ExternalReportEvidence metadata={run.importMetadata} status={run.status} framework={run.flowSource || run.flow?.source} />

          {/* Progress bar (running) */}
          {isRunning && totalSteps > 0 && (
            <motion.section variants={fadeUp} className="mt-8">
              <div className="rounded-xl border border-[#454a53] bg-[#282e36] p-5">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-sm font-medium text-cyan-300">Running…</span>
                  <span className="text-sm font-mono text-cyan-400">{completedCount}/{totalSteps}</span>
                </div>
                <div className="h-2 w-full rounded-full bg-white/5 overflow-hidden">
                  <motion.div
                    className="h-full bg-cyan-300"
                    initial={{ width: 0 }}
                    animate={{ width: `${progressPct}%` }}
                    transition={{ duration: 0.5 }}
                  />
                </div>
              </div>
            </motion.section>
          )}

          {/* Failure summary (failed runs only) */}
          {!isRunning && firstFailure && (
            <motion.section variants={fadeUp} className="mt-8">
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-5">
                <div className="flex items-start gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/20 text-rose-400 font-bold">!</span>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-display text-base font-bold text-rose-300 mb-1">
                      Failed at step {firstFailure.stepIndex + 1}: {firstFailure.action}
                    </h3>
                    <p className="text-sm text-slate-400 font-mono break-all">{firstFailure.selector}</p>
                    {firstFailure.errorMessage && (
                      <p className="mt-3 text-xs font-mono text-rose-400/90 break-all">{firstFailure.errorMessage}</p>
                    )}
                    {failedSteps.length > 1 && (
                      <p className="mt-2 text-xs text-slate-500">+ {failedSteps.length - 1} more failed step{failedSteps.length > 2 ? "s" : ""}</p>
                    )}
                    {suggestionsByStep.has(firstFailure.stepIndex) && (
                      <p className="mt-2 text-xs text-indigo-400">💡 Heal suggestion available below</p>
                    )}
                  </div>
                </div>
              </div>
            </motion.section>
          )}

          {/* AI failure triage */}
          {!isRunning && firstFailure && (
            <motion.section variants={fadeUp} className="mt-6">
              <AnalysisCard
                analysis={run.analysis ?? null}
                analyzing={analyzing}
                error={analyzeError}
                onAnalyze={canReview ? analyzeFailure : undefined}
              />
            </motion.section>
          )}

          {/* Step results with inline heal suggestions */}
          <motion.section variants={fadeUp} className="mt-10">
            <article className="min-w-0 overflow-hidden rounded-2xl border border-[#454a53] bg-[#23272e]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#454a53] bg-[#2a2f37] px-4 py-4 sm:px-6">
                <h2 className="font-display text-lg font-bold text-white">Step Results</h2>
                {totalSteps > 0 && !isRunning && (
                  <span className="text-xs text-slate-500">{stepResults.length} step{stepResults.length === 1 ? "" : "s"} executed</span>
                )}
              </div>
              <div className="grid gap-3 p-3 sm:p-5">
                {stepResults.length === 0 ? (
                  <div className="rounded-xl border border-white/5 bg-white/5 px-6 py-8 text-center text-sm text-slate-400">
                    {isRunning ? "Waiting for results…" : "No step results."}
                  </div>
                ) : (
                  stepResults.map((sr) => {
                    const stepSuggestions = suggestionsByStep.get(sr.stepIndex) || [];
                    const isFailed = sr.status === "failed" || sr.status === "error";
                    return (
                      <div
                        key={sr.id}
                        id={`run-step-${sr.stepIndex}`}
                        className={`min-w-0 scroll-mt-36 rounded-xl border px-4 py-4 transition-colors ${
                          isFailed
                            ? "border-rose-400/30 bg-[#342b31]"
                            : "border-[#414751] bg-[#2b3038] hover:bg-[#303741]"
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/5 text-xs font-bold text-slate-400">{String(sr.stepIndex + 1).padStart(2, "0")}</span>
                          <span className={`shrink-0 rounded-full px-3 py-1 text-[10px] font-bold uppercase tracking-widest ${STATUS_COLORS[sr.status] || ""}`}>{sr.status}</span>
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-200"><span className="text-slate-500 font-mono mr-2">{sr.action}</span> {sr.selector}</span>
                          <VisualDiffBadge step={sr} runId={run.id} onCompare={setVisualCompareStep} />
                          {sr.duration != null && <span className="shrink-0 text-xs font-mono text-slate-500 bg-white/5 px-2 py-1 rounded">{formatDuration(sr.duration)}</span>}
                        </div>
                        {sr.errorMessage && <p className="mt-4 rounded-lg bg-rose-500/10 border border-rose-500/20 p-3 text-xs font-mono text-rose-400 break-all">{sr.errorMessage}</p>}
                        {sr.apiResult && <ApiResultPanel value={sr.apiResult} />}
                        {sr.advancedResult && <AdvancedResultPanel value={sr.advancedResult} />}
                        {sr.healedSelector && <p className="mt-4 rounded-lg bg-indigo-500/10 border border-indigo-500/20 p-3 text-xs font-mono text-indigo-400 break-all">Healed: {sr.healedSelector}</p>}
                        {sr.screenshot && (
                          <button
                            type="button"
                            onClick={() => setLightboxSrc(sr.screenshot)}
                            className="mt-4 group block w-full overflow-hidden rounded-lg border border-rose-500/20 bg-black/30 transition-all hover:border-rose-500/40"
                            aria-label="View screenshot at failure"
                          >
                            <div className="flex items-center justify-between gap-2 border-b border-rose-500/20 bg-rose-500/[0.04] px-3 py-1.5">
                              <span className="text-[10px] font-bold uppercase tracking-widest text-rose-300">
                                Screenshot at failure
                              </span>
                              <span className="text-[10px] text-slate-500 group-hover:text-rose-300 transition-colors">
                                Click to expand
                              </span>
                            </div>
                            <img
                              src={sr.screenshot}
                              alt="Screenshot captured when this step failed"
                              loading="lazy"
                              className="block w-full max-h-[280px] object-cover object-top"
                            />
                          </button>
                        )}

                        {/* Inline heal suggestions */}
                        {stepSuggestions.map((hs) => (
                          <div key={hs.id} className="mt-4 rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-4">
                            <div className="flex flex-wrap items-center gap-2 mb-3">
                              <span className="text-[10px] font-bold uppercase tracking-widest text-indigo-400">💡 Heal Suggestion</span>
                              <span className="text-xs font-semibold text-indigo-300 bg-indigo-500/10 px-2 py-0.5 rounded">{Math.round(hs.confidence * 100)}%</span>
                              <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest ${STATUS_COLORS[hs.status] || ""}`}>{hs.status}</span>
                            </div>
                            <div className="rounded-md border border-white/5 bg-obsidian/50 p-3 font-mono text-xs text-slate-400 mb-3">
                              <div className="flex gap-2 mb-1.5"><strong className="text-slate-500 w-12 shrink-0">From:</strong> <span className="text-rose-400 break-all">{hs.originalSelector}</span></div>
                              <div className="flex gap-2"><strong className="text-slate-500 w-12 shrink-0">To:</strong> <span className="text-emerald-400 break-all">{hs.suggestedSelector}</span></div>
                            </div>
                            <p className="text-xs text-slate-400 italic mb-3">{hs.reasoning}</p>
                            {hs.status === "pending" && (
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  disabled={!canEditFlow || healActionPending === hs.id}
                                  onClick={() => reviewHeal(hs.id, "approve")}
                                  className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-400 transition-colors hover:bg-emerald-500/20 disabled:opacity-50"
                                >
                                  {healActionPending === hs.id ? "…" : "Approve"}
                                </button>
                                <button
                                  type="button"
                                  disabled={!canEditFlow || healActionPending === hs.id}
                                  onClick={() => reviewHeal(hs.id, "reject")}
                                  className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-400 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
                                >
                                  Reject
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    );
                  })
                )}
              </div>
            </article>
          </motion.section>
        </motion.div>

        {/* Share modal */}
        {canShare && shareOpen && <ShareDialog runId={run.id} onClose={() => setShareOpen(false)} />}

        {/* Visual-diff compare modal */}
        {visualCompareStep && (
          <VisualCompareDialog
            runId={run.id}
            step={visualCompareStep}
            onClose={() => setVisualCompareStep(null)}
          />
        )}

        {/* Screenshot lightbox */}
        {lightboxSrc && (
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-obsidian/90 backdrop-blur-md p-4"
            onClick={() => setLightboxSrc(null)}
            role="dialog"
            aria-label="Screenshot lightbox"
          >
            <button
              type="button"
              onClick={() => setLightboxSrc(null)}
              aria-label="Close screenshot"
              className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-obsidian/80 text-slate-300 hover:bg-white/10 hover:text-white transition-colors"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
            <img
              src={lightboxSrc}
              alt="Failure screenshot"
              className="max-h-[90vh] max-w-[95vw] rounded-lg border border-white/10 shadow-[0_24px_80px_rgba(0,0,0,0.6)]"
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        )}
    </>
  );
}
