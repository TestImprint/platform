import { useState } from "react";

/**
 * Flow coach tab — sits alongside Steps and Replay on the flow detail
 * page. Lazy-loaded; renders nothing AI-related until the user clicks
 * "Run coach" so we don't pay for an Anthropic call on every flow page
 * load. Once results land, each insight is shown with severity color +
 * a "Jump to step" link when the insight references a specific step.
 */

type Severity = "high" | "medium" | "low";

type Insight = {
  category: string;
  severity: Severity;
  stepIndex: number | null;
  insight: string;
  suggestedChange: string;
  evidence: string;
};

type CoachResponse = {
  insights: Insight[];
  summary: string;
  runsAnalyzed: number;
};

const SEVERITY_BADGE: Record<Severity, string> = {
  high: "bg-rose-500/10 text-rose-300 border border-rose-500/30",
  medium: "bg-amber-500/10 text-amber-300 border border-amber-500/30",
  low: "bg-slate-500/10 text-slate-300 border border-slate-500/30",
};

type Props = {
  flowId: string;
  flowName: string;
};

export default function FlowCoachTab({ flowId, flowName }: Props) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CoachResponse | null>(null);

  async function runCoach() {
    setError(null);
    setResult(null);
    setRunning(true);
    try {
      const res = await fetch(`/api/flows/${flowId}/coach`, { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setResult(json as CoachResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Coach failed");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-violet-500/20 bg-gradient-to-br from-violet-500/[0.05] to-transparent p-4">
        <div className="flex items-baseline gap-2 mb-1">
          <span className="text-violet-300">✦</span>
          <h3 className="font-display text-sm font-bold text-white">
            AI test-quality coach
          </h3>
        </div>
        <p className="text-xs text-slate-400 leading-relaxed">
          Reads <strong className="text-slate-200">{flowName}</strong>&rsquo;s recorded steps along with the last 10 runs, AI failure triage, and visual-diff drift. Returns ranked, evidence-backed suggestions you can act on today.
        </p>
        {!result && (
          <button
            type="button"
            onClick={runCoach}
            disabled={running}
            className="mt-3 rounded-lg bg-violet-500 px-4 py-2 text-sm font-bold text-white hover:bg-violet-400 disabled:opacity-50"
          >
            {running ? "Analyzing…" : "Run coach"}
          </button>
        )}
        {result && (
          <button
            type="button"
            onClick={runCoach}
            disabled={running}
            className="mt-3 rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-1.5 text-xs font-bold text-violet-200 hover:bg-violet-500/20 disabled:opacity-50"
          >
            {running ? "Re-analyzing…" : "Re-run coach"}
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </div>
      )}

      {result && (
        <>
          <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 text-xs text-slate-300">
            <span className="font-bold text-cyan-300">Summary:</span> {result.summary}
            <span className="ml-2 text-slate-500">
              · grounded in {result.runsAnalyzed} run{result.runsAnalyzed === 1 ? "" : "s"}
            </span>
          </div>

          {result.insights.length === 0 ? (
            <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-6 text-center">
              <p className="text-sm font-medium text-emerald-300">
                No issues found 🎉
              </p>
              <p className="mt-1 text-xs text-slate-400">
                The flow looks healthy. Re-run after a few more runs accumulate to catch new patterns.
              </p>
            </div>
          ) : (
            <ol className="space-y-3">
              {result.insights.map((insight, i) => (
                <li
                  key={i}
                  className="rounded-xl border border-white/10 bg-white/[0.03] p-4"
                >
                  <div className="flex flex-wrap items-baseline gap-2 mb-2">
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ${SEVERITY_BADGE[insight.severity]}`}>
                      {insight.severity}
                    </span>
                    <span className="rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
                      {insight.category}
                    </span>
                    {insight.stepIndex !== null && (
                      <span className="rounded-md border border-cyan-500/20 bg-cyan-500/5 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                        Step {insight.stepIndex + 1}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-slate-200 leading-relaxed">
                    {insight.insight}
                  </p>
                  <div className="mt-3 rounded-md border border-emerald-500/20 bg-emerald-500/5 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-300 mb-0.5">
                      Suggested change
                    </p>
                    <p className="text-xs text-slate-200">{insight.suggestedChange}</p>
                  </div>
                  <details className="mt-2">
                    <summary className="cursor-pointer text-[10px] font-bold uppercase tracking-widest text-slate-500 hover:text-slate-300">
                      Evidence
                    </summary>
                    <p className="mt-1 font-mono text-[11px] text-slate-400 break-all">
                      {insight.evidence}
                    </p>
                  </details>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
}
