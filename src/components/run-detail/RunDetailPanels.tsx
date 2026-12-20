import { useEffect, useState } from "react";
import type { StepResult } from "../RunDetailClient";

/* ── AI failure-triage card ─────────────────────────────────────────────── */

const CATEGORY_STYLES: Record<string, { label: string; className: string }> = {
  selector_decay: { label: "Selector decay", className: "bg-amber-500/10 text-amber-300 border border-amber-500/30" },
  real_regression: { label: "Real regression", className: "bg-rose-500/10 text-rose-300 border border-rose-500/30" },
  flake: { label: "Flake", className: "bg-slate-500/10 text-slate-300 border border-slate-500/30" },
  environment: { label: "Environment", className: "bg-violet-500/10 text-violet-300 border border-violet-500/30" },
  data: { label: "Test data", className: "bg-blue-500/10 text-blue-300 border border-blue-500/30" },
  unknown: { label: "Unknown", className: "bg-white/5 text-slate-400 border border-white/10" },
};

export function AnalysisCard({
  analysis,
  analyzing,
  error,
  onAnalyze,
}: {
  analysis: {
    category: string;
    summary: string;
    evidence: string;
    suggestedAction: string;
    confidence: number;
    model: string;
    createdAt: string;
  } | null;
  analyzing: boolean;
  error: string | null;
  onAnalyze?: () => void;
}) {
  if (!analysis && !onAnalyze) return null;
  if (!analysis && !analyzing) {
    return (
      <div className="rounded-xl border border-[#454a53] bg-[#292e36] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-bold text-white mb-0.5">
              <span className="text-cyan-400">✦</span> AI failure triage
            </h3>
            <p className="text-xs text-slate-400">
              Review a suggested explanation against the execution evidence.
            </p>
          </div>
          <button
            type="button"
            onClick={onAnalyze}
            className="rounded-lg bg-cyan-500/15 border border-cyan-500/30 px-4 py-2 text-sm font-medium text-cyan-300 transition-colors hover:bg-cyan-500/25"
          >
            Analyze failure
          </button>
        </div>
        {error && <p className="mt-3 text-xs text-rose-400">{error}</p>}
      </div>
    );
  }

  if (analyzing && !analysis) {
    return (
      <div className="rounded-xl border border-[#454a53] bg-[#292e36] p-5">
        <div className="flex items-center gap-3">
          <div className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
          <p className="text-sm text-cyan-200">Analyzing captured failure evidence…</p>
        </div>
        <div className="mt-3 space-y-2">
          <div className="h-3 w-3/4 animate-pulse rounded bg-white/5" />
          <div className="h-3 w-1/2 animate-pulse rounded bg-white/5" />
          <div className="h-3 w-2/3 animate-pulse rounded bg-white/5" />
        </div>
      </div>
    );
  }

  if (!analysis) return null;

  const cat = CATEGORY_STYLES[analysis.category] || CATEGORY_STYLES.unknown;
  const confidencePct = Math.round(analysis.confidence * 100);
  const confidenceColor =
    confidencePct >= 80
      ? "bg-emerald-500"
      : confidencePct >= 60
      ? "bg-cyan-500"
      : "bg-amber-500";

  return (
    <div className="rounded-xl border border-[#454a53] bg-[#292e36] p-5">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-cyan-400 text-base">✦</span>
          <h3 className="font-display text-base font-bold text-white">AI triage</h3>
          <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest ${cat.className}`}>
            {cat.label}
          </span>
        </div>
        <button
          type="button"
          onClick={onAnalyze}
          disabled={!onAnalyze || analyzing}
          className="text-[11px] font-medium text-slate-500 hover:text-cyan-400 transition-colors disabled:opacity-50"
        >
          {analyzing ? "Re-analyzing…" : "Re-analyze"}
        </button>
      </div>

      <p className="text-sm text-slate-200 leading-relaxed">{analysis.summary}</p>

      <div className="mt-4 space-y-3">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1">Evidence</p>
          <p className="text-xs text-slate-400 leading-relaxed font-mono whitespace-pre-wrap break-words">{analysis.evidence}</p>
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1">Suggested next step</p>
          <p className="text-xs text-slate-200 leading-relaxed bg-white/[0.04] border border-white/5 rounded-md px-3 py-2">{analysis.suggestedAction}</p>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-3 pt-3 border-t border-white/5">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 shrink-0">Confidence</span>
          <div className="flex-1 h-1.5 rounded-full bg-white/5 overflow-hidden max-w-[160px]">
            <div className={`h-full ${confidenceColor}`} style={{ width: `${confidencePct}%` }} />
          </div>
          <span className="text-xs font-mono text-slate-400 shrink-0">{confidencePct}%</span>
        </div>
        <span className="text-[11px] text-slate-400">{analysis.model}</span>
      </div>

      {error && <p className="mt-3 text-xs text-rose-400">{error}</p>}
    </div>
  );
}

/* ── Share dialog ───────────────────────────────────────────────────────── */

type ShareLink = {
  id: string;
  token: string;
  expiresAt: string | null;
  viewCount: number;
  createdAt: string;
};

const EXPIRATION_OPTIONS: { label: string; days: number | null }[] = [
  { label: "24 hours", days: 1 },
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "Never expires", days: null },
];

export function ShareDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [expirationDays, setExpirationDays] = useState<number | null>(7);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/runs/${runId}/share`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<ShareLink[]>;
      })
      .then(setLinks)
      .catch((err) => setLoadError(err instanceof Error ? err.message : "Failed to load"));
  }, [runId]);

  async function createLink() {
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch(`/api/runs/${runId}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expirationDays }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const link = (await res.json()) as ShareLink;
      setLinks((prev) => [link, ...(prev ?? [])]);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to create link");
    } finally {
      setCreating(false);
    }
  }

  async function revokeLink(id: string) {
    const prev = links ?? [];
    setLinks(prev.filter((l) => l.id !== id));
    try {
      await fetch(`/api/runs/${runId}/share/${id}`, { method: "DELETE" });
    } catch {
      // Restore on failure
      setLinks(prev);
    }
  }

  async function copyUrl(token: string, id: string) {
    const url = `${window.location.origin}/share/runs/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // Clipboard rejection - let the user manually copy from the visible field
    }
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-obsidian/80 backdrop-blur-sm p-4"
      onClick={onClose}
      role="dialog"
      aria-label="Share this run"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#4b515c] bg-[#282d35] p-5 shadow-[0_24px_80px_rgba(0,0,0,0.6)] sm:p-6"
      >
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h3 className="font-display text-lg font-bold text-white">Share this run</h3>
            <p className="text-xs text-slate-400 mt-1">
              Anyone with the link can view this run, the AI triage, and any failure screenshots - read-only, no sign-in required.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="shrink-0 flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-white/5 hover:text-white"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Create form */}
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
          <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-2">
            Expires after
          </p>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {EXPIRATION_OPTIONS.map((opt) => (
              <button
                key={opt.label}
                type="button"
                onClick={() => setExpirationDays(opt.days)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  expirationDays === opt.days
                    ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                    : "bg-white/5 text-slate-400 border border-white/10 hover:bg-white/10"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={createLink}
            disabled={creating}
            className="w-full rounded-lg bg-cyan-500 py-2 text-sm font-bold !text-slate-900 transition-colors hover:bg-cyan-400 hover:!text-slate-900 disabled:opacity-50"
          >
            {creating ? "Creating…" : "Create share link"}
          </button>
          {createError && <p className="mt-2 text-xs text-rose-400">{createError}</p>}
        </div>

        {/* Existing links */}
        <div className="mt-5">
          <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-2">
            Active links
          </p>
          {loadError ? (
            <p className="text-xs text-rose-400">{loadError}</p>
          ) : links === null ? (
            <p className="text-xs text-slate-500">Loading…</p>
          ) : links.length === 0 ? (
            <p className="text-xs text-slate-500">No active share links yet.</p>
          ) : (
            <ul className="space-y-2 max-h-[260px] overflow-y-auto">
              {links.map((link) => {
                const url = `${typeof window !== "undefined" ? window.location.origin : ""}/share/runs/${link.token}`;
                const expired = link.expiresAt ? new Date(link.expiresAt) < new Date() : false;
                return (
                  <li
                    key={link.id}
                    className={`rounded-lg border px-3 py-2 ${
                      expired
                        ? "border-rose-500/20 bg-rose-500/[0.03]"
                        : "border-white/10 bg-white/[0.02]"
                    }`}
                  >
                    <div className="flex gap-2">
                      <code className="flex-1 truncate rounded-md border border-white/10 bg-obsidian/70 px-2.5 py-1.5 font-mono text-[11px] text-slate-300">
                        {url}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyUrl(link.token, link.id)}
                        className="shrink-0 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1.5 text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/20"
                      >
                        {copiedId === link.id ? "Copied!" : "Copy"}
                      </button>
                      <button
                        type="button"
                        onClick={() => revokeLink(link.id)}
                        className="shrink-0 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-400 hover:bg-rose-500/20"
                      >
                        Revoke
                      </button>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-3 text-[11px] text-slate-500">
                      <span>
                        {expired
                          ? "Expired"
                          : link.expiresAt
                          ? `Expires ${new Date(link.expiresAt).toLocaleDateString()}`
                          : "Never expires"}
                      </span>
                      <span>·</span>
                      <span>{link.viewCount} view{link.viewCount === 1 ? "" : "s"}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Visual diff helpers ─────────────────────────────────────────────────── */

/**
 * Inline pill on each step row that summarizes the visual diff. Click opens
 * the full side-by-side compare. Hidden when the step has no screenshot at
 * all (legacy rows / capture failed).
 */
export function VisualDiffBadge({
  step,
  runId,
  onCompare,
}: {
  step: StepResult;
  runId: string;
  onCompare: (s: StepResult) => void;
}) {
  void runId; // The dialog uses runId; the badge itself just needs the step.
  if (!step.screenshotPath) return null;

  // No baseline yet (first run, or no prior passing run with this step) -
  // surface a neutral "baseline" tag so the user knows future runs will
  // diff against this one.
  if (step.diffPercent == null) {
    return (
      <button
        type="button"
        onClick={() => onCompare(step)}
        className="shrink-0 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-medium text-slate-400 hover:bg-white/10"
        title="No baseline yet — this run will become the baseline for the next one"
      >
        baseline
      </button>
    );
  }

  // Significance buckets — calibrated against pixelmatch defaults so a
  // sub-pixel antialiasing wobble shows as "no change".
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
      title={`Visual diff vs baseline: ${label} (${step.diffPixels?.toLocaleString() ?? 0} px) — click to compare`}
    >
      Δ {label}
    </button>
  );
}

/**
 * Side-by-side baseline / current / diff lightbox. All three images are
 * served by /api/runs/:id/steps/:index/image with a `kind` query param.
 * Falls back gracefully when any individual image is missing.
 */
export function VisualCompareDialog({
  runId,
  step,
  onClose,
}: {
  runId: string;
  step: StepResult;
  onClose: () => void;
}) {
  const baseUrl = `/api/runs/${runId}/steps/${step.stepIndex}/image`;
  const hasBaseline = step.diffPercent != null;
  const hasDiff = !!step.diffPath;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-obsidian/90 backdrop-blur-md p-4"
      onClick={onClose}
      role="dialog"
      aria-label="Visual diff compare"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close compare"
        className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-obsidian/80 text-slate-300 hover:bg-white/10 hover:text-white transition-colors"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
      <div
        className="max-h-[90dvh] w-full max-w-[95vw] overflow-auto rounded-xl border border-[#4b515c] bg-[#282d35] p-4 sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex flex-wrap items-baseline gap-3">
          <h3 className="font-display text-base font-bold text-white">
            Step {step.stepIndex + 1} · visual diff
          </h3>
          {step.diffPercent != null && (
            <span className="text-xs text-slate-400">
              {step.diffPercent < 0.1
                ? "≈0% changed"
                : `${step.diffPercent.toFixed(2)}% changed`}{" "}
              · {step.diffPixels?.toLocaleString() ?? 0} pixels
            </span>
          )}
        </div>

        {!hasBaseline && (
          <p className="mb-3 rounded-lg border border-white/10 bg-white/5 p-3 text-xs text-slate-400">
            No baseline available for this step. The next passing run will use
            this run's screenshot as the baseline.
          </p>
        )}

        <div className="grid gap-4 lg:grid-cols-3">
          {hasBaseline && (
            <CompareTile
              label="Baseline (last passing run)"
              accent="emerald"
              src={`${baseUrl}?kind=baseline`}
            />
          )}
          <CompareTile
            label="Current"
            accent="cyan"
            src={`${baseUrl}?kind=current`}
          />
          {hasDiff && (
            <CompareTile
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

function CompareTile({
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
      <img
        src={src}
        alt={label}
        loading="lazy"
        className="block w-full max-h-[60vh] object-contain"
      />
    </figure>
  );
}
