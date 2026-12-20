import { useProjects } from "@/components/Projects";
import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  dataSetsQueryOptions,
  flowFragmentsQueryOptions,
  qualityOverviewQueryOptions,
  runsQueryOptions,
  visualReviewsQueryOptions,
  type QualityPolicy,
  type QualityOverview,
} from "@/lib/api";
import { fetchJson } from "@/lib/fetch-json";
import FailureInbox from "./FailureInbox";
import Icon from "./navbar/Icon";
import "./failure-inbox/inbox.css";
import "./quality-center.css";
import { SecurityHistory, SecurityPolicy } from "./SecurityPolicy";
import type { QualityTab } from "@/routes/dashboard/quality";

const tabs: Array<{ id: QualityTab; label: string }> = [
  { id: "overview", label: "Signal" },
  { id: "reviews", label: "Visual review" },
  { id: "incidents", label: "Failure inbox" },
  { id: "compare", label: "Compare" },
  { id: "policies", label: "Quality gates" },
  { id: "library", label: "Test library" },
  { id: "admin", label: "Control plane" },
];

async function mutateJson<T>(url: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || `Request failed (${response.status})`);
  }
  return response.status === 204 ? (undefined as T) : response.json();
}

function timeAgo(value: string | null): string {
  if (!value) return "never";
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

function formatDuration(value: number): string {
  return value < 1000 ? `${value}ms` : `${(value / 1000).toFixed(1)}s`;
}

function statusTone(status: string): string {
  if (["passed", "approved", "resolved", "online"].includes(status)) {
    return "border-emerald-400/20 bg-emerald-400/10 text-emerald-300";
  }
  if (["failed", "error", "rejected", "offline"].includes(status)) {
    return "border-rose-400/20 bg-rose-400/10 text-rose-300";
  }
  return "border-amber-400/20 bg-amber-400/10 text-amber-200";
}

function StatusPill({ value }: { value: string }) {
  return (
    <span className={`inline-flex rounded-full border px-2 py-1 text-[10px] font-bold uppercase tracking-[0.14em] ${statusTone(value)}`}>
      {value.replaceAll("_", " ")}
    </span>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.015] px-6 py-12 text-center text-sm text-slate-500">
      {children}
    </div>
  );
}

function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <section className={`qc-panel rounded-xl border border-white/10 bg-[var(--workspace-panel)] ${className}`}>
      {children}
    </section>
  );
}

export default function QualityCenterClient({ tab, cluster }: { tab: QualityTab; cluster?: string }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const client = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const { data: overview, isLoading, error } = useQuery(qualityOverviewQueryOptions());
  const inbox = tab === "incidents";
  const rate = overview?.scorecard.totalRuns ? Math.round(overview.scorecard.passRate * 100) : null;
  const activeTab = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const button = activeTab.current;
    if (button && button.parentElement && button.parentElement.scrollWidth > button.parentElement.clientWidth) {
      button.scrollIntoView({ inline: "center", block: "nearest" });
    }
  }, [tab]);

  async function refresh() {
    setRefreshing(true);
    try {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["quality"] }),
        client.invalidateQueries({ queryKey: ["defects"] }),
        client.invalidateQueries({ queryKey: ["runs"] }),
      ]);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="quality-workspace" data-section={tab}>
      <header className="qc-heading">
        <h1 className="font-display">{tab === "overview" ? "Quality Center" : tabs.find(item=>item.id===tab)?.label}</h1>
        {overview && <Link className="qc-rate" to="/dashboard/quality" search={{tab:"overview"}}
          title={overview.scorecard.passed + " passed out of " + overview.scorecard.totalRuns + " runs"}>
          <svg aria-hidden="true" viewBox="0 0 32 32" width="29" height="29" fill="none" strokeWidth="3.5">
            <circle cx="16" cy="16" r="13" stroke="var(--workspace-border)"/>
            {rate !== null && <circle cx="16" cy="16" r="13" stroke="var(--workspace-accent)" strokeLinecap="round"
              pathLength="100" strokeDasharray={rate + " 100"} transform="rotate(-90 16 16)"/>}
          </svg>
          <strong>{rate === null ? "—" : rate+"%"}</strong>
          <span>{overview.periodDays}-day pass rate</span>
        </Link>}
        <button type="button" className="qc-refresh" aria-label={inbox ? "Refresh inbox" : "Refresh quality data"} title="Refresh"
          onClick={refresh} disabled={refreshing}><Icon name="refresh" /></button>
      </header>
      <nav aria-label="Quality Center sections" className="qc-sections">
        {tabs.map(item => (
          <button key={item.id} type="button" ref={tab===item.id ? activeTab : undefined}
            onClick={() => void navigate({ to: "/dashboard/quality", search: { tab: item.id } })}
            aria-pressed={tab === item.id}>{item.label}</button>
        ))}
      </nav>
      {!inbox && isLoading && <Empty>Reading quality signals…</Empty>}
      {!inbox && error && <Empty>{error instanceof Error ? error.message : "Quality data is unavailable."}</Empty>}
      {inbox && <FailureInbox key={user?.activeWorkspace?.id} initialCluster={cluster} />}
      {overview && tab === "overview" && <OverviewTab overview={overview} />}
      {overview && tab === "reviews" && <ReviewsTab />}
      {overview && tab === "compare" && <CompareTab />}
      {overview && tab === "policies" && <PoliciesTab initial={overview.policy} />}
      {overview && tab === "library" && <LibraryTab />}
      {overview && tab === "admin" && <AdminTab agents={overview.agents} />}
    </div>
  );
}

function OverviewTab({ overview }: { overview: QualityOverview }) {
  const score = overview.scorecard;
  const issues = [
    ["Visual changes", score.pendingVisual, "bg-amber-400"],
    ["Accessibility violations", score.accessibilityViolations, "bg-violet-400"],
    ["Performance budget failures", score.budgetFailures, "bg-rose-400"],
    ["Quarantined runs", score.quarantinedRuns, "bg-cyan-400"],
  ] as const;
  const scale = Math.max(1, ...issues.map(([, value]) => value));
  return (
    <div className="signal-view">
      <Panel className="signal-metrics">
        <Link to="/dashboard/runs" search={{days:30}}>
          <span>Runs in {overview.periodDays} days</span>
          <strong>{score.totalRuns.toLocaleString()}</strong>
          <small>{score.passed} passed</small>
        </Link>
        <div>
          <span>Failures and errors</span><strong className="text-rose-400">{score.failed}</strong>
          <small>Last {overview.periodDays} days</small>
        </div>
        <div>
          <span>Average duration</span>
          <strong>{score.averageDuration ? formatDuration(score.averageDuration) : "—"}</strong>
          <small>Per run</small>
        </div>
        <Link to="/dashboard/quality" search={{tab:"reviews"}}>
          <span>Visual review</span>
          <strong className="text-amber-300">{score.pendingVisual}</strong>
          <small>Awaiting a decision →</small>
        </Link>
      </Panel>
      <Panel>
        <header>
          <h2>Unresolved failures</h2>
          <Link to="/dashboard/quality" search={{tab:"incidents"}}>View inbox →</Link>
        </header>
        {overview.clusters.length === 0 ? <Empty>No open failures.</Empty> : overview.clusters.map(cluster =>
          <Link key={cluster.id} className="signal-failure" to="/dashboard/quality" search={{tab:"incidents",cluster:cluster.id}}>
            <span aria-hidden="true" />
            <div><strong>{cluster.title}</strong>
              <p>{cluster.category.replaceAll("_"," ").toLowerCase()} · Last seen {timeAgo(cluster.lastSeenAt)}</p>
            </div>
            <small>×{cluster.occurrences}</small>
            <Icon name="next"/>
          </Link>
        )}
      </Panel>
      <Panel>
        <header><h2>Quality checks</h2><Link to="/dashboard/quality" search={{tab:"policies"}}>Quality gates →</Link></header>
        {issues.map(([label,value,color]) => <div key={label} className="signal-measure">
          <div><span>{label}</span><strong>{value}</strong></div>
          <div className="signal-track"><span className={color} style={{width: (value / scale * 100) + "%"}} /></div>
        </div>)}
        <p className="signal-note">{score.flakyCases} flaky {score.flakyCases===1 ? "case" : "cases"}</p>
      </Panel>
      <Panel>
        <header><h2>Recent activity</h2></header>
        {overview.recentAudits.length === 0 ? <Empty>No audit activity yet.</Empty> :
          overview.recentAudits.map(event => <div className="signal-row" key={event.id}>
            <div><strong>{event.action}</strong><p>{event.actorEmail || "System"} · {event.targetType}</p></div>
            <time dateTime={event.createdAt}>{timeAgo(event.createdAt)}</time>
          </div>)}
      </Panel>
      <Panel>
        <header><h2>Private runners</h2><Link to="/dashboard/locations">Locations →</Link></header>
        {!overview.agents.length ? <Empty>No private runners enrolled.</Empty> : overview.agents.map(agent=>
          <div key={agent.id} className="signal-row">
            <div><strong>{agent.name}</strong><p>{agent.capabilities.join(" · ") || "General purpose"} · {agent.currentJobs}/{agent.maxConcurrency} jobs</p></div>
            <StatusPill value={agent.status}/>
          </div>
        )}
      </Panel>
    </div>
  );
}

function ReviewImages({runId,stepIndex}:{runId:string;stepIndex:number}) {
  const [view, setView] = useState<"Both"|"Baseline"|"Current">("Both");
  return (
    <div className="review-images">
      <div role="group" aria-label="Screenshot layout">
        {(["Both","Baseline","Current"] as const).map(option=>
          <button type="button" key={option} aria-pressed={view===option} onClick={()=>setView(option)}>{option==="Both"?"Side by side":option}</button>)}
      </div>
      <div className="review-pair" data-view={view}>
        {(["Baseline","Current"] as const).filter(kind=>view==="Both" || view===kind).map(kind=> {
          const src = "/api/runs/"+encodeURIComponent(runId)+"/steps/"+stepIndex+"/image?kind="+kind.toLowerCase();
          return <figure key={kind}>
            <figcaption>{kind}<a href={src} target="_blank" rel="noopener noreferrer">Full size <Icon name="external"/></a></figcaption>
            <img src={src} alt={kind+" for step "+(stepIndex+1)} loading="lazy" />
          </figure>
        })}
      </div>
    </div>
  );
}

function ReviewsTab() {
  const { user } = useAuth();
  const canReview = can(user?.activeWorkspace, "runs:review");
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery(visualReviewsQueryOptions(useProjects().projectId));
  const review = useMutation({
    mutationFn: ({ runId, stepId, decision, promoteBaseline }: { runId: string; stepId: string; decision: string; promoteBaseline: boolean }) =>
      mutateJson(`/api/quality/visual-reviews/${runId}/steps/${encodeURIComponent(stepId)}`, "POST", { decision, promoteBaseline, ignoreRegions: [] }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["quality", "visual-reviews"] }),
        queryClient.invalidateQueries({ queryKey: ["quality", "overview"] }),
      ]);
    },
  });
  if (isLoading) return <Empty>Loading visual evidence…</Empty>;
  if (error) return <p role="alert">Couldn’t load visual reviews. Refresh to try again.</p>;
  if (!data?.items.length) return <Empty>No visual changes are waiting for review.</Empty>;
  return (
    <div className="grid gap-5">
      {review.error && <p className="rounded-xl border border-rose-400/20 bg-rose-400/10 px-4 py-3 text-xs text-rose-300">{review.error.message}</p>}
      {data.items.map((run) => (
        <Panel key={run.id} className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-3 border-b border-white/[0.06] px-5 py-4">
            <div className="min-w-0 flex-1"><p className="break-words font-semibold text-white">{run.flow.name}</p><p className="mt-1 text-xs text-slate-400">{run.environment} · {run.browser} · {timeAgo(run.createdAt)}</p></div>
            <Link to="/dashboard/runs/$id" params={{ id: run.id }} className="text-xs text-cyan-300">Inspect run →</Link>
          </div>
          <div className="review-steps">
            {run.stepResults.map(step => (
              <article key={step.id}>
                <div className="review-info">
                  <strong>Step {step.stepIndex + 1} · {step.action}</strong>
                  {step.selector && <code>{step.selector}</code>}
                  <span>{step.diffPercent == null ? "No difference score" : step.diffPercent.toFixed(2) + "% changed"}</span>
                </div>
                <ReviewImages runId={run.id} stepIndex={step.stepIndex}/>
                <div className="review-actions">
                  <button type="button" disabled={!canReview || review.isPending} onClick={() => review.mutate({ runId: run.id, stepId: step.stepId, decision: "rejected", promoteBaseline: false })}>Reject</button>
                  <button type="button" disabled={!canReview || review.isPending} onClick={() => review.mutate({ runId: run.id, stepId: step.stepId, decision: "approved", promoteBaseline: true })}>Approve baseline</button>
                </div>
              </article>
            ))}
          </div>
        </Panel>
      ))}
    </div>
  );
}

function CompareTab() {
  const recent = useQuery(runsQueryOptions({limit: 30}));
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const [comparison, setComparison] = useState<any>(null);
  const compare = useMutation({
    mutationFn: () => fetchJson<any>(`/api/quality/compare?left=${encodeURIComponent(left)}&right=${encodeURIComponent(right)}`),
    onSuccess: setComparison,
  });
  return (
    <div className="grid gap-5">
      <Panel className="p-6">
        <h2 className="font-display text-lg font-semibold text-white">Compare runs</h2>
        <p className="mt-1 text-sm text-slate-400">Choose two recent runs or paste their IDs to compare step results and timing.</p>
        <datalist id="quality-runs">
          {recent.data?.map(run => <option key={run.id} value={run.id}>
            {run.flow?.name} · {run.status} · {new Date(run.createdAt).toLocaleString()}
          </option>)}
        </datalist>
        <form className="quality-compare" onSubmit={event=>{event.preventDefault(); if (left && right && !compare.isPending) compare.mutate()}}>
          <label>Baseline run ID<input list="quality-runs" value={left} disabled={compare.isPending} onChange={event=>{setLeft(event.target.value.trim());setComparison(null)}} placeholder="Baseline run ID" /></label>
          <label>Candidate run ID<input list="quality-runs" value={right} disabled={compare.isPending} onChange={event=>{setRight(event.target.value.trim());setComparison(null)}} placeholder="Candidate run ID" /></label>
          <button type="submit" disabled={!left || !right || compare.isPending}>{compare.isPending ? "Comparing…" : "Compare"}</button>
        </form>
        {compare.error && <p className="mt-3 text-xs text-rose-300">{compare.error.message}</p>}
      </Panel>
      {comparison && (
        <Panel className="overflow-hidden">
          <div className="grid gap-4 border-b border-white/[0.06] p-5 sm:grid-cols-3">
            <div><p className="text-[10px] uppercase tracking-wider text-slate-600">Status changed</p><p className="mt-1 text-lg font-semibold text-white">{comparison.summary.statusChanged ? "Yes" : "No"}</p></div>
            <div><p className="text-[10px] uppercase tracking-wider text-slate-600">Duration delta</p><p className="mt-1 text-lg font-semibold text-cyan-300">{formatDuration(comparison.summary.durationDelta)}</p></div>
            <div><p className="text-[10px] uppercase tracking-wider text-slate-600">Changed steps</p><p className="mt-1 text-lg font-semibold text-amber-300">{comparison.summary.changedSteps}</p></div>
          </div>
          <div className="max-h-[560px] overflow-auto [content-visibility:auto]">
            {comparison.steps.map((step: any) => (
              <div key={step.stepId} className="grid grid-cols-[60px_1fr_auto_auto] items-center gap-3 border-b border-white/[0.04] px-5 py-3 text-xs">
                <span className="font-mono text-slate-600">#{step.stepIndex + 1}</span><span className="truncate text-slate-300">{step.action}</span><span className={step.statusChanged ? "text-amber-300" : "text-slate-600"}>{step.left?.status || "—"} → {step.right?.status || "—"}</span><span className="font-mono text-slate-500">{step.durationDelta > 0 ? "+" : ""}{step.durationDelta}ms</span>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}

// The overview also carries database IDs and timestamps. The policy endpoint
// only accepts fields the member can edit.
function editablePolicy(policy: QualityPolicy): QualityPolicy {
  const {
    retryLimit, retryOnlyFlaky, flakeThreshold, autoQuarantine, visualThreshold, requireVisualApproval,
    accessibilityEnabled, accessibilityStandard, performanceEnabled, performanceBudgets,
    retentionDays, securityMode, securityChecks,
  } = policy;
  return {
    retryLimit, retryOnlyFlaky, flakeThreshold, autoQuarantine, visualThreshold, requireVisualApproval,
    accessibilityEnabled, accessibilityStandard, performanceEnabled, performanceBudgets,
    retentionDays, securityMode, securityChecks,
  };
}

function PoliciesTab({ initial }: { initial: QualityPolicy }) {
  const { user } = useAuth();
  const canManage = can(user?.activeWorkspace, "quality:manage");
  const queryClient = useQueryClient();
  const [policy, setDraft] = useState(initial);
  useEffect(() => setDraft(initial), [initial]);
  const save = useMutation({
    mutationFn: () => mutateJson<QualityPolicy>("/api/quality/policy", "PUT", editablePolicy(policy)),
    onSuccess: async (next) => {
      setDraft(next);
      await queryClient.invalidateQueries({ queryKey: ["quality", "overview"] });
    },
  });
  const setPolicy = (next: QualityPolicy) => {
    save.reset();
    setDraft(next.securityMode === "off" && !next.securityChecks.length ? { ...next, securityChecks: initial.securityChecks } : next);
  };
  const toggle = (key: keyof QualityPolicy) => setPolicy({ ...policy, [key]: !policy[key] });
  return (
    <>
    <fieldset disabled={!canManage || save.isPending} className="grid min-w-0 gap-5 xl:grid-cols-2">
      <SecurityPolicy policy={policy} onChange={setPolicy} canManage={canManage} />
      <Panel className="p-6">
        <p className="font-display text-lg font-semibold text-white">Execution resilience</p>
        <div className="mt-5 grid gap-5">
          <NumberField label="Retry attempts" value={policy.retryLimit} min={0} max={5} onChange={(value) => setPolicy({ ...policy, retryLimit: value })} />
          <NumberField label="Flake threshold (%)" value={Math.round(policy.flakeThreshold * 100)} min={0} max={100} onChange={(value) => setPolicy({ ...policy, flakeThreshold: value / 100 })} />
          <Toggle label="Retry only known flaky flows" checked={policy.retryOnlyFlaky} onChange={() => toggle("retryOnlyFlaky")} />
          <Toggle label="Auto-quarantine confirmed flakes" checked={policy.autoQuarantine} onChange={() => toggle("autoQuarantine")} />
        </div>
      </Panel>
      <Panel className="p-6">
        <p className="font-display text-lg font-semibold text-white">Visual contract</p>
        <div className="mt-5 grid gap-5">
          <NumberField label="Pixel change threshold (%)" value={Number((policy.visualThreshold * 100).toFixed(2))} min={0} max={100} step={0.01} onChange={(value) => setPolicy({ ...policy, visualThreshold: value / 100 })} />
          <Toggle label="Require human approval" checked={policy.requireVisualApproval} onChange={() => toggle("requireVisualApproval")} />
          <NumberField label="Artifact retention (days)" value={policy.retentionDays} min={7} max={3650} onChange={(value) => setPolicy({ ...policy, retentionDays: value })} />
        </div>
      </Panel>
      <Panel className="p-6">
        <p className="font-display text-lg font-semibold text-white">Accessibility gate</p>
        <div className="mt-5 grid gap-5">
          <Toggle label="Run axe after every flow" checked={policy.accessibilityEnabled} onChange={() => toggle("accessibilityEnabled")} />
          <label className="grid gap-2 text-xs text-slate-400">Standard<select value={policy.accessibilityStandard} onChange={(event) => setPolicy({ ...policy, accessibilityStandard: event.target.value as QualityPolicy["accessibilityStandard"] })} className="rounded-xl border border-white/10 bg-[#101218] px-3 py-3 text-white outline-none"><option value="wcag2a">WCAG 2.0 A</option><option value="wcag2aa">WCAG 2.0 AA</option><option value="wcag21aa">WCAG 2.1 AA</option><option value="wcag22aa">WCAG 2.2 AA</option></select></label>
        </div>
      </Panel>
      <Panel className="p-6">
        <p className="font-display text-lg font-semibold text-white">Performance gate</p>
        <div className="mt-5 grid gap-5">
          <Toggle label="Enforce navigation budgets" checked={policy.performanceEnabled} onChange={() => toggle("performanceEnabled")} />
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="LCP (ms)" value={policy.performanceBudgets.lcp ?? 2500} min={100} max={60000} onChange={(value) => setPolicy({ ...policy, performanceBudgets: { ...policy.performanceBudgets, lcp: value } })} />
            <NumberField label="CLS" value={policy.performanceBudgets.cls ?? 0.1} min={0} max={5} step={0.01} onChange={(value) => setPolicy({ ...policy, performanceBudgets: { ...policy.performanceBudgets, cls: value } })} />
          </div>
        </div>
      </Panel>
      <div className="xl:col-span-2 flex items-center justify-end gap-3">
        {save.error && <span role="alert" className="text-xs text-rose-300">{save.error.message}</span>}
        {save.isSuccess && <span role="status" className="text-xs text-emerald-300">Policy saved</span>}
        <button type="button" disabled={save.isPending || !policy.securityChecks.length} onClick={() => save.mutate()} className="shrink-0 rounded-xl bg-cyan-400 px-6 py-3 text-xs font-bold text-slate-950 hover:bg-cyan-300 disabled:opacity-50">{save.isPending ? "Saving…" : "Publish policy"}</button>
      </div>
    </fieldset>
    <SecurityHistory workspaceId={user?.activeWorkspace?.id} timeAgo={timeAgo} />
    </>
  );
}

function NumberField({ label, value, onChange, min, max, step = 1 }: { label: string; value: number; onChange: (value: number) => void; min: number; max: number; step?: number }) {
  return <label className="grid gap-2 text-xs text-slate-400">{label}<input type="number" value={value} min={min} max={max} step={step} onChange={(event) => onChange(Number(event.target.value))} className="rounded-xl border border-white/10 bg-black/20 px-3 py-3 font-mono text-white outline-none focus:border-cyan-400" /></label>;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return <button type="button" role="switch" aria-checked={checked} onClick={onChange} className="flex items-center justify-between gap-4 text-left text-sm text-slate-300"><span>{label}</span><span className={`relative h-6 w-11 rounded-full transition ${checked ? "bg-cyan-400" : "bg-white/10"}`}><span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition ${checked ? "left-6" : "left-1"}`} /></span></button>;
}

function LibraryTab() {
  const { user } = useAuth();
  const canWrite = can(user?.activeWorkspace, "flows:write");
  const queryClient = useQueryClient();
  const { data: fragments = [] } = useQuery(flowFragmentsQueryOptions());
  const { data: dataSets = [] } = useQuery(dataSetsQueryOptions());
  const [fragmentName, setFragmentName] = useState("");
  const [fragmentSteps, setFragmentSteps] = useState('[{"id":"login","action":"click","selector":"[data-testid=login]"}]');
  const [dataName, setDataName] = useState("");
  const [csv, setCsv] = useState("email,plan\nqa@example.com,pro");
  const createFragment = useMutation({
    mutationFn: () => mutateJson("/api/quality/fragments", "POST", { name: fragmentName, steps: JSON.parse(fragmentSteps) }),
    onSuccess: async () => { setFragmentName(""); await queryClient.invalidateQueries({ queryKey: ["quality", "fragments"] }); },
  });
  const createData = useMutation({
    mutationFn: () => mutateJson("/api/quality/datasets", "POST", { name: dataName, csv }),
    onSuccess: async () => { setDataName(""); await queryClient.invalidateQueries({ queryKey: ["quality", "datasets"] }); },
  });
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Panel className="p-6">
        <div className="flex items-center justify-between"><div><h2 className="font-display text-lg font-semibold text-white">Reusable fragments</h2><p className="mt-1 text-xs text-slate-500">Versioned setup and domain actions shared across flows.</p></div><span className="font-mono text-xs text-cyan-300">{fragments.length}</span></div>
        <div className="mt-5 grid gap-2 max-h-64 overflow-auto">
          {fragments.map((fragment) => <div key={fragment.id} className="rounded-xl border border-white/[0.06] px-4 py-3 [content-visibility:auto]"><div className="flex justify-between"><p className="text-sm text-white">{fragment.name}</p><span className="font-mono text-[10px] text-slate-600">v{fragment.version}</span></div><p className="mt-1 text-[11px] text-slate-500">{fragment.steps.length} steps · updated {timeAgo(fragment.updatedAt)}</p></div>)}
          {!fragments.length && <Empty>No fragments yet.</Empty>}
        </div>
        {canWrite && <div className="mt-5 grid gap-3 border-t border-white/[0.06] pt-5"><input value={fragmentName} onChange={(event) => setFragmentName(event.target.value)} placeholder="Fragment name" className="rounded-xl border border-white/10 bg-black/20 px-3 py-3 text-sm text-white outline-none focus:border-cyan-400" /><textarea value={fragmentSteps} onChange={(event) => setFragmentSteps(event.target.value)} rows={4} className="rounded-xl border border-white/10 bg-black/20 p-3 font-mono text-[11px] text-slate-300 outline-none focus:border-cyan-400" /><button type="button" disabled={!fragmentName || createFragment.isPending} onClick={() => createFragment.mutate()} className="rounded-xl border border-cyan-400/30 bg-cyan-400/10 px-4 py-3 text-xs font-semibold text-cyan-300 disabled:opacity-40">Create fragment</button>{createFragment.error && <p className="text-xs text-rose-300">{createFragment.error.message}</p>}</div>}
      </Panel>
      <Panel className="p-6">
        <div className="flex items-center justify-between"><div><h2 className="font-display text-lg font-semibold text-white">Parameter datasets</h2><p className="mt-1 text-xs text-slate-500">CSV or JSON rows expanded across the execution matrix.</p></div><span className="font-mono text-xs text-cyan-300">{dataSets.length}</span></div>
        <div className="mt-5 grid gap-2 max-h-64 overflow-auto">{dataSets.map((set) => <div key={set.id} className="rounded-xl border border-white/[0.06] px-4 py-3 [content-visibility:auto]"><div className="flex justify-between"><p className="text-sm text-white">{set.name}</p><span className="font-mono text-[10px] text-slate-500">{set.rowCount} rows</span></div><p className="mt-1 truncate font-mono text-[10px] text-slate-600">{set.columns.join(" · ")}</p></div>)}{!dataSets.length && <Empty>No datasets yet.</Empty>}</div>
        {canWrite && <div className="mt-5 grid gap-3 border-t border-white/[0.06] pt-5"><input value={dataName} onChange={(event) => setDataName(event.target.value)} placeholder="Dataset name" className="rounded-xl border border-white/10 bg-black/20 px-3 py-3 text-sm text-white outline-none focus:border-cyan-400" /><textarea value={csv} onChange={(event) => setCsv(event.target.value)} rows={4} className="rounded-xl border border-white/10 bg-black/20 p-3 font-mono text-[11px] text-slate-300 outline-none focus:border-cyan-400" /><button type="button" disabled={!dataName || createData.isPending} onClick={() => createData.mutate()} className="rounded-xl border border-cyan-400/30 bg-cyan-400/10 px-4 py-3 text-xs font-semibold text-cyan-300 disabled:opacity-40">Import dataset</button>{createData.error && <p className="text-xs text-rose-300">{createData.error.message}</p>}</div>}
      </Panel>
    </div>
  );
}

function AdminTab({ agents }: { agents: Array<{ id: string; name: string; status: string; version: string | null; capabilities: string[]; maxConcurrency: number; currentJobs: number; lastSeenAt: string | null }> }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canAudit = can(user?.activeWorkspace, "workspace:manage");
  const canManage = can(user?.activeWorkspace, "integrations:manage");
  const audits = useQuery({ enabled: canAudit, queryKey: ["quality", "audit"], queryFn: () => fetchJson<any>("/api/quality/admin/audit"), retry: false });
  const notifications = useQuery({ queryKey: ["quality", "notifications"], queryFn: () => fetchJson<any[]>("/api/quality/notifications"), retry: false });
  const [notificationName, setNotificationName] = useState("");
  const createNotification = useMutation({ mutationFn: () => mutateJson("/api/quality/notifications", "POST", { name: notificationName, eventNames: ["run.failed"] }), onSuccess: async () => { setNotificationName(""); await queryClient.invalidateQueries({ queryKey: ["quality", "notifications"] }); } });
  const adminError = audits.error || notifications.error;
  return (
    <div className="grid gap-5">
      {adminError && <p className="rounded-xl border border-amber-400/20 bg-amber-400/10 px-4 py-3 text-xs text-amber-200">Could not load the control plane. Try again.</p>}
      <div className="grid gap-5 xl:grid-cols-2">
        <Panel className="p-6"><h2 className="font-display text-lg font-semibold text-white">Runner agents</h2><div className="mt-4 grid gap-2">{agents.map((agent) => <div key={agent.id} className="flex items-center gap-3 rounded-xl border border-white/[0.06] px-4 py-3"><StatusPill value={agent.status} /><div className="min-w-0 flex-1"><p className="text-sm text-white">{agent.name}</p><p className="truncate font-mono text-[10px] text-slate-600">{agent.capabilities.join(", ") || "capabilities not reported"}</p></div><span className="font-mono text-[10px] text-slate-500">v{agent.version || "—"}</span></div>)}{!agents.length && <Empty>No agents registered.</Empty>}</div></Panel>
        <Panel className="p-6"><h2 className="font-display text-lg font-semibold text-white">Notification routing</h2><div className="mt-4 grid gap-2">{notifications.data?.map((policy) => <div key={policy.id} className="flex items-center justify-between rounded-xl border border-white/[0.06] px-4 py-3"><div><p className="text-sm text-white">{policy.name}</p><p className="mt-1 text-[10px] text-slate-600">{policy.eventNames.join(", ") || "all events"}</p></div><StatusPill value={policy.enabled ? "active" : "disabled"} /></div>)}</div>{canManage && <div className="mt-4 flex gap-2"><input value={notificationName} onChange={(event) => setNotificationName(event.target.value)} placeholder="Failed-run route" className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/20 px-3 py-3 text-sm text-white outline-none" /><button type="button" onClick={() => createNotification.mutate()} disabled={!notificationName} className="rounded-xl bg-cyan-400 px-4 text-xs font-bold text-slate-950 disabled:opacity-40">Add</button></div>}</Panel>
      </div>
      <Panel className="flex flex-wrap items-center justify-between gap-4 p-6">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">Single sign-on</h2>
          <p className="mt-1 text-sm text-slate-400">Connect your work account or manage identity providers in Settings.</p>
        </div>
        <Link to="/dashboard/settings" search={{ tab: "sso" }} className="text-sm font-semibold text-cyan-300 hover:underline">
          Open single sign-on
        </Link>
      </Panel>
      {canAudit && <Panel className="p-6"><h2 className="font-display text-lg font-semibold text-white">Immutable audit trail</h2><div className="mt-4 max-h-80 overflow-auto">{audits.data?.items?.map((event: any) => <div key={event.id} className="grid grid-cols-[1fr_auto] gap-4 border-b border-white/[0.05] py-3 [content-visibility:auto]"><div><p className="text-xs font-medium text-slate-300">{event.action}</p><p className="mt-1 font-mono text-[9px] text-slate-600">{event.actorEmail || "system"} → {event.targetType}:{event.targetId || "—"}</p></div><time className="font-mono text-[10px] text-slate-600">{timeAgo(event.createdAt)}</time></div>)}</div></Panel>}
    </div>
  );
}
