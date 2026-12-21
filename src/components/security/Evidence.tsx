import { SECURITY_CHECKS } from "@/lib/security-policy";
import { reportFormatNames } from "@/lib/security-formats";
import { evidenceSnapshot, evidenceCsv, type ImportedReport, type RunEvidence } from "@/lib/security-center";

export default function Evidence({ workspaceId, runs, current, base, refreshing }: {
  workspaceId: string; runs: RunEvidence[]; current?: ImportedReport; base?: ImportedReport; refreshing: boolean;
}) {
  const snapshot = evidenceSnapshot(workspaceId, runs, current, base);
  function download(format: "json" | "csv") {
    const csv = format === "csv";
    const data = csv ? evidenceCsv(snapshot) : JSON.stringify(snapshot, null, 2);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([data], { type: csv ? "text/csv;charset=utf-8" : "application/json" }));
    link.download = "testimprint-security-" + snapshot.exportedAt.slice(0, 10) + "." + format;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return <section className="sc-panel sc-pad" aria-label="Security evidence">
    <div className="sc-header">
      <div><h2>Security evidence</h2><p>Export the selected report, comparison and recent workspace checks for review.</p></div>
      <div className="sc-actions">
        {(["csv", "json"] as const).map(format => <button key={format} className="sc-button"
          disabled={refreshing || (!current && !runs.length)} onClick={() => download(format)}>Export {format.toUpperCase()}</button>)}
      </div>
    </div>
    <div className="sc-snapshot">
      <h3>{current?.name || "No imported report selected"}</h3>
      {current && <p>{reportFormatNames[current.format]} · {new Date(current.createdAt).toLocaleString()} · {current.total} findings · {current.blocking} blocking · {current.status}</p>}
      {current?.commitSha && <code>{current.commitSha}</code>}
      {current && <p>{snapshot.comparison}{base ? " · Baseline from " + new Date(base.createdAt).toLocaleString() : ""}</p>}
    </div>
    <h3>Response controls across {runs.length} recent assessed runs</h3>
    <p>Counts reflect individual observations. These workspace runs are independent of the selected commit.</p>
    <div className="sc-table-wrap"><table>
      <thead><tr><th>Control</th><th>Passed</th><th>Failed</th><th>Unavailable</th></tr></thead>
      <tbody>{SECURITY_CHECKS.map(check => {
        const checks = runs.flatMap(run => run.security.checks.filter(c => c.id === check.id));
        return <tr key={check.id}><th scope="row">{check.label}</th>
          {(["passed", "failed", "unavailable"] as const).map(k =>
            <td key={k}>{checks.length ? checks.reduce((n, c) => n + c[k], 0) : "—"}</td>)}</tr>;
      })}</tbody>
    </table></div>
    <p>A dash means no observations were recorded for the control. This evidence supports compliance reviews and does not certify compliance.</p>
  </section>;
}
