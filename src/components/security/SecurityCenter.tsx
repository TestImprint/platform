import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import type { QualityPolicy } from "@/lib/api";
import { fetchJson } from "@/lib/fetch-json";
import { compareReports, complete, sameSeries, type ReportList, type ImportedReport, type RunEvidence } from "@/lib/security-center";
import { reportFormatNames } from "@/lib/security-formats";
import { ReportImport, ThresholdEditor } from "../quality-lab/VulnerabilityReports";
import { SecurityPolicy, SecurityHistory } from "../SecurityPolicy";
import NewAssessment from "./NewAssessment";
import SecurityScans from "./SecurityScans";
import DependencyInventory from "./DependencyInventory";
import Findings from "./Findings";
import Evidence from "./Evidence";
import "./security.css";

const tabs = ["Findings", "Dependencies", "Scans", "Run checks", "Policy", "Evidence"] as const;
type Tab = typeof tabs[number] | "Import" | "Assessment";
const time = (s: string) => new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const shortLabel = (r: ImportedReport) => (r.commitSha?.slice(0, 8) || r.id.slice(-6)) + " · " + time(r.createdAt);

function fetchReports(workspaceId: string, signal: AbortSignal, id?: string) {
  return fetchJson<ReportList>("/api/quality/security-reports" + (id ? "?report=" + encodeURIComponent(id) : ""), {
    signal, cache: "no-store", headers: { "X-Workspace": workspaceId },
  });
}

function PolicyEditor({ workspaceId, canManage, reports }: { workspaceId: string; canManage: boolean; reports: ReportList }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<QualityPolicy>();
  const query = useQuery({
    queryKey: ["quality", "security-settings", workspaceId],
    queryFn: ({ signal }) => fetchJson<QualityPolicy>("/api/quality/policy", { signal, headers: { "X-Workspace": workspaceId } }),
  });
  const save = useMutation({
    mutationFn: ({ securityMode, securityChecks }: QualityPolicy) => fetchJson<QualityPolicy>("/api/quality/security-policy", {
      method: "PUT", headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
      body: JSON.stringify({ securityMode, ...(securityChecks.length && { securityChecks }) }),
    }),
    onSuccess: async policy => {
      client.setQueryData(["quality", "security-settings", workspaceId], policy);
      setDraft(undefined);
      await client.invalidateQueries({ queryKey: ["quality", "overview"] });
    },
  });
  const policy = draft ?? query.data;
  return <div className="grid gap-4">
    <div>
      {query.error && <p role="alert">Could not load the security policy. <button className="sc-link" onClick={() => void query.refetch()}>Retry</button></p>}
      {policy && <SecurityPolicy policy={policy} canManage={canManage && !save.isPending}
        onChange={next => { setDraft(next); save.reset(); }} />}
      {canManage && policy && <div className="sc-actions mt-3">
        <button className="sc-button sc-primary" disabled={!draft || save.isPending || (policy.securityMode !== "off" && !policy.securityChecks.length)}
          onClick={() => save.mutate(policy)}>{save.isPending ? "Saving…" : "Save run checks"}</button>
        {save.isSuccess && <span role="status">Saved for future runs.</span>}
        {save.error && <span role="alert">{save.error.message}</span>}
      </div>}
    </div>
    <section className="sc-panel">
      <ThresholdEditor workspaceId={workspaceId} canManage={canManage} threshold={reports.threshold} />
    </section>
  </div>;
}

export default function SecurityCenter({ reportId, linkedIndex }: { reportId?: string; linkedIndex?: number }) {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  if (!workspace) return null;
  return <WorkspaceSecurity key={workspace.id + ":" + (reportId ?? "") + ":" + linkedIndex} linkedIndex={linkedIndex} reportId={reportId} workspaceId={workspace.id}
    canImport={can(workspace, "runs:execute")} canManage={can(workspace, "quality:manage")} hosted={!!user?.hosted} />;
}

function WorkspaceSecurity({ workspaceId, reportId, canImport, canManage, linkedIndex, hosted }: {
  linkedIndex?: number;
  workspaceId: string; reportId?: string; canImport: boolean; canManage: boolean; hosted: boolean;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("Findings");
  // An explicit comparison pins both reports, even on the default latest-report view.
  const [selection, setSelection] = useState<{ reportId: string; baselineId: string }>();
  const currentId = selection?.reportId ?? reportId;
  const baselineId = selection?.baselineId;
  const reports = useQuery({
    queryKey: ["quality", "security-reports", workspaceId, currentId ?? "recent"],
    queryFn: ({ signal }) => fetchReports(workspaceId, signal, currentId),
    refetchInterval: 30_000, retry: false,
  });
  const runs = useQuery({
    queryKey: ["quality", "security-runs", workspaceId],
    queryFn: ({ signal }) => fetchJson<{ runs: RunEvidence[] }>("/api/quality/security-runs", {
      signal, cache: "no-store", headers: { "X-Workspace": workspaceId },
    }),
    refetchInterval: 30_000, retry: false,
  });
  const recent = reports.data?.reports ?? [];
  const current = currentId ? recent.find(r => r.id === currentId) : recent[0];
  const outsideHistory = !!current && !!baselineId && !recent.some(r => r.id === baselineId);
  const baseline = useQuery({
    queryKey: ["quality", "security-reports", workspaceId, "baseline", baselineId],
    queryFn: ({ signal }) => fetchReports(workspaceId, signal, baselineId),
    enabled: outsideHistory && !reports.error,
    refetchInterval: 30_000, retry: false,
  });
  // The pinned endpoint also returns recent rows. Only add the exact requested ID.
  const pinned = outsideHistory && !baseline.error && baseline.data?.reports.find(r => r.id === baselineId);
  const history = pinned ? [...recent, pinned] : recent;
  const series = current && complete(current) ? history.filter(r =>
    sameSeries(current, r) && r.coverageKey === current.coverageKey && complete(r)) : [];
  const older = current ? series.slice(series.indexOf(current) + 1) : [];
  const base = baselineId ? older.find(r => r.id === baselineId) : older[0];
  const missingBaseline = !!baselineId && !base;
  const loadingBaseline = outsideHistory && baseline.isPending;
  const comparison = current && compareReports(current, base);
  const select = (id?: string) => navigate({ to: "/dashboard/security", search: id ? { report: id } : {} });
  const importButton = canImport && <button className="sc-button sc-primary" onClick={() => setTab("Import")}>
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/></svg>
    Import report
  </button>;
  const assessmentButton = canImport && <button className="sc-button sc-primary" onClick={() => setTab("Assessment")}>
    New assessment
  </button>;

  return <div className="sc-root">
    <header className="sc-header">
      <div><h1>Security</h1><p>{hosted
        ? "Assess recorded traffic, review findings and track security evidence."
        : "Scan approved targets, assess recorded traffic and track security findings."}</p></div>
      <div className="sc-actions">
        <Link to="/dashboard/releases" className="sc-button">Releases <span aria-hidden="true">→</span></Link>
        {!hosted && canManage && <Link to="/dashboard/platform" search={{ tab: "quality" }}
          hash="security-scans" className="sc-button">Web application scans <span aria-hidden="true">→</span></Link>}
        {(current || tab !== "Findings") && tab !== "Assessment" && assessmentButton}
        {(current || tab !== "Findings") && tab !== "Import" && importButton}
      </div>
    </header>
    <nav className="sc-tabs" aria-label="Security views">
      {tabs.filter(t => t !== "Scans" || !hosted).map(t => <button key={t} aria-current={t === tab ? "page" : undefined} onClick={() => setTab(t)}>{t}</button>)}
    </nav>
    {reports.error && <div className="sc-panel sc-pad" role="alert">{reports.error.message}
      <button className="sc-link ml-3" onClick={() => void reports.refetch()}>Retry</button>
      {currentId && <button className="sc-link ml-3" onClick={() => reportId ? void select() : setSelection(undefined)}>Recent reports</button>}</div>}
    {reports.isPending && <p role="status">Loading security reports…</p>}
    {(tab === "Findings" || tab === "Evidence") && current && !reports.error && missingBaseline && (
      loadingBaseline ? <p role="status">Loading selected baseline…</p> :
        <div className="sc-panel sc-pad" role="alert">
          The selected baseline is unavailable. Choose another comparison before exporting evidence.
          {outsideHistory && <button className="sc-link ml-3" onClick={() => void baseline.refetch()}>Retry</button>}
          <button className="sc-link ml-3" onClick={() => setSelection(undefined)}>Reset comparison</button>
        </div>
    )}
    {tab === "Assessment" && canImport && reports.data && <NewAssessment
      workspaceId={workspaceId} runs={runs.data?.runs ?? []} threshold={reports.data.threshold}
      runsLoading={runs.isPending} runsError={!!runs.error} onRetryRuns={() => { void runs.refetch(); }}
      refresh={async saved => {
        await Promise.all([client.invalidateQueries({ queryKey: ["quality", "security-reports"] }),
          client.invalidateQueries({ queryKey: ["navbar"] })]);
        setTab("Findings");
        await select(saved.id);
      }}
      onCancel={() => setTab("Findings")} onPolicy={() => setTab("Policy")} />}
    {tab === "Import" && canImport && <div className="sc-import">
      <section className="sc-panel"><ReportImport workspaceId={workspaceId} refresh={async saved => {
        await Promise.all([client.invalidateQueries({ queryKey: ["quality", "security-reports"] }),
          client.invalidateQueries({ queryKey: ["navbar"] })]);
        setTab("Findings");
        await select(saved.id);
      }} /></section>
      <aside className="sc-pad">
        <h2>Compare reports over time</h2>
        <p>Use the same name and format for each report in a series. For Nessus, include the same hosts. Add the full commit SHA to use a report in a release.</p>
        <p>TestImprint keeps severity counts and redacted identifiers. The original report is discarded.</p>
        <div className="sc-source-setup">
          <span className="sc-kicker">First-party source and Dockerfile check</span>
          <h3>Scan secrets and Dockerfile settings</h3>
          <p>Run the source scanner in CI. It checks supported credentials, secret-looking Dockerfile ARG and ENV names, a final USER set to root, and remote ADD safety. SARIF includes file locations without matched values or source snippets.</p>
          <div className="sc-source-links">
            <a className="sc-link" href="/testimprint-source-scan.mjs" download>Download source scanner ↓</a>
            <a className="sc-link" href="/testimprint-security-report.mjs" download>Download CI helper ↓</a>
            <Link className="sc-link" to="/docs/$slug" params={{ slug: "quality-lab" }} hash="scan-source-in-ci">CI setup steps →</Link>
          </div>
        </div>
        <button className="sc-button" onClick={() => setTab("Findings")}>Cancel import</button>
      </aside>
    </div>}
    {tab === "Findings" && reports.data && !reports.error && (current && comparison ? <>
      <div className="sc-selectors">
        <label>Report
          <select value={current.id} onChange={e => void select(e.target.value)}>
            {history.map(r => <option key={r.id} value={r.id}>{r.name} · {reportFormatNames[r.format]} · {shortLabel(r)}</option>)}
          </select>
        </label>
        <label>Compare with
          <select disabled={!older.length} value={base?.id ?? ""}
            onChange={e => setSelection({ reportId: current.id, baselineId: e.target.value })}>
            {!base && <option disabled value="">{loadingBaseline ? "Loading baseline…" : missingBaseline ? "Baseline unavailable" : "No earlier report"}</option>}
            {older.map(r => <option key={r.id} value={r.id}>{shortLabel(r)}</option>)}
          </select>
        </label>
      </div>
      {!missingBaseline && <Findings key={current.id + ":" + base?.id} workspaceId={workspaceId} report={current}
        history={series}
        comparison={comparison} linkedIndex={linkedIndex} select={id => void select(id)} />}
    </> : <section className="sc-panel sc-empty">
      <div><span className="sc-kicker">Workspace reports</span><h2>Bring in your first report</h2>
        <p>{canImport ? "Import a Nessus, SARIF or npm audit report. Compare the next report to see what changed." :
          "A workspace member with permission to execute runs can import a Nessus, SARIF or npm audit report."}</p>
        <div className="sc-actions">{assessmentButton}{importButton}{!hosted && <button className="sc-button" onClick={() => setTab("Scans")}>View scans</button>}
          <button className="sc-button" onClick={() => setTab("Dependencies")}>View dependencies</button>
          <button className="sc-button" onClick={() => setTab("Run checks")}>View run checks</button></div>
      </div>
      <div className="sc-empty-note"><h3>Already running tests?</h3><p>Check HTTPS and response headers during regular test runs without sending extra requests.</p>
        <button className="sc-link" onClick={() => setTab("Policy")}>View security policy →</button></div>
    </section>)}
    {tab === "Run checks" && <div>
      <div className="sc-header"><div><h2>Automatic response checks</h2>
        <p>The last 10 assessed runs in this workspace. A missing observation cannot pass.</p></div>
        <button className="sc-button" onClick={() => setTab("Policy")}>Review policy</button></div>
      <SecurityHistory workspaceId={workspaceId} timeAgo={time} />
    </div>}
    {tab === "Dependencies" && <DependencyInventory workspaceId={workspaceId} canImport={canImport} />}
    {tab === "Scans" && !hosted && <SecurityScans workspaceId={workspaceId} canLaunch={canImport && canManage} />}
    {tab === "Policy" && reports.data && <PolicyEditor workspaceId={workspaceId} reports={reports.data} canManage={canManage} />}
    {tab === "Evidence" && (runs.error || reports.error ? <p role="alert">Evidence could not be refreshed.
      <button className="sc-link ml-2" onClick={() => { void runs.refetch(); void reports.refetch(); }}>Retry</button></p>
      : !missingBaseline && runs.data && reports.data && <Evidence workspaceId={workspaceId} current={current} base={base} runs={runs.data.runs} />)}
  </div>;
}
