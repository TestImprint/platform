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
import { reviewSteps } from "@/lib/run-review";
const RunReview = lazy(() => import("./run-detail/RunReview"));
import { AnalysisCard, ShareDialog, VisualCompareDialog, VisualDiffBadge } from "./run-detail/RunDetailPanels";
import AdvancedResultPanel from "./run-detail/AdvancedResultPanel";
import ExternalReportEvidence from "./automation/ExternalReportEvidence";

export type StepResult = {
  id: string;
  stepIndex: number;
  stepId?: string | null;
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
          const stillLive =
            data.status === "running" || data.status === "pending" || !data.qualityVerdict?.terminal;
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

  const stepResults = run.stepResults;
  const healSuggestions = useMemo(() => run.healSuggestions || [], [run.healSuggestions]);
  const totalSteps = useMemo(() => {
    try {
      const frozen = run.executionDefinition ? JSON.parse(run.executionDefinition) : null;
      if (Array.isArray(frozen?.steps)) return frozen.steps.length;
    } catch {
      /* Legacy evidence can fall back to its recorded count. */
    }
    return run.flow?.stepCount ?? stepResults.length;
  }, [run.executionDefinition, run.flow?.stepCount, stepResults.length]);

  const passedCount = stepResults.filter((s) => s.status === "passed" || s.status === "healed").length;
  const failedSteps = stepResults.filter((s) => s.status === "failed" || s.status === "error");
  const completedCount = stepResults.filter((s) => s.status !== "pending").length;
  const isRunning = run.status === "running" || run.status === "pending";
  const isPrivate = run.executionMode === "private";
  const isExternal = run.executionMode === "external";
  const mobileTarget = useMemo<FrozenMobileTarget | null>(() => {
    try {
      return run.mobileTarget ? JSON.parse(run.mobileTarget) : null;
    } catch {
      return null;
    }
  }, [run.mobileTarget]);
  const locationName = run.privateLocation?.name || (run.privateLocationId ? "Private Location" : null);

  // Map heal suggestions by stepIndex for inline display
  const suggestionsByStep = useMemo(() => {
    const map = new Map<number, HealSuggestion[]>();
    for (const hs of healSuggestions) {
      if (!map.has(hs.stepIndex)) map.set(hs.stepIndex, []);
      map.get(hs.stepIndex)!.push(hs);
    }
    return map;
  }, [healSuggestions]);

  const reviewed = useMemo(
    () => reviewSteps(stepResults, run.executionDefinition),
    [stepResults, run.executionDefinition],
  );
  const executionError = useMemo(() => {
    try {
      const message = JSON.parse(run.metrics || "{}")?.executionError;
      return typeof message === "string" ? message : "";
    } catch {
      return "";
    }
  }, [run.metrics]);
  // The server analyzes the first failed step, so a run without one has nothing to send.
  const showTriage = !isRunning && (run.analysis || (canReview && failedSteps.length > 0));
  const [title, ...subtitle] = run.flowName.split(" — ");
  // The header line states the gate and the attempt. A section of its own is
  // only worth the room when there is more to say than that.
  const verdict = run.qualityVerdict;
  const showVerdict =
    !!verdict &&
    (verdict.status === "failed" ||
      verdict.quarantined ||
      verdict.attempts > 1 ||
      verdict.effectiveRunId !== run.id ||
      verdict.reasons.some((reason) => !["execution_pending", "quality_finalizing"].includes(reason)));

  async function reviewHeal(suggestionId: string, action: "approve" | "reject") {
    setHealActionPending(suggestionId);
    setRerunError(null);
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
      } else throw new Error("Unable to update the suggestion. Refresh and try again.");
    } catch (error) {
      setRerunError(error instanceof Error ? error.message : "Unable to update the suggestion.");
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
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
          parameters = parsed as Record<string, unknown>;
      } catch {
        /* Legacy runs may not contain parameters. */
      }
      for (const key of [
        "githubApp",
        "__githubChecks",
        "githubDeliveryId",
        "githubDispatchRecovered",
        "__testPlanExecutionId",
      ])
        delete parameters[key];
      const mobile = run.mobileTarget ? (JSON.parse(run.mobileTarget) as FrozenMobileTarget) : null;
      const res = await fetch(`/api/flows/${flowId}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetUrl: run.targetUrl,
          environmentId: run.environmentId || undefined,
          deviceProfileId: run.deviceProfileId || undefined,
          parameters,
          ...(mobile
            ? {
                mobileDeviceId: mobile.deviceId,
                mobileMode: mobile.mode,
                appBuildId: mobile.appBuildId,
                mobileOptions: mobile.options,
              }
            : {}),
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

  const runFailed = run.status === "failed" || run.status === "error";
  const investigate = (
    <a
      href={`/dashboard/testing-lab?area=investigate&runId=${run.id}&tool=workbench`}
      className={runFailed ? "ed-primary" : undefined}
    >
      <Glyph name="search" />
      {runFailed ? "Investigate failure" : "Investigate"}
    </a>
  );
  const progressPct = totalSteps > 0 ? Math.round((completedCount / totalSteps) * 100) : 0;

  return (
    <>
      <motion.div className="execution-detail ed-run" variants={staggerContainer} initial="hidden" animate="show">
        <motion.header variants={fadeUp}>
          <div className="ed-breadcrumb">
            <Link to="/dashboard/runs" className="ed-back">
              ← All runs
            </Link>
            <span className="font-mono" title={run.id}>
              #{run.id.slice(-8)}
            </span>
            <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString()}</time>
          </div>
          <div className="ed-head">
            <div className="ed-title">
              <h1 aria-label={run.flowName} className="font-display">
                {title}
              </h1>
              {subtitle.length > 0 && <p className="ed-run-description">{subtitle.join(" — ")}</p>}
            </div>
            <div className="ed-actions">
              {isExternal && canRun && canEditFlow && (
                <a href="/dashboard/settings?tab=reporters">Upload new results</a>
              )}
              {!runFailed && investigate}
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={() => setShareOpen(true)}
                disabled={!canShare}
                title={canShare ? undefined : "Ask a workspace administrator for Share runs permission."}
              >
                <Icon name="external" /> Share
              </button>
              <button
                type="button"
                onClick={reRun}
                disabled={!canRun || reRunning || isRunning || isExternal}
                title={isExternal ? "Upload a fresh result from the external framework." : undefined}
                className={runFailed ? undefined : "ed-primary"}
              >
                <Icon name="refresh" />
                {reRunning ? "Starting…" : "Re-run"}
              </button>
              {runFailed && investigate}
            </div>
          </div>
          {rerunError && (
            <p role="alert" className="mt-4 text-sm text-rose-300">
              {rerunError}
            </p>
          )}
          <div className="ed-run-meta">
            <RunStatus status={run.status} />
            <span>
              <Glyph name="pending" circle />
              {formatDuration(run.duration)}
            </span>
            {totalSteps > 0 && !isRunning && (
              <span>
                {passedCount}/{totalSteps} steps
              </span>
            )}
            {!showVerdict && (
              <>
                <span role="status">
                  Gate {verdict?.status || "unavailable"}
                  {!!verdict?.reasons.length && <> · {QUALITY_REASONS[verdict.reasons[0]]}</>}
                </span>
                <span>
                  Attempt {run.attempt ?? 1}
                  {verdict && <> of {verdict.attempts}</>}
                </span>
              </>
            )}
            <span>
              <Icon name="browser" />
              {run.environment} ·{" "}
              {mobileTarget?.mode === "native" ? "Native app" : mobileTarget?.browserName || run.browser}
            </span>
            <span>
              <Glyph name={isExternal ? "external" : isPrivate ? "private" : "cloud"} />
              {isExternal ? "External results" : isPrivate ? "Private Runner" : "Cloud Runner"}
              {locationName && locationName !== "Private Location" && <> · {locationName}</>}
            </span>
            {run.suiteName && (
              <span>
                <Icon name="suite" />
                {run.suiteName}
              </span>
            )}
            <a className="ed-run-target" href={run.targetUrl} target="_blank" rel="noreferrer">
              {run.targetUrl}
            </a>
          </div>
        </motion.header>

        {showVerdict && (
          <section
            aria-label="Run verdict and attempt"
            className="ed-verdict"
            data-status={verdict.status}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div role="status" aria-live="polite" className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 shrink-0 rounded-full ${verdict.status === "passed" ? "bg-emerald-300" : verdict.status === "failed" ? "bg-rose-300" : "bg-amber-300"}`}
                  />
                  <p className="text-sm font-semibold text-white">
                    Release gate: {verdict.status}
                  </p>
                </div>
                <span className="border-l border-[#515762] pl-4 text-xs text-slate-200">
                  Attempt <strong className="font-mono font-medium">{run.attempt ?? 1}</strong>
                  {" of "}
                  {verdict.attempts}
                </span>
                {verdict.quarantined && (
                  <span className="text-xs font-medium text-amber-200">Quarantined</span>
                )}
              </div>
              {verdict.effectiveRunId !== run.id && (
                <button
                  type="button"
                  onClick={() =>
                    navigate({ to: "/dashboard/runs/$id", params: { id: verdict.effectiveRunId } })
                  }
                  className="rounded-md border border-cyan-300/40 bg-[#35454e] px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-[#41545f] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
                >
                  View final retry evidence
                </button>
              )}
            </div>
            {!!verdict.reasons.length && (
              <details className="mt-2 text-xs text-slate-300">
                <summary className="cursor-pointer leading-5">
                  {QUALITY_REASONS[verdict.reasons[0]] || "A required quality check needs attention."}
                  {verdict.reasons.length > 1 ? ` +${verdict.reasons.length - 1} more` : ""}
                </summary>
                <ul className="mt-2 space-y-1 border-t border-[#454c57] pt-2 leading-6">
                  {verdict.reasons.map((reason) => (
                    <li key={reason}>{QUALITY_REASONS[reason] || "A required quality check needs attention."}</li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        )}

        <SecurityEvidence
          metrics={run.metrics}
          missing={
            run.qualityVerdict?.effectiveRunId === run.id &&
            run.qualityVerdict.reasons.includes("security_unavailable")
          }
        />
        {/* Progress bar (running) */}
        {isRunning && totalSteps > 0 && (
          <motion.section variants={fadeUp} className="mt-3">
            <div className="rounded-xl border border-[#454a53] bg-[#282e36] p-3">
              <div className="flex items-center justify-between mb-3">
                <span className="text-sm font-medium text-cyan-300">Running…</span>
                <span className="text-sm font-mono text-cyan-400">
                  {completedCount}/{totalSteps}
                </span>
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

        {!!executionError && !failedSteps.length && (
          <p role="alert" className="ed-execution-error">
            {executionError}
          </p>
        )}
        <div id="ws-evidence" tabIndex={-1} className="scroll-mt-20" />
        <Suspense fallback={<p className="mt-5 text-sm text-slate-300">Loading run evidence…</p>}>
          <RunReview
            runId={run.id}
            live={isRunning}
            items={reviewed}
            failed={runFailed}
            triage={
              showTriage ? (
                <AnalysisCard
                  analysis={run.analysis ?? null}
                  analyzing={analyzing}
                  error={analyzeError}
                  onAnalyze={canReview ? analyzeFailure : undefined}
                />
              ) : null
            }
            visualDiff={(step) =>
              step.diffPercent != null && (
                <VisualDiffBadge step={step} runId={run.id} onCompare={setVisualCompareStep} />
              )
            }
            evidence={(sr) => {
              const stepSuggestions = suggestionsByStep.get(sr.stepIndex) || [];
              if (!sr.apiResult && !sr.advancedResult && !sr.healedSelector && !stepSuggestions.length) return null;
              return (
                <div className="rr-evidence">
                  {sr.apiResult && <ApiResultPanel value={sr.apiResult} />}
                  {sr.advancedResult && <AdvancedResultPanel value={sr.advancedResult} />}
                  {sr.healedSelector && (
                    <p className="mt-4 rounded-lg bg-indigo-500/10 border border-indigo-500/20 p-3 text-xs font-mono text-indigo-400 break-all">
                      Healed: {sr.healedSelector}
                    </p>
                  )}
                  {/* Inline heal suggestions */}
                  {stepSuggestions.map((hs) => (
                    <div key={hs.id} className="mt-4 rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-4">
                      <div className="flex flex-wrap items-center gap-2 mb-3">
                        <span className="text-[10px] font-bold uppercase tracking-widest text-indigo-400">
                          💡 Heal Suggestion
                        </span>
                        <span className="text-xs font-semibold text-indigo-300 bg-indigo-500/10 px-2 py-0.5 rounded">
                          {Math.round(hs.confidence * 100)}%
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest ${STATUS_COLORS[hs.status] || ""}`}
                        >
                          {hs.status}
                        </span>
                      </div>
                      <div className="rounded-md border border-white/5 bg-obsidian/50 p-3 font-mono text-xs text-slate-400 mb-3">
                        <div className="flex gap-2 mb-1.5">
                          <strong className="text-slate-500 w-12 shrink-0">From:</strong>{" "}
                          <span className="text-rose-400 break-all">{hs.originalSelector}</span>
                        </div>
                        <div className="flex gap-2">
                          <strong className="text-slate-500 w-12 shrink-0">To:</strong>{" "}
                          <span className="text-emerald-400 break-all">{hs.suggestedSelector}</span>
                        </div>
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
            }}
          />
        </Suspense>
        <SnapshotEvidencePanel
          raw={run.executionDefinition}
          deviceConfig={run.mobileTarget ? undefined : run.deviceConfig}
        />
        <MobileRunEvidence runId={run.id} target={run.mobileTarget} result={run.mobileResult} />
        <ExternalReportEvidence
          metadata={run.importMetadata}
          status={run.status}
          framework={run.flowSource || run.flow?.source}
        />
      </motion.div>

      {/* Share modal */}
      {canShare && shareOpen && <ShareDialog runId={run.id} onClose={() => setShareOpen(false)} />}

      {/* Visual-diff compare modal */}
      {visualCompareStep && (
        <VisualCompareDialog runId={run.id} step={visualCompareStep} onClose={() => setVisualCompareStep(null)} />
      )}
    </>
  );
}
