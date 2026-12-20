import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { suitesQueryOptions } from "@/lib/api";

/**
 * Find-duplicates dialog. Two phases:
 *
 *   1. Scan — user picks scope (all active cases or a specific suite),
 *      we POST /api/test-cases/dedup/scan, render returned clusters.
 *   2. Review + merge — user picks which cluster(s) to merge, we POST
 *      /api/test-cases/dedup/merge for each. Successful merges hide the
 *      cluster locally; failures surface inline.
 *
 * Caps at 200 cases scanned per call (the server enforces this). For
 * larger workspaces we surface the cap and recommend filtering by
 * suite. After merging, the user can re-scan to find further clusters.
 */

type Cluster = {
  clusterId: number;
  memberIds: string[];
  suggestedCanonicalId: string;
  rationale: string;
  confidence: number;
};

type ScanResponse = {
  clusters: Cluster[];
  notes: string;
  scanned: number;
};

type Member = {
  id: string;
  title: string;
  description: string | null;
  priority: string;
  tags: string[];
};

const PRIORITY_BADGE: Record<string, string> = {
  critical: "bg-rose-500/10 text-rose-300 border border-rose-500/30",
  high: "bg-amber-500/10 text-amber-300 border border-amber-500/30",
  medium: "bg-cyan-500/10 text-cyan-300 border border-cyan-500/30",
  low: "bg-slate-500/10 text-slate-300 border border-slate-500/30",
};

type Props = {
  // Map of testCaseId → metadata, supplied by the parent so the dialog
  // can render member previews without an extra round-trip per case.
  // Members not in the map render with just the id.
  cases: Map<string, Member>;
  onClose: () => void;
  canMerge: boolean;
  onMerged: () => void;
};

export default function DedupTestCasesDialog({ cases, canMerge, onClose, onMerged }: Props) {
  const { data: suites = [] } = useQuery(suitesQueryOptions());
  const [suiteId, setSuiteId] = useState<string>("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [result, setResult] = useState<ScanResponse | null>(null);
  // Per-cluster state: which canonical id is selected (defaults to the
  // model's suggestion), merge-busy flag, merge error.
  const [chosenCanonical, setChosenCanonical] = useState<Record<number, string>>({});
  const [mergeBusy, setMergeBusy] = useState<Record<number, boolean>>({});
  const [mergeError, setMergeError] = useState<Record<number, string>>({});
  const [merged, setMerged] = useState<Set<number>>(new Set());

  async function scan() {
    setScanError(null);
    setResult(null);
    setMerged(new Set());
    setMergeError({});
    setMergeBusy({});
    setChosenCanonical({});
    setScanning(true);
    try {
      const res = await fetch("/api/test-cases/dedup/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(suiteId ? { suiteId } : {}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setResult(json as ScanResponse);
      // Pre-select the model's suggested canonical for each cluster.
      const map: Record<number, string> = {};
      for (const c of json.clusters as Cluster[]) {
        map[c.clusterId] = c.suggestedCanonicalId;
      }
      setChosenCanonical(map);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Scan failed");
    } finally {
      setScanning(false);
    }
  }

  async function mergeCluster(cluster: Cluster) {
    const canonicalId = chosenCanonical[cluster.clusterId];
    if (!canonicalId) return;
    setMergeError((prev) => ({ ...prev, [cluster.clusterId]: "" }));
    setMergeBusy((prev) => ({ ...prev, [cluster.clusterId]: true }));
    try {
      const res = await fetch("/api/test-cases/dedup/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          canonicalId,
          memberIds: cluster.memberIds,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setMerged((prev) => new Set(prev).add(cluster.clusterId));
      onMerged();
    } catch (err) {
      setMergeError((prev) => ({
        ...prev,
        [cluster.clusterId]:
          err instanceof Error ? err.message : "Merge failed",
      }));
    } finally {
      setMergeBusy((prev) => ({ ...prev, [cluster.clusterId]: false }));
    }
  }

  const visibleClusters = result
    ? result.clusters.filter((c) => !merged.has(c.clusterId))
    : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/85 backdrop-blur-sm p-4"
      onClick={onClose}
      role="dialog"
      aria-label="Find duplicate test cases"
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 bg-obsidian p-6 shadow-[0_24px_80px_rgba(0,0,0,0.6)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h3 className="font-display text-lg font-bold text-white">
              ✦ Find duplicate test cases
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              AI groups cases that cover the same scenario.{!canMerge && " Merging requires permission to delete test cases."}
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

        {/* Scan controls */}
        {!result && (
          <div className="space-y-3">
            <div>
              <label htmlFor="dedup-suite" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
                Scope
              </label>
              <select
                id="dedup-suite"
                value={suiteId}
                onChange={(e) => setSuiteId(e.target.value)}
                className="w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500/50"
              >
                <option value="" className="bg-slate-900">All active test cases</option>
                {suites.map((s) => (
                  <option key={s.id} value={s.id} className="bg-slate-900">
                    Suite: {s.name}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-500">
                Capped at 200 cases per scan. For larger libraries, scope to one suite at a time.
              </p>
            </div>
            {scanError && (
              <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                {scanError}
              </p>
            )}
            <button
              type="button"
              onClick={scan}
              disabled={scanning}
              className="rounded-lg bg-cyan-500 px-5 py-2.5 text-sm font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
            >
              {scanning ? "Scanning…" : "Scan for duplicates"}
            </button>
          </div>
        )}

        {/* Result panel */}
        {result && (
          <div className="space-y-3">
            <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 text-xs text-slate-300">
              <span className="font-bold text-cyan-300">Notes:</span> {result.notes}
              <span className="ml-2 text-slate-500">· scanned {result.scanned} test cases</span>
            </div>

            {visibleClusters.length === 0 && (
              <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-6 text-center">
                <p className="text-sm font-medium text-emerald-300">
                  {result.clusters.length === 0
                    ? "No duplicates found 🎉"
                    : "All identified clusters merged."}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {result.clusters.length === 0
                    ? "Every case in scope covers a distinct scenario."
                    : "Run again to find more duplicates if there are any."}
                </p>
              </div>
            )}

            {visibleClusters.map((cluster) => {
              const canonicalId = chosenCanonical[cluster.clusterId];
              const busy = mergeBusy[cluster.clusterId] === true;
              const err = mergeError[cluster.clusterId];
              const confidencePct = Math.round(cluster.confidence * 100);
              const confTone =
                cluster.confidence >= 0.85
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                  : cluster.confidence >= 0.7
                    ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                    : "bg-slate-500/15 text-slate-300 border-slate-500/30";
              return (
                <article
                  key={cluster.clusterId}
                  className="rounded-xl border border-white/10 bg-white/[0.03] p-4"
                >
                  <div className="flex items-baseline gap-2 mb-2">
                    <span className="font-bold text-cyan-300 text-[10px] uppercase tracking-widest">
                      Cluster of {cluster.memberIds.length}
                    </span>
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${confTone}`}>
                      {confidencePct}%
                    </span>
                  </div>
                  <p className="text-xs italic text-slate-300 mb-3">
                    {cluster.rationale}
                  </p>

                  <div className="space-y-1.5">
                    {cluster.memberIds.map((id) => {
                      const m = cases.get(id);
                      const isCanonical = canonicalId === id;
                      return (
                        <label
                          key={id}
                          className={`flex items-start gap-3 rounded-md border p-2 cursor-pointer transition-colors ${
                            isCanonical
                              ? "border-cyan-500/40 bg-cyan-500/[0.06]"
                              : "border-white/10 bg-obsidian/40 hover:bg-white/[0.05]"
                          }`}
                        >
                          <input
                            type="radio"
                            name={`canonical-${cluster.clusterId}`}
                            disabled={!canMerge}
                            checked={isCanonical}
                            onChange={() =>
                              setChosenCanonical((prev) => ({
                                ...prev,
                                [cluster.clusterId]: id,
                              }))
                            }
                            className="mt-1 h-3.5 w-3.5 accent-cyan-500"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline gap-1.5">
                              <span className="text-sm text-white">
                                {m?.title ?? `(missing case ${id.slice(-8)})`}
                              </span>
                              {m && (
                                <span
                                  className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-widest ${PRIORITY_BADGE[m.priority] ?? ""}`}
                                >
                                  {m.priority}
                                </span>
                              )}
                              {isCanonical && (
                                <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[9px] font-bold text-cyan-300">
                                  KEEP
                                </span>
                              )}
                            </div>
                            {m?.description && (
                              <p className="mt-0.5 text-[11px] text-slate-400 line-clamp-2">
                                {m.description}
                              </p>
                            )}
                            {m && m.tags.length > 0 && (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {m.tags.slice(0, 4).map((t) => (
                                  <span
                                    key={t}
                                    className="rounded bg-white/5 px-1.5 py-0.5 text-[9px] font-medium text-slate-400"
                                  >
                                    {t}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>

                  {err && (
                    <p className="mt-2 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300">
                      {err}
                    </p>
                  )}

                  <div className="mt-3 flex justify-end">
                    <button
                      type="button"
                      onClick={() => mergeCluster(cluster)}
                      disabled={!canMerge || busy}
                      className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
                    >
                      {busy
                        ? "Merging…"
                        : `Merge into "${cases.get(canonicalId)?.title.slice(0, 30) ?? "selected"}"`}
                    </button>
                  </div>
                </article>
              );
            })}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setResult(null);
                  setMerged(new Set());
                }}
                className="rounded-lg border border-white/10 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-white/5"
              >
                Scan again
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold !text-slate-900 hover:bg-cyan-400"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
