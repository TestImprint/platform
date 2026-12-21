import { useEffect, useRef, useState } from "react";
import { levels, type ImportedReport, type compareReports, type Change } from "@/lib/security-center";
import FindingDefect from "./FindingDefect";
import ExplainFinding from "./ExplainFinding";
import FindingAdvisories from "./FindingAdvisories";

type Selection = Change | "all";
const filters = ["all", "new", "recurring", "resolved"] as const;
const findingLabels = {
  sarif: "SARIF findings", "npm-audit": "npm packages", nessus: "Nessus plugins",
  har: "HAR response checks", "run-checks": "Test run checks",
  network: "Network checks",
};
const date = (d: string) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function Trend({ report, history, select }: { report: ImportedReport; history: ImportedReport[]; select: (id: string) => void }) {
  const samples = history.slice(0, 12).reverse();
  const maximum = Math.max(1, ...samples.map(r => r.total));
  return <div className="sc-trend">
    <div className="sc-between"><h3>Severity trend</h3><span>{samples.length} comparable {samples.length === 1 ? "report" : "reports"}</span></div>
    {!samples.length ? <p>This report lacks the complete evidence needed for a trend.</p>
    : samples.length < 2 ? <p>{report.format === "nessus"
      ? "Import another Nessus report with the same name and hosts to start a trend."
      : report.format === "network" ? "Run this approved target again to start a trend."
      : "Import the next build under the same name to start a trend."}</p> : <>
      <div className="sc-bars">
        {samples.map(r => {
          const label = [date(r.createdAt), r.commitSha ?? r.id.slice(-6), ...levels.map(l => r.counts[l] + " " + l)].join(" · ");
          return <button key={r.id} title={label} aria-label={label} aria-pressed={r.id === report.id} onClick={() => select(r.id)}>
            <b>{r.total}</b>
            {levels.map(l => r.counts[l] > 0 && <span key={l} className={l} style={{ height: (r.counts[l] / maximum * 75) + "%" }} />)}
          </button>;
        })}
      </div>
      <div className="sc-between"><span>{date(samples[0].createdAt)}</span><span>{date(samples[samples.length-1].createdAt)}</span></div>
    </>}
  </div>;
}

export default function Findings({ report, workspaceId, history, comparison, select, linkedIndex }: {
  linkedIndex?: number;
  report: ImportedReport; workspaceId: string; history: ImportedReport[];
  comparison: ReturnType<typeof compareReports>; select: (id: string) => void;
}) {
  const target = useRef<HTMLLIElement>(null);
  useEffect(() => {
    target.current?.scrollIntoView({ block: "center" });
  }, [linkedIndex]);
  const [filter, setFilter] = useState<Selection>("all");
  const [severity, setSeverity] = useState("");
  const [search, setSearch] = useState("");
  const { items, reason } = comparison;
  const query = search.trim().toLowerCase();
  const visible = items.filter(f => (filter === "all" || f.change === filter) && (!severity || f.severity === severity) &&
    (f.id.toLowerCase().includes(query) || f.occurrence?.includes(query)));
  const verdict = { reported: "Report only", failed: "Threshold failed", passed: "Threshold passed" };
  return <>
    <section aria-label="Report summary" className="sc-panel sc-overview">
      <div className="sc-summary">
        <div className="sc-between">
          <div className="sc-kicker">
            <span>{findingLabels[report.format]}</span>
            {report.hostCount !== undefined && <> · <span>{report.hostCount} {report.hostCount === 1 ? "host" : "hosts"}</span></>}
          </div>
          <span className={"sc-status " + report.status}>{report.coverageComplete === false ? "Coverage incomplete" : verdict[report.status]}</span>
        </div>
        <div className="sc-totals"><strong>{report.total}</strong> current <span>·</span> <b>{report.blocking}</b> blocking
          {report.threshold !== "report" && <small>at {report.threshold} or higher</small>}</div>
        {report.assessment && <p className="text-xs text-[var(--sc-muted)]">
          {report.assessment.checkedRules} rules reviewed · {report.assessment.passedRules} passed ·
          {" "}{report.assessment.documents} pages · {report.assessment.apiResponses} API responses
        </p>}
        {report.coverageComplete === false && <p className="text-xs text-[var(--sc-muted)]">Some ports or TLS handshakes could not be assessed. Findings cannot be compared as resolved.</p>}
        <div className="sc-band" aria-hidden="true">{levels.map(l =>
          <span key={l} className={l} style={{ width: report.total ? 100 * report.counts[l] / report.total + "%" : 0 }} />)}</div>
        <div className="sc-legend">{levels.map(l =>
          <span key={l}><i className={l} />{l} <b>{report.counts[l]}</b></span>)}</div>
      </div>
      <Trend report={report} history={history} select={select} />
    </section>
    <section className="sc-panel" aria-label="Finding changes">
      <div className="sc-tools">
        <div className="sc-actions">{filters.map(key => <button key={key}
          disabled={key !== "all" && !!reason} aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {key} <b>{key !== "all" && reason ? "–" : items.filter(f => key === "all" || f.change === key).length}</b>
        </button>)}</div>
        <div className="sc-actions">
          <input className="sc-field" aria-label="Filter findings" type="search"
            placeholder={report.format === "sarif" ? "Identifier or reference" : "Filter by identifier"}
            value={search} onChange={e => setSearch(e.target.value)} />
          <select className="sc-field" aria-label="Filter by severity" value={severity} onChange={e => setSeverity(e.target.value)}>
            <option value="">All severities</option>{levels.map(l => <option key={l} value={l}>{l}</option>)}
          </select>
        </div>
      </div>
      <p className="sc-caption">{reason ?? "Resolved means absent from this report. Confirm the fix before closing a defect."}
        {report.truncated && " Only the first 100 findings are shown. The threshold includes all findings."}</p>
      <div className="sc-row sc-columns" aria-hidden="true"><span>Severity</span><span>Identifier</span><span>Change</span><span>Actions</span></div>
      <ul>
        {visible.map(f => <li className="sc-row" key={f.change + f.index}
          ref={f.change !== "resolved" && f.index === linkedIndex ? target : undefined}
          aria-current={f.change !== "resolved" && f.index === linkedIndex ? "true" : undefined}>
          <span className="sc-severity"><i className={f.severity} />{f.severity}
            {f.previous && f.previous !== f.severity && <small>was {f.previous}</small>}</span>
          <div>
            <code>{f.id}</code>
            {report.format === "sarif" && <small className="mt-0.5 block text-[var(--sc-muted)]">
              {f.occurrence ? <>Ref {f.occurrence} · Run {f.sourceRun}, result {f.sourceResult}</> : <>Report item {f.index + 1}</>}
              {f.change === "resolved" && " in baseline"}
            </small>}
            {f.affectedHosts !== undefined && <small className="mt-0.5 block text-[var(--sc-muted)]">
              {f.affectedHosts} affected {f.affectedHosts === 1 ? "host" : "hosts"}{f.change === "resolved" && " in baseline"}
            </small>}
            {f.failedResponses !== undefined && <small className="mt-0.5 block text-[var(--sc-muted)]">
              {f.failedResponses} failed {f.failedResponses === 1 ? "response" : "responses"}{f.change === "resolved" && " in baseline"}
            </small>}
          </div>
          <span className={"sc-change " + f.change}>{f.change === "uncompared" ? "No comparison" : f.change}</span>
          <div className="sc-actions">{f.change === "resolved" ? <span>Baseline only</span> : <>
            <FindingDefect reportId={report.id} index={f.index} workspaceId={workspaceId} />
            <ExplainFinding reportId={report.id} index={f.index} workspaceId={workspaceId} />
            {report.format === "nessus" && !!f.cves?.length && <FindingAdvisories reportId={report.id} index={f.index} workspaceId={workspaceId} />}
          </>}</div>
        </li>)}
      </ul>
      {!visible.length && <p className="sc-pad">{items.length ? "No findings match these filters." : "No findings in this report."}</p>}
    </section>
  </>;
}
