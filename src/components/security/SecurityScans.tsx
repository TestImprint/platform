import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";

type Target = { id: string; name: string; host: string; ports: number[]; configHash?: string };
type Capabilities = { enabled: boolean; targets: Target[] };
type Scan = {
  id: string;
  status: "queued" | "running" | "completed" | "failed" | "canceled";
  targetId: string;
  targetName: string;
  version: number;
  createdAt: string;
  completedAt?: string;
  reportId?: string;
  error?: string;
  summary?: { openPorts: number; findings: number; coverageComplete: boolean };
};
type ScanList = { scans: Scan[] };
type Schedule = {
  id: string;
  name: string;
  status: "active" | "paused";
  canResume: boolean;
  version: number;
  targetId: string;
  intervalHours: number;
  nextRunAt: string;
  lastJobId?: string;
  lastAttemptAt?: string;
  pauseReason?: string;
};
type TlsEvidence = {
  status: "valid" | "invalid" | "unavailable";
  authorized: boolean;
  protocol?: string;
  validFrom?: string;
  validTo?: string;
  reason?: string;
};
type ScanDetail = Scan & {
  observations?: Array<{ address: string; port: number; status: "open" | "closed" | "filtered"; tls?: TlsEvidence }>;
  findings?: Array<{ id: string; severity: string; address: string; port: number; evidence: string }>;
};

const statusLabels: Record<Scan["status"], string> = {
  queued: "Queued", running: "Running", completed: "Completed", failed: "Failed", canceled: "Canceled",
};
const dateTime = (value: string) => new Date(value).toLocaleString();

function ScanDetails({ workspaceId, id }: { workspaceId: string; id: string }) {
  const detail = useQuery({
    queryKey: ["quality", "security-scan", workspaceId, id],
    queryFn: ({ signal }) => fetchJson<{ scan: ScanDetail }>("/api/quality/security-scans/" + encodeURIComponent(id), {
      signal, cache: "no-store", headers: { "X-Workspace": workspaceId },
    }),
    refetchInterval: query => ["queued", "running"].includes(query.state.data?.scan.status ?? "") ? 5_000 : false,
    retry: false,
  });
  const observations = detail.data?.scan.observations ?? [];
  const findings = detail.data?.scan.findings ?? [];
  return <div className="sc-scan-details" id={`scan-details-${id}`}>
    {detail.isPending && <p role="status">Loading scan details…</p>}
    {detail.error && <p role="alert">Could not load scan details. <button className="sc-link" onClick={() => void detail.refetch()}>Retry</button></p>}
    {detail.data && <>
      <div className="sc-scan-detail-section">
        <h4>Port observations <span>{observations.length}</span></h4>
        {!observations.length && <p>{detail.data.scan.status === "queued" || detail.data.scan.status === "running"
          ? "Observations will appear when this scan finishes." : "No port observations were recorded."}</p>}
        {!!observations.length && <ul className="sc-scan-observations">{observations.map((item, index) => <li key={`${item.address}:${item.port}:${index}`}>
          <code>{item.address}:{item.port}</code>
          <span className={`sc-scan-port ${item.status}`}>{item.status}</span>
          <span>{item.tls ? <>
            <strong>TLS {item.tls.status}</strong>
            {item.tls.protocol && <> · {item.tls.protocol}</>}
            {item.tls.validTo && <> · expires {dateTime(item.tls.validTo)}</>}
            {item.tls.reason && <> · {item.tls.reason}</>}
          </> : "TLS not checked"}</span>
        </li>)}</ul>}
      </div>
      <div className="sc-scan-detail-section">
        <h4>Detected findings <span>{findings.length}</span></h4>
        {!findings.length && <p>{detail.data.scan.status === "queued" || detail.data.scan.status === "running"
          ? "Findings will appear when this scan finishes." : "No findings were recorded for this scan."}</p>}
        {!!findings.length && <ul className="sc-scan-findings">{findings.map((finding, index) => <li key={`${finding.id}:${finding.address}:${finding.port}:${index}`}>
          <span className="sc-severity"><i className={finding.severity} />{finding.severity}</span>
          <div><strong>{finding.id}</strong><code>{finding.address}:{finding.port}</code><p>{finding.evidence}</p></div>
        </li>)}</ul>}
      </div>
    </>}
  </div>;
}

// A capabilities refresh can replace a target without a select change event.
function targetKey(workspaceId: string, target: Target) {
  return JSON.stringify([workspaceId, target.id, target.host, target.ports, target.configHash]);
}

function useTargetConsent(workspaceId: string, targets: Target[]) {
  const [targetId, setTargetId] = useState("");
  const [approval, setApproval] = useState<string>();
  const target = targets.find(item => item.id === targetId) ?? targets[0];
  const key = target && targetKey(workspaceId, target);
  return {
    target, authorized: !!key && approval === key,
    setAuthorized(checked: boolean) { setApproval(checked ? key : undefined); },
    selectTarget(id: string) { setTargetId(id); setApproval(undefined); },
  };
}

function ScanSchedules({ workspaceId, canLaunch, enabled, targets }: {
  workspaceId: string; canLaunch: boolean; enabled: boolean; targets: Target[];
}) {
  const client = useQueryClient();
  const { target, authorized, setAuthorized, selectTarget } = useTargetConsent(workspaceId, targets);
  const [name, setName] = useState("");
  const [intervalHours, setIntervalHours] = useState(168);
  const [resumeApproval, setResumeApproval] = useState<string>();
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const schedules = useQuery({
    queryKey: ["quality", "security-schedules", workspaceId, cursor],
    queryFn: ({ signal }) => fetchJson<{ records: Schedule[]; nextCursor?: string }>(
      "/api/quality/security-schedules" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
      { signal, cache: "no-store", headers: { "X-Workspace": workspaceId } },
    ),
    refetchInterval: 30_000, retry: false,
  });
  const nextCursor = schedules.data?.nextCursor;
  function showPage(next: string[]) {
    setResumeApproval(undefined);
    setPages(next);
  }
  const create = useMutation({
    mutationFn: (selected: Target) => fetchJson("/api/quality/security-schedules", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
      body: JSON.stringify({ targetId: selected.id, targetConfigHash: selected.configHash, intervalHours,
        authorized: true, ...(name.trim() && { name: name.trim() }) }),
    }),
    onSuccess: async () => {
      setName("");
      setAuthorized(false);
      showPage([]);
      await client.invalidateQueries({ queryKey: ["quality", "security-schedules", workspaceId] });
    },
  });
  const update = useMutation({
    mutationFn: ({ schedule, resume }: { schedule: Schedule; resume?: Target }) => fetchJson(
      "/api/quality/security-schedules/" + encodeURIComponent(schedule.id), {
        method: "PATCH", headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
        body: JSON.stringify({ version: schedule.version, status: resume ? "active" : "paused",
          ...(resume && { authorized: true, targetConfigHash: resume.configHash }) }),
      }),
    onSuccess: async () => {
      setResumeApproval(undefined);
      await client.invalidateQueries({ queryKey: ["quality", "security-schedules", workspaceId] });
    },
  });
  const canCreate = canLaunch && enabled && !!target;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canCreate || !authorized || !Number.isInteger(intervalHours) || intervalHours < 24 || intervalHours > 720 || create.isPending) return;
    create.mutate(target);
  }

  return <section className="sc-panel sc-schedules" aria-label="Scheduled scans">
    <header className="sc-between sc-pad"><div><h3>Scheduled scans</h3><p>Repeat scans against approved targets every 24 to 720 hours.</p></div>
      {schedules.data && <span className="sc-kicker">{cursor || nextCursor ? "Page " + (pages.length + 1)
        : schedules.data.records.length + " schedules"}</span>}</header>
    <div className="sc-schedule-body">
      <div className="sc-schedule-list">
        {schedules.isPending && <p role="status" className="sc-pad">Loading schedules…</p>}
        {schedules.error && <p role="alert" className="sc-pad">Could not load schedules. <button className="sc-link" onClick={() => void schedules.refetch()}>Retry</button></p>}
        {schedules.data && !schedules.data.records.length && <p className="sc-pad sc-scan-note">No network scans are scheduled.</p>}
        {schedules.data && !!schedules.data.records.length && <ul>{schedules.data.records.map(schedule => {
          const destination = targets.find(item => item.id === schedule.targetId);
          const resumeKey = enabled && destination && schedule.canResume
            ? JSON.stringify([schedule.id, schedule.version, targetKey(workspaceId, destination)]) : undefined;
          const canResume = !!resumeKey && resumeKey === resumeApproval;
          return <li key={schedule.id}>
            <div className="sc-between"><strong>{schedule.name}</strong><span className={`sc-scan-status ${schedule.status}`}>{schedule.status}</span></div>
            <p>{destination?.name ?? schedule.targetId} · Every {schedule.intervalHours} hours</p>
            <div className="sc-schedule-metadata">
              <span>Next run: {schedule.status === "active" ? dateTime(schedule.nextRunAt) : "Paused"}</span>
              <span>Last attempt: {schedule.lastAttemptAt ? dateTime(schedule.lastAttemptAt) : "None"}</span>
              {schedule.lastJobId && <span>Last scan: <code>{schedule.lastJobId}</code></span>}
            </div>
            {schedule.pauseReason && <p className="sc-scan-error">{schedule.pauseReason}</p>}
            {canLaunch && schedule.status === "paused" && !schedule.canResume &&
              <p>Only the schedule creator can resume scans.</p>}
            {canLaunch && (schedule.status === "active" || schedule.canResume) && <div className="sc-schedule-controls">
              {schedule.status === "paused" && <label className="sc-scan-authorize"><input type="checkbox"
                checked={canResume} disabled={!resumeKey || update.isPending}
                onChange={event => { setResumeApproval(event.target.checked ? resumeKey : undefined); update.reset(); }} />
                <span>I am authorized to resume scans of this target.</span></label>}
              <button className="sc-button" disabled={update.isPending || (schedule.status === "paused" && !canResume)}
                onClick={() => update.mutate({ schedule, resume: schedule.status === "paused" ? destination : undefined })}>
                {update.isPending && update.variables?.schedule.id === schedule.id ? "Saving…" : schedule.status === "active" ? "Pause schedule" : "Resume schedule"}
              </button>
            </div>}
            {update.error && update.variables?.schedule.id === schedule.id && <p role="alert" className="sc-scan-error">{update.error.message}</p>}
          </li>;
        })}</ul>}
        {(cursor || nextCursor) && <div className="sc-actions sc-pad">
          <button className="sc-button" disabled={!cursor || update.isPending}
            onClick={() => showPage(pages.slice(0, -1))}>Previous schedules</button>
          <button className="sc-button" disabled={!nextCursor || update.isPending}
            onClick={() => { if (nextCursor) showPage([...pages, nextCursor]); }}>Next schedules</button>
        </div>}
      </div>
      <form className="sc-schedule-create sc-pad" aria-label="Create scan schedule" onSubmit={submit}>
        <h4>Create schedule</h4>
        <label>Target
          <select className="sc-field" aria-label="Target" value={target?.id ?? ""} disabled={!canCreate || create.isPending}
            onChange={event => { selectTarget(event.target.value); create.reset(); }}>
            {!target && <option value="">No approved targets</option>}
            {targets.map(item => <option key={item.id} value={item.id}>{item.name} · {item.host}</option>)}
          </select>
        </label>
        <label>Interval in hours
          <input className="sc-field" type="number" min={24} max={720} step={1} required value={intervalHours}
            disabled={!canCreate || create.isPending} onChange={event => { setIntervalHours(Number(event.target.value)); create.reset(); }} />
        </label>
        <label>Schedule name <small>(optional)</small>
          <input className="sc-field" maxLength={100} value={name} disabled={!canCreate || create.isPending}
            onChange={event => { setName(event.target.value); create.reset(); }} placeholder="Weekly perimeter check" />
        </label>
        {canLaunch && <label className="sc-scan-authorize"><input type="checkbox" checked={authorized}
          disabled={!canCreate || create.isPending} onChange={event => { setAuthorized(event.target.checked); create.reset(); }} />
          <span>I am authorized to schedule scans of this target.</span></label>}
        {!canLaunch && <p>Run and quality permissions are required to manage schedules.</p>}
        {create.error && <p role="alert" className="sc-scan-error">{create.error.message}</p>}
        {create.isSuccess && <p role="status" className="sc-scan-success">Schedule created.</p>}
        <button className="sc-button sc-primary" type="submit" disabled={!canCreate || !authorized || create.isPending || !Number.isInteger(intervalHours) || intervalHours < 24 || intervalHours > 720}>
          {create.isPending ? "Creating…" : "Create schedule"}
        </button>
      </form>
    </div>
  </section>;
}

export default function SecurityScans({ workspaceId, canLaunch }: { workspaceId: string; canLaunch: boolean }) {
  const client = useQueryClient();
  const [expandedId, setExpandedId] = useState<string>();
  const headers = { "X-Workspace": workspaceId };
  const capabilities = useQuery({
    queryKey: ["quality", "security-scan-capabilities", workspaceId],
    queryFn: ({ signal }) => fetchJson<Capabilities>("/api/quality/security-scans/capabilities", {
      signal, cache: "no-store", headers,
    }),
    retry: false,
  });
  const history = useQuery({
    queryKey: ["quality", "security-scans", workspaceId],
    queryFn: ({ signal }) => fetchJson<ScanList>("/api/quality/security-scans", {
      signal, cache: "no-store", headers,
    }),
    refetchInterval: query => query.state.data?.scans.some(scan => scan.status === "queued" || scan.status === "running")
      ? 5_000 : 30_000,
    retry: false,
  });
  const targets = capabilities.data?.targets ?? [];
  const { target, authorized, setAuthorized, selectTarget } = useTargetConsent(workspaceId, targets);
  const launch = useMutation({
    mutationFn: (selected: Target) => fetchJson<{ scan: Scan }>("/api/quality/security-scans", {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ targetId: selected.id, targetConfigHash: selected.configHash, authorized: true }),
    }),
    onSuccess: async () => {
      setAuthorized(false);
      await client.invalidateQueries({ queryKey: ["quality", "security-scans", workspaceId] });
    },
  });
  const cancel = useMutation({
    mutationFn: (scan: Scan) => fetchJson<{ scan: Scan }>(
      "/api/quality/security-scans/" + encodeURIComponent(scan.id) + "/cancel", {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ version: scan.version }),
      }),
    onSuccess: async (_result, scan) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["quality", "security-scans", workspaceId] }),
        client.invalidateQueries({ queryKey: ["quality", "security-scan", workspaceId, scan.id] }),
      ]);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canLaunch || !capabilities.data?.enabled || !target || !authorized || launch.isPending) return;
    launch.mutate(target);
  }

  return <div className="sc-scans">
    <div className="sc-header">
      <div>
        <h2>Network scans</h2>
        <p>Check approved hosts and ports, then review the resulting security report.</p>
      </div>
      <button className="sc-button" onClick={() => { void capabilities.refetch(); void history.refetch(); }}
        disabled={capabilities.isFetching || history.isFetching}>Refresh</button>
    </div>

    <div className="sc-scan-setup">
      <section className="sc-panel sc-pad" aria-label="Approved targets">
        <div className="sc-between"><h3>Approved targets</h3><span className="sc-kicker">{targets.length} configured</span></div>
        {capabilities.isPending && <p role="status" className="sc-scan-note">Loading targets…</p>}
        {capabilities.error && <p role="alert" className="sc-scan-note">Could not load scan targets. <button className="sc-link" onClick={() => void capabilities.refetch()}>Retry</button></p>}
        {capabilities.data && !targets.length && <p className="sc-scan-note">No approved targets are available. An administrator must configure a target before scans can run.</p>}
        {capabilities.data && !!targets.length && <ul className="sc-scan-targets">
          {targets.map(item => <li key={item.id} className={target?.id === item.id ? "selected" : ""}>
            <div><strong>{item.name}</strong><code>{item.host}</code></div>
            <span>{item.ports.length ? `TCP ${item.ports.join(", ")}` : "No ports configured"}</span>
          </li>)}
        </ul>}
      </section>

      <form className="sc-panel sc-pad sc-scan-launch" aria-label="Run network scan" onSubmit={submit}>
        <div><span className="sc-kicker">On demand</span><h3>Run a scan</h3>
          <p>The scanner only checks the ports configured for the selected target.</p></div>
        {capabilities.data && !capabilities.data.enabled && <p className="sc-scan-note" role="status">Network scanning is unavailable on this deployment.</p>}
        <label>Target
          <select className="sc-field" aria-label="Target" value={target?.id ?? ""} disabled={!canLaunch || !capabilities.data?.enabled || !targets.length || launch.isPending}
            onChange={event => { selectTarget(event.target.value); launch.reset(); }}>
            {!target && <option value="">No approved targets</option>}
            {targets.map(item => <option key={item.id} value={item.id}>{item.name} · {item.host}</option>)}
          </select>
        </label>
        {canLaunch && capabilities.data?.enabled && !!targets.length && <label className="sc-scan-authorize">
          <input type="checkbox" checked={authorized} disabled={launch.isPending}
            onChange={event => { setAuthorized(event.target.checked); launch.reset(); }} />
          <span>I am authorized to test this target.</span>
        </label>}
        {!canLaunch && <p className="sc-scan-note">A workspace member with run and quality permissions can launch scans.</p>}
        {launch.error && <p role="alert" className="sc-scan-error">{launch.error.message}</p>}
        {launch.isSuccess && <p role="status" className="sc-scan-success">Scan queued. Progress appears in scan history.</p>}
        <button type="submit" className="sc-button sc-primary" disabled={!canLaunch || !capabilities.data?.enabled || !target || !authorized || launch.isPending}>
          {launch.isPending ? "Queuing…" : "Run scan"}
        </button>
      </form>
    </div>

    <ScanSchedules workspaceId={workspaceId} canLaunch={canLaunch} enabled={!!capabilities.data?.enabled} targets={targets} />

    <section className="sc-panel sc-scan-history" aria-label="Scan history">
      <header className="sc-between sc-pad"><div><h3>Scan history</h3><p>Completed scans open in Findings for comparison and remediation.</p></div>
        {history.data && <span className="sc-kicker">{history.data.scans.length} scans</span>}</header>
      {history.isPending && <p role="status" className="sc-pad">Loading scan history…</p>}
      {history.error && <p role="alert" className="sc-pad">Could not load scan history. <button className="sc-link" onClick={() => void history.refetch()}>Retry</button></p>}
      {history.data && !history.data.scans.length && <p className="sc-pad sc-scan-note">No scans have been run in this workspace.</p>}
      {history.data && !!history.data.scans.length && <ol>
        {history.data.scans.map(scan => <li key={scan.id} className="sc-scan-row">
          <div className="sc-scan-row-main">
            <strong>{scan.targetName}</strong>
            <span>Started {dateTime(scan.createdAt)}{scan.completedAt && ` · Finished ${dateTime(scan.completedAt)}`}</span>
          </div>
          <span className={`sc-scan-status ${scan.status}`} role="status">{statusLabels[scan.status]}</span>
          <div className="sc-scan-row-result">
            {scan.summary && <>
              <span>{scan.summary.openPorts} open {scan.summary.openPorts === 1 ? "port" : "ports"} · {scan.summary.findings} {scan.summary.findings === 1 ? "finding" : "findings"}</span>
              {!scan.summary.coverageComplete && <span className="sc-scan-coverage">Coverage incomplete</span>}
            </>}
            {scan.error && <span className="sc-scan-error">{scan.error}</span>}
          </div>
          <div className="sc-scan-row-actions">
            {canLaunch && (scan.status === "queued" || scan.status === "running") && <button className="sc-link sc-scan-cancel"
              disabled={cancel.isPending} onClick={() => cancel.mutate(scan)}>
              {cancel.isPending && cancel.variables?.id === scan.id ? "Canceling…" : "Cancel scan"}
            </button>}
            <button className="sc-link" aria-expanded={expandedId === scan.id}
              onClick={() => setExpandedId(expandedId === scan.id ? undefined : scan.id)}>
              {expandedId === scan.id ? "Hide details" : "View details"}
            </button>
            {scan.reportId && <Link className="sc-link" to="/dashboard/security" search={{ report: scan.reportId }}>View findings →</Link>}
          </div>
          {cancel.error && cancel.variables?.id === scan.id && <p role="alert" className="sc-scan-row-error">{cancel.error.message}</p>}
          {expandedId === scan.id && <ScanDetails workspaceId={workspaceId} id={scan.id} />}
        </li>)}
      </ol>}
    </section>
  </div>;
}
