import { useEffect, useRef, useState } from "react";
import { levels, type ImportedReport, type compareReports, type Change } from "@/lib/security-center";
import FindingDefect from "./FindingDefect";
import ExplainFinding from "./ExplainFinding";

type Selection = Change | "all";
const filters = ["all", "new", "recurring", "resolved"] as const;
const date = (d: string) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function Trend({ report, history, select }: { report: ImportedReport; history: ImportedReport[]; select: (id: string) => void }) {
  const samples = history.slice(0, 12).reverse();
  const maximum = Math.max(1, ...samples.map(r => r.total));
  return <div className="sc-trend">
    <div className="sc-between"><h3>Severity trend</h3><span>{samples.length} comparable {samples.length === 1 ? "report" : "reports"}</span></div>
    {samples.length < 2 ? <p>Import the next build under the same name to start a trend.</p> : <>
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
  const visible = items.filter(f => (filter === "all" || f.change === filter) && (!severity || f.severity === severity) &&
    f.id.toLowerCase().includes(search.trim().toLowerCase()));
  const verdict = { reported: "Report only", failed: "Threshold failed", passed: "Threshold passed" };
  return <>
    <section aria-label="Report summary" className="sc-panel sc-overview">
      <div className="sc-summary">
        <div className="sc-between">
          <span className="sc-kicker">{report.format === "sarif" ? "SARIF rules" : "npm packages"}</span>
          <span className={"sc-status " + report.status}>{verdict[report.status]}</span>
        </div>
        <div className="sc-totals"><strong>{report.total}</strong> current <span>·</span> <b>{report.blocking}</b> blocking
          {report.threshold !== "report" && <small>at {report.threshold} or higher</small>}</div>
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
          <input className="sc-field" aria-label="Filter findings" type="search" placeholder="Filter by identifier" value={search} onChange={e => setSearch(e.target.value)} />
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
          <code>{f.id}</code>
          <span className={"sc-change " + f.change}>{f.change === "uncompared" ? "No comparison" : f.change}</span>
          <div className="sc-actions">{f.change === "resolved" ? <span>Baseline only</span> : <>
            <FindingDefect reportId={report.id} index={f.index} workspaceId={workspaceId} />
            <ExplainFinding reportId={report.id} index={f.index} workspaceId={workspaceId} />
          </>}</div>
        </li>)}
      </ul>
      {!visible.length && <p className="sc-pad">{items.length ? "No findings match these filters." : "No findings in this report."}</p>}
    </section>
  </>;
}
