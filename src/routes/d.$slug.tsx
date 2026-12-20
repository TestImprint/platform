import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { fadeUp, staggerContainer } from "@/lib/motion";
import BrandLogo from "@/components/BrandLogo";

/**
 * Public workspace QA dashboard at /d/{slug}.
 *
 * Stakeholder-facing read-only view: pass rate, daily trend, suite roll-up,
 * top failing flows with AI triage summaries, visual-diff drift. Optional
 * password gate; the prompt UI handles the 401 + retry loop.
 */

type DashboardPayload = {
  workspace: { name: string };
  generatedAt: string;
  showFailureDetails: boolean;
  metrics: {
    totalRuns: number;
    passed: number;
    failed: number;
    passRate: number | null;
    meanDurationMs: number | null;
    flakeRate: number | null;
  };
  trend: Array<{ date: string; passed: number; failed: number }>;
  suites: Array<{
    id: string;
    name: string;
    passed: number;
    failed: number;
    passRate: number | null;
    flowCount: number;
  }>;
  topFailingFlows: Array<{
    id: string;
    name: string;
    failures: number;
    runs: number;
    latestTriage: { category: string; summary: string; suggestedAction: string } | null;
    latestError: string | null;
  }>;
  visualDrift: Array<{ flowId: string; flowName: string; diffPercent: number }>;
};

const TRIAGE_LABEL: Record<string, string> = {
  selector_decay: "Selector decay",
  real_regression: "Real regression",
  flake: "Flake",
  environment: "Environment",
  data: "Test data",
  unknown: "Unknown",
};

export const Route = createFileRoute("/d/$slug")({
  component: PublicDashboardPage,
});

function PublicDashboardPage() {
  const { slug } = Route.useParams();
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (pw?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/dashboard/${slug}`, {
        headers: pw ? { "X-Dashboard-Password": pw } : {},
      });
      if (res.status === 401) {
        const body = await res.json().catch(() => ({}));
        setNeedsPassword(true);
        if (pw) setError(body.error || "Wrong password");
        return;
      }
      if (res.status === 404) {
        setError("Dashboard not found or not published.");
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.error || `HTTP ${res.status}`);
        return;
      }
      const body = (await res.json()) as DashboardPayload;
      setData(body);
      setNeedsPassword(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load dashboard");
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !needsPassword && !data) {
    return (
      <div className="dark min-h-screen bg-obsidian text-slate-200 flex items-center justify-center">
        <p className="animate-pulse text-sm text-slate-500">Loading dashboard…</p>
      </div>
    );
  }

  if (needsPassword) {
    return <PasswordPrompt onSubmit={load} loading={loading} error={error} />;
  }

  if (error || !data) {
    return (
      <div className="dark min-h-screen bg-obsidian text-slate-200 flex items-center justify-center p-6">
        <div className="relative z-10 max-w-md text-center">
          <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-full border border-rose-500/30 bg-rose-500/10 text-2xl text-rose-400">
            !
          </div>
          <h1 className="font-display text-2xl font-bold text-white mb-2">
            Can&rsquo;t open this dashboard
          </h1>
          <p className="text-sm text-slate-400">{error ?? "Unknown error."}</p>
        </div>
      </div>
    );
  }

  return <DashboardBody data={data} />;
}

function PasswordPrompt({
  onSubmit,
  loading,
  error,
}: {
  onSubmit: (pw: string) => void;
  loading: boolean;
  error: string | null;
}) {
  const [pw, setPw] = useState("");
  return (
    <div className="dark min-h-screen bg-obsidian text-slate-200 flex items-center justify-center p-6">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (pw.trim()) onSubmit(pw.trim());
        }}
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-white/[0.02] p-6"
      >
        <h2 className="font-display text-lg font-bold text-white mb-1">
          🔒 This dashboard is private
        </h2>
        <p className="text-xs text-slate-400 mb-4">
          Enter the password your team shared with you.
        </p>
        <input
          type="password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          autoFocus
          className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50"
          placeholder="Password"
        />
        {error && (
          <p className="mt-2 text-xs text-rose-400">{error}</p>
        )}
        <button
          type="submit"
          disabled={!pw.trim() || loading}
          className="mt-4 w-full rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
        >
          {loading ? "Checking…" : "View dashboard"}
        </button>
      </form>
    </div>
  );
}

/* ── Body ─────────────────────────────────────────────────────────────── */

function DashboardBody({ data }: { data: DashboardPayload }) {
  const m = data.metrics;
  const passRateLabel = m.passRate == null ? "—" : `${m.passRate}%`;
  const meanDurationLabel =
    m.meanDurationMs == null ? "—" : `${(m.meanDurationMs / 1000).toFixed(1)}s`;

  return (
    <div className="dark min-h-screen bg-obsidian text-slate-200 selection:bg-cyan-500/30">
      <div className="page-noise" />

      <header className="relative z-10 border-b border-white/5 bg-obsidian/60 backdrop-blur-xl">
        <div className="mx-auto max-w-5xl px-6 py-4 flex items-center justify-between gap-4">
          <a href="/">
            <BrandLogo className="h-6 sm:h-8" />
          </a>
          <span className="hidden sm:inline text-xs text-slate-500">
            QA dashboard · public
          </span>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-5xl px-6 py-10">
        <motion.div variants={staggerContainer} initial="hidden" animate="show">
          {/* Header */}
          <motion.section variants={fadeUp}>
            <p className="eyebrow inline-block rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 mb-4 text-cyan-400">
              QA dashboard · last 30 days
            </p>
            <h1 className="font-display text-3xl font-bold text-white sm:text-4xl tracking-tight">
              {data.workspace.name}
            </h1>
            <p className="mt-2 text-xs text-slate-500">
              Updated {new Date(data.generatedAt).toLocaleString()}
            </p>
          </motion.section>

          {/* Headline metrics */}
          <motion.section
            variants={fadeUp}
            className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-4"
          >
            <MetricCard label="Total runs" value={String(m.totalRuns)} />
            <MetricCard
              label="Pass rate"
              value={passRateLabel}
              tone={
                m.passRate == null
                  ? undefined
                  : m.passRate >= 95
                    ? "good"
                    : m.passRate < 80
                      ? "bad"
                      : undefined
              }
              footer={
                m.totalRuns > 0
                  ? `${m.passed} passed · ${m.failed} failed`
                  : undefined
              }
            />
            <MetricCard
              label="Avg duration"
              value={meanDurationLabel}
            />
            <MetricCard
              label="Flake rate"
              value={m.flakeRate == null ? "—" : `${m.flakeRate}%`}
              tone={
                m.flakeRate == null
                  ? undefined
                  : m.flakeRate < 10
                    ? "good"
                    : m.flakeRate >= 30
                      ? "bad"
                      : undefined
              }
              footer="of flows are flaky"
            />
          </motion.section>

          {/* Trend */}
          <motion.section variants={fadeUp} className="mt-8">
            <article className="rounded-xl border border-white/10 bg-white/[0.03] p-5">
              <h2 className="font-display text-sm font-bold text-white mb-3">
                Daily trend
              </h2>
              <TrendBars trend={data.trend} />
            </article>
          </motion.section>

          {/* Suites */}
          {data.suites.length > 0 && (
            <motion.section variants={fadeUp} className="mt-6">
              <article className="rounded-xl border border-white/10 bg-white/[0.03] overflow-hidden">
                <div className="border-b border-white/5 px-5 py-3 bg-white/[0.02]">
                  <h2 className="font-display text-sm font-bold text-white">Suites</h2>
                </div>
                <ul className="divide-y divide-white/5">
                  {data.suites.map((s) => {
                    const total = s.passed + s.failed;
                    return (
                      <li key={s.id} className="flex items-center gap-4 px-5 py-3">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-200">
                          {s.name}
                        </span>
                        <span className="shrink-0 text-xs text-slate-500">
                          {s.flowCount} flow{s.flowCount === 1 ? "" : "s"}
                        </span>
                        <span className="shrink-0 text-xs text-slate-500 w-24 text-right">
                          {total} run{total === 1 ? "" : "s"}
                        </span>
                        <span
                          className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-bold w-16 text-center ${
                            s.passRate == null
                              ? "bg-white/5 text-slate-400"
                              : s.passRate >= 95
                                ? "bg-emerald-500/10 text-emerald-300 border border-emerald-500/20"
                                : s.passRate >= 80
                                  ? "bg-amber-500/10 text-amber-300 border border-amber-500/20"
                                  : "bg-rose-500/10 text-rose-300 border border-rose-500/20"
                          }`}
                        >
                          {s.passRate == null ? "—" : `${s.passRate}%`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </article>
            </motion.section>
          )}

          {/* Top failing flows */}
          {data.topFailingFlows.length > 0 && (
            <motion.section variants={fadeUp} className="mt-6">
              <article className="rounded-xl border border-white/10 bg-white/[0.03] overflow-hidden">
                <div className="border-b border-white/5 px-5 py-3 bg-white/[0.02] flex items-center justify-between">
                  <h2 className="font-display text-sm font-bold text-white">
                    Top failing flows
                  </h2>
                  <span className="text-[10px] uppercase tracking-widest text-slate-500">
                    Last 30 days
                  </span>
                </div>
                <ul className="divide-y divide-white/5">
                  {data.topFailingFlows.map((f) => (
                    <li key={f.id} className="px-5 py-4">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <h3 className="text-sm font-bold text-white">{f.name}</h3>
                        <span className="rounded-full bg-rose-500/10 border border-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-300">
                          {f.failures} failure{f.failures === 1 ? "" : "s"}
                        </span>
                        <span className="text-xs text-slate-500">
                          of {f.runs} run{f.runs === 1 ? "" : "s"}
                        </span>
                        {f.latestTriage && (
                          <span className="rounded-full border border-cyan-500/20 bg-cyan-500/5 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                            ✦ {TRIAGE_LABEL[f.latestTriage.category] ?? "AI triage"}
                          </span>
                        )}
                      </div>
                      {f.latestTriage && (
                        <p className="mt-2 text-xs text-slate-300 leading-relaxed">
                          <span className="font-bold text-cyan-300">Likely cause:</span>{" "}
                          {f.latestTriage.summary}
                        </p>
                      )}
                      {f.latestTriage?.suggestedAction && (
                        <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                          <span className="font-bold text-slate-300">Suggested:</span>{" "}
                          {f.latestTriage.suggestedAction}
                        </p>
                      )}
                      {f.latestError && (
                        <pre className="mt-2 overflow-x-auto rounded-md border border-white/5 bg-obsidian/40 px-2.5 py-1.5 text-[11px] font-mono text-slate-400 whitespace-pre-wrap break-all">
                          {f.latestError}
                        </pre>
                      )}
                    </li>
                  ))}
                </ul>
              </article>
            </motion.section>
          )}

          {/* Visual drift */}
          {data.visualDrift.length > 0 && (
            <motion.section variants={fadeUp} className="mt-6">
              <article className="rounded-xl border border-white/10 bg-white/[0.03] overflow-hidden">
                <div className="border-b border-white/5 px-5 py-3 bg-white/[0.02]">
                  <h2 className="font-display text-sm font-bold text-white">
                    Visual drift
                  </h2>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Flows where the UI looks visibly different from the previous baseline.
                  </p>
                </div>
                <ul className="divide-y divide-white/5">
                  {data.visualDrift.map((d) => (
                    <li
                      key={d.flowId}
                      className="flex items-center gap-3 px-5 py-3"
                    >
                      <span className="min-w-0 flex-1 truncate text-sm text-slate-200">
                        {d.flowName}
                      </span>
                      <span
                        className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-bold ${
                          d.diffPercent < 5
                            ? "bg-amber-500/10 text-amber-300 border border-amber-500/20"
                            : "bg-rose-500/10 text-rose-300 border border-rose-500/20"
                        }`}
                      >
                        Δ {d.diffPercent.toFixed(1)}%
                      </span>
                    </li>
                  ))}
                </ul>
              </article>
            </motion.section>
          )}

          {/* Empty state when there's nothing yet */}
          {data.metrics.totalRuns === 0 && (
            <motion.section variants={fadeUp} className="mt-8">
              <div className="rounded-xl border border-white/10 bg-white/[0.02] px-6 py-10 text-center">
                <p className="text-sm text-slate-400">
                  No runs in the last 30 days. Once tests start running this dashboard will fill in.
                </p>
              </div>
            </motion.section>
          )}
        </motion.div>
      </main>
    </div>
  );
}

function MetricCard({
  label,
  value,
  tone,
  footer,
}: {
  label: string;
  value: string;
  tone?: "good" | "bad";
  footer?: string;
}) {
  const valueClass =
    tone === "good"
      ? "text-emerald-400"
      : tone === "bad"
        ? "text-rose-400"
        : "text-white";
  return (
    <article className="rounded-xl border border-white/10 bg-white/[0.03] p-5">
      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500">
        {label}
      </p>
      <p className={`mt-1 text-3xl font-display font-bold ${valueClass}`}>
        {value}
      </p>
      {footer && <p className="mt-1 text-[11px] text-slate-500">{footer}</p>}
    </article>
  );
}

/**
 * Small inline trend chart — daily passed (green) + failed (rose) bars
 * stacked. Built without a charting library so the public route stays
 * lean.
 */
function TrendBars({ trend }: { trend: DashboardPayload["trend"] }) {
  // Find the max stacked count for scaling. Min 1 to avoid divide-by-zero
  // when the entire window is empty.
  const max = useMemo(() => {
    let m = 1;
    for (const day of trend) {
      if (day.passed + day.failed > m) m = day.passed + day.failed;
    }
    return m;
  }, [trend]);
  return (
    <div>
      <div className="flex items-end gap-0.5 h-24">
        {trend.map((day) => {
          const total = day.passed + day.failed;
          const passedPct = total === 0 ? 0 : (day.passed / max) * 100;
          const failedPct = total === 0 ? 0 : (day.failed / max) * 100;
          return (
            <div
              key={day.date}
              className="group relative flex-1 flex flex-col-reverse"
              title={`${day.date} · ${day.passed} passed · ${day.failed} failed`}
            >
              <div
                className="bg-emerald-500/70 rounded-t-sm"
                style={{ height: `${passedPct}%` }}
              />
              <div
                className="bg-rose-500/70"
                style={{ height: `${failedPct}%` }}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500">
        <span>{trend[0]?.date}</span>
        <span>{trend[trend.length - 1]?.date}</span>
      </div>
    </div>
  );
}
