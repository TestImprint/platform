import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { fadeUp, staggerContainer } from "@/lib/motion";
import BrandLogo from "@/components/BrandLogo";

type SharedStep = {
  stepIndex: number;
  action: string;
  selector: string;
  status: string;
  healedSelector: string | null;
  errorMessage: string | null;
  screenshot: string | null;
  // Visual-diff fields. Booleans reflect on-disk availability; the actual
  // image is fetched via /api/public/runs/:token/steps/:index/image.
  hasCurrent: boolean;
  hasDiff: boolean;
  diffPixels: number | null;
  diffPercent: number | null;
  duration: number | null;
};

type SharedAnalysis = {
  category: string;
  summary: string;
  evidence: string;
  suggestedAction: string;
  confidence: number;
  createdAt: string;
};

type SharedRun = {
  sharedAt: string;
  expiresAt: string | null;
  run: {
    id: string;
    status: string;
    targetUrl: string;
    environment: string;
    browser: string;
    executionMode: string;
    duration: number | null;
    createdAt: string;
    finishedAt: string | null;
    flow: { name: string; source: string; stepCount: number };
    suite: { name: string } | null;
    stepResults: SharedStep[];
    analysis: SharedAnalysis | null;
  };
};

const STATUS_COLORS: Record<string, string> = {
  passed: "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20",
  failed: "bg-rose-500/10 text-rose-400 border border-rose-500/20",
  healed: "bg-indigo-500/10 text-indigo-400 border border-indigo-500/20",
  running: "bg-cyan-500/10 text-cyan-400 border border-cyan-500/20",
  pending: "bg-white/5 text-slate-400 border border-white/10",
  skipped: "bg-white/5 text-slate-400 border border-white/10",
  error: "bg-rose-500/10 text-rose-400 border border-rose-500/20",
};

const CATEGORY_STYLES: Record<string, { label: string; className: string }> = {
  selector_decay: { label: "Selector decay", className: "bg-amber-500/10 text-amber-300 border border-amber-500/30" },
  real_regression: { label: "Real regression", className: "bg-rose-500/10 text-rose-300 border border-rose-500/30" },
  flake: { label: "Flake", className: "bg-slate-500/10 text-slate-300 border border-slate-500/30" },
  environment: { label: "Environment", className: "bg-violet-500/10 text-violet-300 border border-violet-500/30" },
  data: { label: "Test data", className: "bg-blue-500/10 text-blue-300 border border-blue-500/30" },
  unknown: { label: "Unknown", className: "bg-white/5 text-slate-400 border border-white/10" },
};

function formatDuration(ms: number | null | undefined): string {
  if (!ms) return " - ";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export const Route = createFileRoute("/share/runs/$token")({
  component: PublicRunPage,
});

function PublicRunPage() {
  const { token } = Route.useParams();
  const [data, setData] = useState<SharedRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [compareStep, setCompareStep] = useState<SharedStep | null>(null);

  useEffect(() => {
    fetch(`/api/public/runs/${token}`)
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          if (res.status === 410) throw new Error("This share link has expired.");
          if (res.status === 404) throw new Error("This share link is invalid or has been revoked.");
          throw new Error(body.error || `HTTP ${res.status}`);
        }
        return res.json() as Promise<SharedRun>;
      })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load"));
  }, [token]);

  if (error) {
    return (
      <div className="dark min-h-screen bg-obsidian text-slate-200 flex items-center justify-center p-6">
        <div className="page-noise" />
        <div className="relative z-10 max-w-md text-center">
          <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-full border border-rose-500/30 bg-rose-500/10 text-2xl text-rose-400">
            !
          </div>
          <h1 className="font-display text-2xl font-bold text-white mb-2">Can&apos;t open this link</h1>
          <p className="text-sm text-slate-400">{error}</p>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="dark min-h-screen bg-obsidian text-slate-200 flex items-center justify-center">
        <div className="page-noise" />
        <p className="relative z-10 text-sm text-slate-500 animate-pulse">Loading…</p>
      </div>
    );
  }

  const { run } = data;
  const failedStep = run.stepResults.find((s) => s.status === "failed" || s.status === "error");
  const passedCount = run.stepResults.filter((s) => s.status === "passed" || s.status === "healed").length;
  const total = run.stepResults.length;

  return (
    <div className="dark min-h-screen bg-obsidian text-slate-200 selection:bg-cyan-500/30">
      <div className="page-noise" />

      {/* Public-friendly header bar */}
      <header className="relative z-10 border-b border-white/5 bg-obsidian/60 backdrop-blur-xl">
        <div className="mx-auto max-w-4xl px-6 py-4 flex items-center justify-between gap-4">
          <a href="/">
            <BrandLogo className="h-6 sm:h-8" />
          </a>
          <div className="flex items-center gap-3 text-xs text-slate-500">
            <span className="hidden sm:inline">Shared run · read-only</span>
            {data.expiresAt && (
              <span className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1">
                Expires {new Date(data.expiresAt).toLocaleDateString()}
              </span>
            )}
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-4xl px-6 py-10">
        <motion.div variants={staggerContainer} initial="hidden" animate="show">
          {/* Run header */}
          <motion.section variants={fadeUp}>
            <p className="eyebrow inline-block rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 mb-4 text-cyan-400">
              Run detail
            </p>
            <h1 className="font-display text-3xl font-bold text-white sm:text-4xl tracking-tight break-words">
              {run.flow.name}
            </h1>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-3 py-1 text-xs font-bold uppercase tracking-widest ${STATUS_COLORS[run.status] ?? ""}`}>
                {run.status}
              </span>
              <span className="bg-white/5 px-2.5 py-1 rounded-md text-sm font-medium text-slate-300">{run.environment}</span>
              <span className="bg-white/5 px-2.5 py-1 rounded-md text-sm font-medium text-slate-300">{run.browser}</span>
              {run.duration && (
                <span className="bg-white/5 px-2.5 py-1 rounded-md text-sm font-medium text-slate-300">
                  {formatDuration(run.duration)}
                </span>
              )}
              {total > 0 && (
                <span
                  className={`rounded-md border px-2.5 py-1 text-sm font-bold ${
                    failedStep
                      ? "bg-rose-500/10 border-rose-500/20 text-rose-400"
                      : "bg-emerald-500/10 border-emerald-500/20 text-emerald-400"
                  }`}
                >
                  {passedCount}/{total} passed
                </span>
              )}
              {run.suite && (
                <span className="bg-purple-500/10 border border-purple-500/20 text-purple-400 px-2.5 py-1 rounded-md text-sm font-bold">
                  Suite: {run.suite.name}
                </span>
              )}
            </div>
            <p className="mt-4 text-sm text-slate-400 break-all">
              Target: <span className="text-cyan-400">{run.targetUrl}</span>
            </p>
          </motion.section>

          {/* Failure summary */}
          {failedStep && (
            <motion.section variants={fadeUp} className="mt-8">
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-5">
                <div className="flex items-start gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/20 text-rose-400 font-bold">!</span>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-display text-base font-bold text-rose-300 mb-1">
                      Failed at step {failedStep.stepIndex + 1}: {failedStep.action}
                    </h3>
                    <p className="text-sm text-slate-400 font-mono break-all">{failedStep.selector}</p>
                    {failedStep.errorMessage && (
                      <p className="mt-3 text-xs font-mono text-rose-400/90 break-all">{failedStep.errorMessage}</p>
                    )}
                  </div>
                </div>
              </div>
            </motion.section>
          )}

          {/* AI analysis (if present) */}
          {run.analysis && (
            <motion.section variants={fadeUp} className="mt-6">
              <div className="rounded-xl border border-cyan-500/20 bg-gradient-to-br from-cyan-500/[0.04] to-transparent p-5">
                <div className="flex items-center gap-2 mb-3">
                  <span className="text-cyan-400 text-base">✦</span>
                  <h3 className="font-display text-base font-bold text-white">AI triage</h3>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest ${
                      CATEGORY_STYLES[run.analysis.category]?.className ?? CATEGORY_STYLES.unknown.className
                    }`}
                  >
                    {CATEGORY_STYLES[run.analysis.category]?.label ?? "Unknown"}
                  </span>
                </div>
                <p className="text-sm text-slate-200 leading-relaxed">{run.analysis.summary}</p>
                <div className="mt-3 space-y-2">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1">Evidence</p>
                    <p className="text-xs text-slate-400 leading-relaxed font-mono whitespace-pre-wrap break-words">{run.analysis.evidence}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1">Suggested next step</p>
                    <p className="text-xs text-slate-200 leading-relaxed bg-white/[0.04] border border-white/5 rounded-md px-3 py-2">
                      {run.analysis.suggestedAction}
                    </p>
                  </div>
                </div>
              </div>
            </motion.section>
          )}

          {/* Step results */}
          <motion.section variants={fadeUp} className="mt-8">
            <article className="rounded-xl border border-white/10 bg-white/[0.03] overflow-hidden">
              <div className="border-b border-white/5 px-6 py-4">
                <h2 className="font-display text-base font-bold text-white">Step results</h2>
              </div>
              <ol className="divide-y divide-white/5">
                {run.stepResults.length === 0 ? (
                  <li className="px-6 py-8 text-center text-sm text-slate-500">No steps captured.</li>
                ) : (
                  run.stepResults.map((sr) => {
                    const isFailed = sr.status === "failed" || sr.status === "error";
                    return (
                      <li key={sr.stepIndex} className={`px-6 py-4 ${isFailed ? "bg-rose-500/[0.03]" : ""}`}>
                        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/5 text-xs font-bold text-slate-400">
                            {String(sr.stepIndex + 1).padStart(2, "0")}
                          </span>
                          <span className={`shrink-0 rounded-full px-3 py-1 text-[10px] font-bold uppercase tracking-widest ${STATUS_COLORS[sr.status] ?? ""}`}>
                            {sr.status}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-200">
                            <span className="text-slate-500 font-mono mr-2">{sr.action}</span>
                            {sr.selector}
                          </span>
                          <PublicVisualDiffBadge step={sr} onCompare={setCompareStep} />
                          {sr.duration != null && (
                            <span className="shrink-0 text-xs font-mono text-slate-500 bg-white/5 px-2 py-1 rounded">
                              {formatDuration(sr.duration)}
                            </span>
                          )}
                        </div>
                        {sr.errorMessage && (
                          <p className="mt-3 rounded-lg bg-rose-500/10 border border-rose-500/20 p-3 text-xs font-mono text-rose-400 break-all">
                            {sr.errorMessage}
                          </p>
                        )}
                        {sr.healedSelector && (
                          <p className="mt-3 rounded-lg bg-indigo-500/10 border border-indigo-500/20 p-3 text-xs font-mono text-indigo-400 break-all">
                            Healed: {sr.healedSelector}
                          </p>
                        )}
                        {sr.screenshot && (
                          <button
                            type="button"
                            onClick={() => setLightboxSrc(sr.screenshot)}
                            className="mt-3 group block w-full overflow-hidden rounded-lg border border-rose-500/20 bg-black/30 transition-all hover:border-rose-500/40"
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
                              alt="Failure screenshot"
                              loading="lazy"
                              className="block w-full max-h-[280px] object-cover object-top"
                            />
                          </button>
                        )}
                      </li>
                    );
                  })
                )}
              </ol>
            </article>
          </motion.section>
        </motion.div>
      </main>

      {/* Visual diff compare */}
      {compareStep && (
        <PublicVisualCompareDialog
          token={token}
          step={compareStep}
          onClose={() => setCompareStep(null)}
        />
      )}

      {/* Lightbox */}
      {lightboxSrc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/90 backdrop-blur-md p-4"
          onClick={() => setLightboxSrc(null)}
          role="dialog"
          aria-label="Screenshot lightbox"
        >
          <button
            type="button"
            onClick={() => setLightboxSrc(null)}
            aria-label="Close screenshot"
            className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-obsidian/80 text-slate-300 hover:bg-white/10 hover:text-white"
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
    </div>
  );
}

/* ── Visual diff helpers (public-route variant) ─────────────────────────── */

/**
 * Public-route badge — same visual semantics as the dashboard's
 * VisualDiffBadge but lives in this file because the public route is a
 * separate top-level page with its own simpler styling baseline.
 */
function PublicVisualDiffBadge({
  step,
  onCompare,
}: {
  step: SharedStep;
  onCompare: (s: SharedStep) => void;
}) {
  if (!step.hasCurrent) return null;
  if (step.diffPercent == null) {
    return (
      <button
        type="button"
        onClick={() => onCompare(step)}
        className="shrink-0 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-medium text-slate-400 hover:bg-white/10"
        title="No baseline yet"
      >
        baseline
      </button>
    );
  }
  const pct = step.diffPercent;
  const label = pct < 0.1 ? "0%" : pct < 1 ? `${pct.toFixed(2)}%` : `${pct.toFixed(1)}%`;
  const cls =
    pct < 0.1
      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
      : pct < 1
        ? "border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
        : "border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20";
  return (
    <button
      type="button"
      onClick={() => onCompare(step)}
      className={`shrink-0 rounded-md border px-2 py-1 text-[10px] font-bold ${cls}`}
      title={`Visual diff vs baseline: ${label} — click to compare`}
    >
      Δ {label}
    </button>
  );
}

function PublicVisualCompareDialog({
  token,
  step,
  onClose,
}: {
  token: string;
  step: SharedStep;
  onClose: () => void;
}) {
  const baseUrl = `/api/public/runs/${token}/steps/${step.stepIndex}/image`;
  const hasBaseline = step.diffPercent != null;
  const hasDiff = step.hasDiff;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/90 backdrop-blur-md p-4"
      onClick={onClose}
      role="dialog"
      aria-label="Visual diff compare"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close compare"
        className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-obsidian/80 text-slate-300 hover:bg-white/10 hover:text-white"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
      <div
        className="w-full max-w-[95vw] max-h-[90vh] overflow-auto rounded-xl border border-white/10 bg-obsidian/95 p-4 sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex flex-wrap items-baseline gap-3">
          <h3 className="font-display text-base font-bold text-white">
            Step {step.stepIndex + 1} · visual diff
          </h3>
          {step.diffPercent != null && (
            <span className="text-xs text-slate-400">
              {step.diffPercent < 0.1 ? "≈0% changed" : `${step.diffPercent.toFixed(2)}% changed`} ·{" "}
              {step.diffPixels?.toLocaleString() ?? 0} pixels
            </span>
          )}
        </div>

        {!hasBaseline && (
          <p className="mb-3 rounded-lg border border-white/10 bg-white/5 p-3 text-xs text-slate-400">
            No baseline available for this step yet.
          </p>
        )}

        <div className="grid gap-4 lg:grid-cols-3">
          {hasBaseline && (
            <PublicCompareTile label="Baseline (last passing run)" accent="emerald" src={`${baseUrl}?kind=baseline`} />
          )}
          <PublicCompareTile label="Current" accent="cyan" src={`${baseUrl}?kind=current`} />
          {hasDiff && (
            <PublicCompareTile
              label="Diff"
              accent="rose"
              src={`${baseUrl}?kind=diff`}
              note="Pink pixels mark changes"
            />
          )}
        </div>
      </div>
    </div>
  );
}

function PublicCompareTile({
  label,
  src,
  accent,
  note,
}: {
  label: string;
  src: string;
  accent: "emerald" | "cyan" | "rose";
  note?: string;
}) {
  const accentClass: Record<typeof accent, string> = {
    emerald: "border-emerald-500/30 text-emerald-300",
    cyan: "border-cyan-500/30 text-cyan-300",
    rose: "border-rose-500/30 text-rose-300",
  };
  return (
    <figure className={`overflow-hidden rounded-lg border ${accentClass[accent]} bg-black/30`}>
      <figcaption className={`flex items-center justify-between border-b ${accentClass[accent]} bg-white/[0.02] px-3 py-1.5`}>
        <span className="text-[10px] font-bold uppercase tracking-widest">{label}</span>
        {note && <span className="text-[10px] text-slate-500">{note}</span>}
      </figcaption>
      <img src={src} alt={label} loading="lazy" className="block w-full max-h-[60vh] object-contain" />
    </figure>
  );
}
