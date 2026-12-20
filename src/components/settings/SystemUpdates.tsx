import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import type { UpdateHostStatus, UpdateJob, UpdateTarget } from "@/lib/system-updates";
import Icon from "../navbar/Icon";
import { LaunchModal } from "../run-launch/LaunchModal";
import { useSystemUpdates } from "./useSystemUpdates";
import "./system-updates.css";

type Controls = ReturnType<typeof useSystemUpdates>;
const action = {
  check: "Release check", upload: "Package upload", preflight: "Compatibility check",
  apply: "Update", rollback: "Rollback", cancel: "Cancellation",
};
const phase: Record<UpdateJob["phase"], string> = {
  queued: "Queued", scheduled: "Scheduled", checking: "Checking for releases", downloading: "Downloading package",
  verifying: "Verifying package", preflight: "Checking compatibility", backup: "Creating backup",
  migrating: "Migrating data", installing: "Installing build", health: "Checking service health",
  succeeded: "Succeeded", failed: "Failed", cancelled: "Cancelled", recovery: "Recovery required",
};
const date = (iso: string) => new Date(iso).toLocaleString(undefined, {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});
const primary = "work-control work-primary";

export default function SystemUpdates({ workspaceId, userId }: { workspaceId: string; userId: string }) {
  const controls = useSystemUpdates(workspaceId, userId);
  const { query, ready, locked, waiting, error, submit } = controls;
  const state = query.data;
  const host = state?.operator ? state.host : null;
  const latest = host?.history[0];
  const connected = ready && !query.isError;
  const reconnecting = query.isError && (host?.active || waiting);
  return (
    <section aria-labelledby="updates-heading" className="system-updates">
      <header className="su-row">
        <h2 id="updates-heading" className="font-display text-xl font-semibold text-white">System updates</h2>
        <button type="button" className="work-control" onClick={() => void query.refetch()} disabled={query.isFetching}>
          <Icon name="refresh" /> Refresh status
        </button>
      </header>
      {query.isPending && <p role="status">Connecting to the appliance…</p>}
      {query.isError && <p role="alert" className="su-warning">{reconnecting
        ? "Reconnecting to the appliance. The app may be restarting. This page will retry automatically."
        : "Could not refresh update status. " + query.error.message}</p>}
      {state && <>
        <section className="work-panel su-status">
          <div className="su-row">
            <div className="su-title"><Icon name="suite" /><h3 className="work-heading">TestImprint appliance</h3></div>
            <span className="su-indicator" data-ready={!!connected}>
              {connected ? "Service connected" : !state.operator ? "Operator access required"
                : query.isError ? "Disconnected" : state.service === "disabled" ? "Service disabled"
                : state.service === "stale" ? "Status out of date" : "Service unavailable"}
            </span>
          </div>
          <dl className="su-builds">
            <div><dt>Running build</dt><dd><code>{state.current || "Unavailable"}</code></dd></div>
            <div><dt>Previous build</dt><dd><code>{state.previous || "None recorded"}</code></dd></div>
            {host && <div><dt>Last release check</dt><dd>{host.checkedAt ? date(host.checkedAt) : "No checks recorded"}</dd></div>}
          </dl>
          {state.service === "disabled" && <p>Your user ID for host setup · <code>{userId}</code></p>}
          {!state.operator ? <p>Only workspace owners designated as appliance operators can install updates. Review offline releases in Workspace controls or ask your host administrator for help.</p>
            : state.service === "disabled" ? <p>In-app updates are disabled. Ask the host administrator to enable the update service and configure trusted release signing keys using the appliance guide.</p>
            : !ready ? <p>Updates are paused until the service reports the running build. Check the host service if this persists.</p>
            : host?.feedEnabled ? <div className="su-row su-divider">
              <div><strong>Automatic release checks</strong><p>The appliance checks every six hours. Installation requires your approval.</p></div>
              <button className="work-control" disabled={locked} onClick={() => void submit({ action: "check" })}>Check for updates</button>
            </div> : <p className="su-divider">Offline mode · Use a signed package to update this appliance.</p>}
          {host?.checkError && <p className="su-warning" role="alert">{host.checkError}</p>}
        </section>
        {error && <p role="alert" className="su-warning">{error}</p>}
        {waiting && <p role="status" className="work-panel">Waiting for the appliance to acknowledge job <code>{waiting}</code>…</p>}
        {host?.active && <Operation job={host.active} controls={controls} />}
        {connected && !host?.active && !host?.recoveryRequired && !waiting && latest && latest.action !== "check" && (
          latest.phase === "failed" ? <p className="su-warning" role="alert">{action[latest.action]} failed. {latest.message}</p>
            : latest.phase === "succeeded" && latest.action !== "preflight" &&
              <p className="su-title text-emerald-300" role="status"><Icon name="review" /> {latest.message || action[latest.action] + " succeeded."}</p>
        )}
        {host?.recoveryRequired && <section role="alert" className="work-panel su-stack">
          <h3 className="work-heading">Manual recovery required</h3>
          {latest?.phase === "recovery" && <p>Job <code>{latest.id}</code> · {latest.message}</p>}
          <p>Pause testing. Save the failed job ID and its message from update history. Have the host administrator review the logs and restore the matching build and backup together if needed.</p>
          <p>Verify appliance health and workspace data before resuming updates. An image rollback alone may leave the database incompatible.</p>
        </section>}
        {ready && host && !host.recoveryRequired && <>
          {host.release ? <Release key={[host.current, host.release.sha256, host.release.build].join(":")}
            host={host} target={host.release} controls={controls} />
            : host.feedEnabled && !host.checkError && host.checkedAt && !host.active &&
              <p className="su-title text-emerald-300"><Icon name="review" /> No newer release found at the last check.</p>}
          <OfflinePackage controls={controls} />
          {host.previous && <details className="work-panel su-fold">
            <summary>Roll back to <code>{host.previous}</code></summary>
            {host.rollback?.compatible && host.rollback.build === host.previous
              ? <Release key={[host.current, host.rollback.sha256, host.rollback.build].join(":")}
                host={host} target={host.rollback} controls={controls} rollback />
              : <p>Image rollback is unavailable. Ask the operator to verify the previous package and database migrations, then restore a matching backup if needed.</p>}
          </details>}
        </>}
        {host && <History jobs={host.history} userId={userId} />}
        <Link className="work-link" to="/dashboard/studio" search={{ tab: "admin", panel: "updates" }}>
          Workspace update requests <Icon name="next" />
        </Link>
      </>}
    </section>
  );
}

function Operation({ job, controls }: { job: UpdateJob; controls: Controls }) {
  const scheduled = job.phase === "scheduled";
  return <section className="work-panel su-stack" aria-label="Current operation">
    <div className="su-row">
      <h3 className="work-heading">{action[job.action]} {job.build && <code>{job.build}</code>}</h3>
      <span role="status" className="su-accent">{phase[job.phase]} {scheduled && job.scheduledAt && date(job.scheduledAt)}</span>
    </div>
    {!scheduled && <progress aria-label={phase[job.phase]} />}
    {job.message && <p>{job.message}</p>}
    <p className="text-slate-400">Job <code>{job.id}</code> · Updated {date(job.updatedAt)}</p>
    {scheduled && <button type="button" className="work-control" disabled={controls.busy}
      onClick={() => void controls.submit({ action: "cancel", jobId: job.id })}>Cancel scheduled {action[job.action].toLowerCase()}</button>}
  </section>;
}

function Release({ host, target, controls, rollback = false }: {
  host: UpdateHostStatus; target: UpdateTarget; controls: Controls; rollback?: boolean;
}) {
  const [confirm, setConfirm] = useState<"now" | "later">();
  const { build, sha256 } = target;
  const checking = host.active?.action === "preflight" && host.active.build === build;
  const check = !checking && host.preflight?.build === build && host.preflight.sha256 === sha256 ? host.preflight : null;
  const eligible = check?.passed && target.compatible && (!rollback || check.migrationChange === false);
  const name = rollback ? "rollback" : "update";
  return <section className={rollback ? "su-stack" : "work-panel su-stack su-release"}>
    {!rollback && <div className="su-row">
      <h3 className="work-heading">Update available · <code>{build}</code></h3>
      <span className="su-title su-accent"><Icon name="admin" /> {target.source === "feed" ? "Signed release" : target.source === "upload" ? "Verified package" : "Staged release"}</span>
    </div>}
    {target.notes && <p className="whitespace-pre-wrap">{target.notes}</p>}
    <details className="su-hash">
      <summary>Image SHA-256</summary><code>{sha256}</code>
    </details>
    {check && <div className="su-stack" role="status">
      <strong className={eligible ? "text-emerald-300" : "text-amber-300"}>
        {eligible ? "Compatibility check passed" : "Compatibility check failed"} · {date(check.at)}
      </strong>
      {check.message && <p>{check.message}</p>}
      {check.migrationChange && <p className="su-warning">Database migrations differ. Returning to the previous build may require restoring a backup.</p>}
    </div>}
    <div className="su-row su-divider">
      {!eligible && !checking && <span>{rollback ? "Verify database compatibility before reverting." : "Check compatibility before installation."}</span>}
      <button type="button" className={eligible ? "work-control" : primary} disabled={controls.locked}
        onClick={() => void controls.submit({ action: "preflight", build, sha256 })}>
        {checking ? "Checking compatibility…" : check ? "Check again" : rollback ? "Check rollback compatibility" : "Check compatibility"}
      </button>
      {eligible && <div className="su-actions">
        <button type="button" className="work-control" disabled={controls.locked} onClick={() => setConfirm("later")}>Schedule {name}</button>
        <button type="button" className={primary} disabled={controls.locked} onClick={() => setConfirm("now")}>{rollback ? "Roll back now" : "Update now"}</button>
      </div>}
    </div>
    {confirm && eligible && !controls.locked && <ConfirmChange
      current={host.current} target={target} rollback={rollback} scheduled={confirm === "later"}
      close={() => setConfirm(undefined)}
      onConfirm={scheduledAt => {
        setConfirm(undefined);
        void controls.submit({ action: rollback ? "rollback" : "apply", build, sha256, confirm: true, scheduledAt });
      }}
    />}
  </section>;
}

function ConfirmChange({ current, target, rollback, scheduled, close, onConfirm }: {
  current: string; target: UpdateTarget; rollback: boolean; scheduled: boolean;
  close: () => void; onConfirm: (scheduledAt?: string) => void;
}) {
  const [when, setWhen] = useState("");
  const [error, setError] = useState("");
  const name = rollback ? "rollback" : "update";
  return <LaunchModal labelledBy="change-title" onClose={close}>
    <form className="su-stack" onSubmit={event => {
      event.preventDefault();
      const time = new Date(when);
      if (scheduled && !(time.getTime() > Date.now() && time.getTime() <= Date.now() + 30 * 86_400_000)) {
        setError("Choose a future time within the next 30 days.");
        return;
      }
      onConfirm(scheduled ? time.toISOString() : undefined);
    }}>
      <h2 id="change-title" className="work-heading">{scheduled ? "Schedule" : "Confirm"} appliance {name}</h2>
      <p><code>{current}</code> → <code>{target.build}</code></p>
      <p id="downtime">The appliance will restart for all workspaces. Finish active test runs and verify your backup before maintenance.</p>
      {scheduled && <>
        <label className="su-stack">Maintenance start ({Intl.DateTimeFormat().resolvedOptions().timeZone})
          <input type="datetime-local" className="work-field" required value={when}
            onChange={event => { setWhen(event.target.value); setError(""); }} />
        </label>
        <p>{when ? date(when) : "Choose a local time within 30 days."}</p>
        {error && <p role="alert" className="su-warning">{error}</p>}
      </>}
      <div className="su-actions">
        <button type="button" className="work-control" onClick={close}>Cancel</button>
        <button type="submit" className={primary} aria-describedby="downtime">{scheduled ? "Confirm schedule" : "Confirm " + name}</button>
      </div>
    </form>
  </LaunchModal>;
}

function OfflinePackage({ controls }: { controls: Controls }) {
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const { progress } = controls;
  return <section className="work-panel su-stack">
    <div className="su-row">
      <div><h3 className="work-heading">Offline package</h3>
        <p>Upload a signed <code>.tiupdate</code> file under 8 GiB for verification.</p>
      </div>
      <input ref={picker} type="file" aria-label="Update package" accept=".tiupdate" hidden disabled={controls.locked}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          if (!/\.tiupdate$/i.test(file.name) || file.size < 1 || file.size >= 8 * 1024 ** 3) {
            setError("Choose a nonempty .tiupdate file smaller than 8 GiB.");
            return;
          }
          setError("");
          void controls.submit(file);
        }} />
      {progress === undefined
        ? <button type="button" className="work-control" disabled={controls.locked} onClick={() => picker.current?.click()}>Upload package</button>
        : <button type="button" className="work-control" onClick={controls.abort} disabled={progress === 100}>Stop upload</button>}
    </div>
    {progress !== undefined && <>
      <progress aria-label="Upload progress" max={100} value={progress} />
      <p role="status">{progress === 100 ? "Waiting for upload receipt…" : "Uploading · " + progress + "%"}</p>
    </>}
    {error && <p role="alert" className="su-warning">{error}</p>}
  </section>;
}

function History({ jobs, userId }: { jobs: UpdateJob[]; userId: string }) {
  const [showAll, setShowAll] = useState(false);
  return <section aria-labelledby="history-title" className="work-panel su-stack">
    <h3 id="history-title" className="work-heading">Update history</h3>
    {!jobs.length && <p>No completed operations yet.</p>}
    {(showAll ? jobs : jobs.slice(0, 5)).map(job => (
      <details key={job.id} className="su-record">
        <summary>
          <strong>{action[job.action]} {job.build && <code>{job.build}</code>}</strong>
          <time dateTime={job.updatedAt}>{date(job.updatedAt)}</time>
          <span data-phase={job.phase}>{phase[job.phase]}</span>
        </summary>
        <p>{job.message}</p>
        <p>Job <code>{job.id}</code> · {job.actorId === userId ? "You" : job.actorId}</p>
      </details>
    ))}
    {jobs.length > 5 && <button type="button" className="work-link" onClick={() => setShowAll(!showAll)}>
      {showAll ? "Show recent only" : "Show all " + jobs.length + " operations"}
    </button>}
  </section>;
}
