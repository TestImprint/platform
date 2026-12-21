import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import type { ReleaseDetail } from "@/lib/release-api";
import type { ReportList } from "@/lib/security-center";
import { reportFormatNames, SARIF_PARSER_VERSION } from "@/lib/security-formats";
import { ErrorMessage, usePlanningAction } from "./PlanningUI";
import { StateLabel } from "./releaseUi";

type Props = {
  release: ReleaseDetail;
  workspaceId: string;
  canManage: boolean;
  editing: boolean;
  setEditing: (value: boolean) => void;
};

export const securityStatus = {
  passed: "Passed", failed: "Failed", reported: "Report only",
  missing: "Missing report", mismatch: "Commit mismatch", invalid: "Invalid report",
};

const message = {
  missing: "Attach a passing report for this commit before approval.",
  mismatch: "The attached report is for another commit. Replace it before approval.",
  invalid: "The saved report could not be verified. Attach a valid report before approval.",
  reported: "Report-only evidence cannot approve a release. Import a report with a severity threshold.",
  failed: "The report has findings at or above its severity threshold. Resolve the blocking findings and attach fresh evidence.",
  passed: "The pinned report meets its severity threshold.",
};

function GateEditor({ release, workspaceId, setEditing }: Pick<Props, "release" | "workspaceId" | "setEditing">) {
  const gate = release.securityGate;
  const [expectedUpdatedAt] = useState(release.updatedAt);
  const [sha, setSha] = useState(gate?.commitSha ?? "");
  const [reportId, setReportId] = useState(gate?.report ? gate.reportId ?? "" : "");
  const [remove, setRemove] = useState(false);
  const action = usePlanningAction();
  const { data, error, refetch, isLoading } = useQuery({
    queryKey: ["quality", "security-reports", workspaceId],
    queryFn: ({ signal }) => fetchJson<ReportList>("/api/quality/security-reports", { signal, cache: "no-store", headers: { "X-Workspace": workspaceId } }),
  });
  const commitSha = sha.trim().toLowerCase();
  const matching = data?.reports.filter(item => item.commitSha && (!commitSha || item.commitSha === commitSha)) ?? [];
  const reports = matching.filter(item => item.format !== "sarif" || item.sarifParserVersion === SARIF_PARSER_VERSION);
  const selected = reports.find(item => item.id === reportId);
  const pinned = !selected && reportId && reportId === gate?.reportId && gate.report;
  const valid = /^[a-f0-9]{7,64}$/.test(commitSha) && (!reportId || !!selected || !!pinned);
  return (
    <form className="rl-security-body" onSubmit={event => {
      event.preventDefault();
      if (action.isPending || (!remove && !valid)) return;
      action.mutate({
        method: "PATCH", path: "/api/releases/" + encodeURIComponent(release.id),
        body: { expectedUpdatedAt, securityGate: remove ? null : { commitSha, reportId: reportId || null } },
      }, { onSuccess: () => setEditing(false) });
    }}>
      {!remove && <>
        <label>
          Release commit SHA
          <input className="rl-field font-mono" required placeholder="Exact SHA used by CI" maxLength={64}
            autoCapitalize="none" spellCheck={false} value={sha} onChange={event => {
              const next = event.target.value;
              setSha(next);
              if (next.trim().toLowerCase() !== commitSha) setReportId("");
            }} />
        </label>
        <label>
          Security report
          <select className="rl-field" value={reportId} onChange={event => {
            const next = event.target.value;
            setReportId(next);
            const report = reports.find(row => row.id === next);
            if (report?.commitSha) setSha(report.commitSha);
          }}>
            <option value="">Require now, attach later</option>
            {pinned && <option value={reportId}>{pinned.name} · Pinned report</option>}
            {reports.map(row => <option key={row.id} value={row.id}>
              {row.name} · {reportFormatNames[row.format]} · {row.commitSha?.slice(0, 8)} · {securityStatus[row.status]} · {new Date(row.createdAt).toLocaleString()}
            </option>)}
          </select>
        </label>
        {matching.length !== reports.length && <p>Reimport older SARIF reports to use them for release approval.</p>}
        {isLoading ? <p role="status">Loading reports…</p> : error ? (
          <p role="alert">Couldn’t load reports. <button type="button" className="rl-link" onClick={() => void refetch()}>Retry</button></p>
        ) : selected ? (
          <p role="status">{message[selected.status]} Confirm the commit matches this release.</p>
        ) : !pinned && (
          <p>Choose an imported report with a commit SHA from the latest 20, or enter a commit now to block approval until a report is attached.</p>
        )}
      </>}
      {gate && (
        <label className="rl-security-remove">
          <input type="checkbox" checked={remove} onChange={event => setRemove(event.target.checked)} />
          Allow approval without a security report
        </label>
      )}
      <ErrorMessage error={action.error} />
      <div className="rl-actions">
        <button type="submit" className="rl-button rl-primary" disabled={action.isPending || (!remove && !valid)}>
          {action.isPending ? "Saving…" : remove ? "Remove requirement" : "Save requirement"}
        </button>
        <button type="button" className="rl-button" disabled={action.isPending} onClick={() => setEditing(false)}>Cancel</button>
      </div>
    </form>
  );
}

export default function ReleaseSecurity({ release, workspaceId, editing, setEditing, canManage }: Props) {
  const gate = release.securityGate;
  const report = gate?.report;
  return (
    <section id="security" className="rl-card rl-security" aria-label="Release security">
      <div className="rl-card-head">
        <h2>Security evidence</h2>
        {canManage && !editing && (
          <button type="button" className="rl-link" onClick={() => setEditing(true)}>
            {gate ? "Edit requirement" : "Require a report"}
          </button>
        )}
      </div>
      {canManage && editing ? (
        <GateEditor release={release} workspaceId={workspaceId} setEditing={setEditing} />
      ) : (
        <div className="rl-security-body">
          {gate ? <>
            <div className="rl-security-summary">
              <StateLabel status={gate.status === "passed" ? "passed" : "blocked"} />
              <code>{gate.commitSha}</code>
            </div>
            {report && <div>
              <strong>{report.name}</strong>
              <p>{reportFormatNames[report.format]} · {new Date(report.createdAt).toLocaleString()}</p>
              <p>{report.total} findings · {report.blocking} blocking · {report.threshold === "report" ? "Report only" : "Threshold " + report.threshold}</p>
            </div>}
            <p>{message[gate.status]}</p>
          </> : <p>This release has no security report requirement.</p>}
          <a className="rl-link" href={gate?.reportId && report ? "/dashboard/security?report=" + encodeURIComponent(gate.reportId) : "/dashboard/security"}>
            {report ? "View security report" : "Open Security"}
          </a>
        </div>
      )}
    </section>
  );
}
