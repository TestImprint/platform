import { useState, type FormEvent } from "react";
import { fetchJson } from "@/lib/fetch-json";
import { assessmentProfiles, assessmentRules, type AssessmentProfile } from "@/lib/security-assessment";
import type { ImportedReport, RunEvidence } from "@/lib/security-center";
import { readHarCapture } from "@/lib/security-har";
import { SECURITY_CHECKS, type VulnerabilityThreshold } from "@/lib/security-policy";

type Props = {
  workspaceId: string;
  runs: RunEvidence[];
  threshold: VulnerabilityThreshold;
  refresh: (saved: ImportedReport) => Promise<unknown>;
  onCancel: () => void;
  onPolicy: () => void;
  runsLoading?: boolean;
  runsError?: boolean;
  onRetryRuns?: () => void;
};
type Capture = ReturnType<typeof readHarCapture>;
const profiles = Object.keys(assessmentProfiles) as AssessmentProfile[];

function missingEvidence({ security, eligible }: RunEvidence) {
  if (security.checks.some(check => check.unavailable)) return "Missing observations";
  if (!security.checks.length || security.checks.every(check => !check.passed && !check.failed)) return "Unobserved checks";
  if (eligible === false) return "Run unavailable for assessment";
  return "";
}

function supports(origin: Capture["origins"][number], profile: AssessmentProfile) {
  if (assessmentProfiles[profile].requiresDocument) return origin.documents > 0;
  if (profile === "api") return origin.apiResponses > 0;
  return origin.documents + origin.apiResponses > 0;
}

function responseCounts(pages: number, apis: number) {
  return `${pages} ${pages === 1 ? "page" : "pages"} · ${apis} API ${apis === 1 ? "response" : "responses"}`;
}

export default function NewAssessment({ workspaceId, runs, threshold, refresh, onCancel, onPolicy,
  runsLoading, runsError, onRetryRuns }: Props) {
  const [source, setSource] = useState<"har" | "run-checks">("har");
  const [capture, setCapture] = useState<Capture>();
  const [selectedOrigin, setSelectedOrigin] = useState("");
  const [selectedProfile, setSelectedProfile] = useState<AssessmentProfile>();
  const [runId, setRunId] = useState("");
  const [reading, setReading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const har = source === "har";
  const origin = capture?.origins.find(item => item.origin === selectedOrigin);
  const profile = selectedProfile && (!origin || supports(origin, selectedProfile))
    ? selectedProfile : origin && !origin.documents ? "api" : "web";
  const firstEligible = runs.find(item => !missingEvidence(item));
  const run = runs.find(item => item.id === runId && !missingEvidence(item));
  const ready = har ? !!origin && supports(origin, profile) : !!run;
  const scope = har ? origin : run?.security;
  const pages = har && profile === "api" ? 0 : scope?.documents;
  const checks = har ? assessmentProfiles[profile].checks : run?.security.checks.map(check => check.id) ?? [];

  async function readCapture(file: File) {
    setReading(true);
    setError("");
    setCapture(undefined);
    setSelectedOrigin("");
    try {
      if (file.size > 32 * 1024 * 1024) throw new Error("Choose a HAR file of 32 MiB or less.");
      // Keep reduced counts and request scope identities for local hashing.
      // The original HAR never enters form or query state.
      const parsed = readHarCapture(await file.text());
      const first = parsed.origins.find(item => item.documents > 0) ?? parsed.origins[0];
      setCapture(parsed);
      setSelectedOrigin(first.origin);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to read the HAR file.");
    } finally {
      setReading(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || pending || reading) return;
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get("name") ?? "").trim();
    if (!name) return setError("Enter an assessment name.");
    setPending(true);
    setError("");
    try {
      const evidence = har && capture && origin
        ? { report: await capture.assess(origin.origin, profile), commitSha: String(fields.get("sha") ?? "").trim() || undefined }
        : { report: { runId } };
      const saved = await fetchJson<ImportedReport>("/api/quality/security-reports", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
        body: JSON.stringify({ name, format: source, ...evidence }),
      });
      await refresh(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to complete the assessment.");
    } finally {
      setPending(false);
    }
  }

  return <form aria-label="New assessment" onSubmit={submit} className="sc-panel sc-assessment">
    <header className="sc-header sc-pad">
      <div>
        <h2>New assessment</h2>
        <p>Check recorded responses against the workspace threshold. The assessment sends no requests to the site.</p>
      </div>
    </header>
    <div className="sc-assessment-body">
      <fieldset disabled={pending || reading} className="sc-assessment-fields sc-pad">
        <div>
          <h3>Source</h3>
          <div role="group" aria-label="Assessment source" className="sc-source">
            <button type="button" aria-pressed={har} onClick={() => { setSource("har"); setError(""); }}>HAR file</button>
            <button type="button" aria-pressed={!har} onClick={() => {
              if (har) setRunId(run?.id ?? firstEligible?.id ?? "");
              setSource("run-checks");
              setError("");
            }}>Test run</button>
          </div>
        </div>
        {har ? <>
          <div>
            <label className="sc-har-picker">
              <input type="file" aria-label="HAR file" accept=".har,.json,application/json" onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void readCapture(file);
              }} />
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6ZM14 3v6h6M8 12h5m-5 4h8"/>
              </svg>
              <span>{reading ? "Reading capture…" : capture ? "Change HAR file" : "Choose HAR file"}</span>
              <small>HAR or JSON · up to 32 MiB</small>
            </label>
            <p>Export a HAR from your browser’s Network panel. The file stays in this browser. Only the assessment summary and your report details are sent.</p>
          </div>
          {capture && <label>Origin
            <select className="sc-field" value={selectedOrigin} onChange={event => { setSelectedOrigin(event.target.value); setError(""); }}>
              {capture.origins.map(item => <option key={item.origin} value={item.origin}>
                {item.origin} · {responseCounts(item.documents, item.apiResponses)}
              </option>)}
            </select>
          </label>}
          <div>
            <label>Assessment profile
              <select className="sc-field" value={profile} onChange={event => { setSelectedProfile(event.target.value as AssessmentProfile); setError(""); }}>
                {profiles.map(key => <option key={key} value={key} disabled={origin && !supports(origin, key)}>
                  {assessmentProfiles[key].label}
                </option>)}
              </select>
            </label>
            <p>{assessmentProfiles[profile].description}</p>
          </div>
        </> : <div>
          <label>Test run
            <select className="sc-field" value={run?.id ?? ""} disabled={!runs.length} onChange={event => { setRunId(event.target.value); setError(""); }}>
              {!run && <option value="" disabled>{firstEligible ? "Choose a run" : "No eligible runs"}</option>}
              {runs.map(item => {
                const reason = missingEvidence(item);
                return <option key={item.id} value={item.id} disabled={!!reason}>
                  {item.flowName} · {new Date(item.createdAt).toLocaleString()}{reason && " · " + reason}
                </option>;
              })}
            </select>
          </label>
          {runsLoading ? <p role="status">Loading recent runs…</p>
            : runsError ? <p role="alert">Could not load recent runs. <button type="button" className="sc-link" onClick={onRetryRuns}>Retry</button></p>
            : firstEligible
            ? <p>Uses the checks recorded during this run and its commit SHA when available. Incomplete runs cannot be assessed.</p>
            : <p>{runs.length ? "Every applicable selected check needs a result and complete observations." : "Enable response checks in Policy, then complete a browser or API run."} <button type="button" className="sc-link" onClick={onPolicy}>Review policy</button></p>}
        </div>}
        <div>
          <label>Assessment name
            <input className="sc-field" name="name" required maxLength={100} placeholder="Checkout staging" />
          </label>
          <p>Reuse this name to compare assessments. Keep sensitive details out of the name.</p>
        </div>
        {har && <label>Commit SHA <small>(optional)</small>
          <input className="sc-field font-mono" name="sha" aria-label="Commit SHA" pattern="[0-9a-fA-F]{7,64}"
            title="Use 7 to 64 hexadecimal characters" spellCheck={false} placeholder="7–64 hexadecimal characters" />
        </label>}
      </fieldset>
      <section className="sc-assessment-rules sc-pad" aria-label="Check preview">
        <div className="sc-between">
          <h3>Check preview</h3>
          <span className="sc-kicker">Severity if failed</span>
        </div>
        <p aria-live="polite">{ready && scope ? responseCounts(pages ?? 0, scope.apiResponses)
          : har ? "Choose a capture to see the response counts." : "Choose a completed run to see its checks."}</p>
        <ul>{checks.map(id => {
          const { severity, title } = assessmentRules[id];
          const skipped = ready && !pages && SECURITY_CHECKS.some(item => item.id === id && item.scope === "document");
          return <li key={id}>
            <span>{title}</span>
            {skipped ? <small>No pages</small> : <span className="sc-severity"><i className={severity} />{severity}</span>}
          </li>;
        })}</ul>
        <p className="sc-gate-note">{threshold === "report"
          ? "Report only. Findings will be saved without failing this assessment."
          : <>One finding rated <strong>{threshold}</strong> or higher fails this assessment.</>}</p>
      </section>
    </div>
    <footer className="sc-actions sc-pad">
      {error && <span role="alert">{error}</span>}
      <button type="button" disabled={pending} className="sc-button" onClick={onCancel}>Cancel</button>
      <button type="submit" className="sc-button sc-primary" disabled={!ready || reading || pending}>
        {pending ? "Assessing…" : "Run assessment"}
      </button>
    </footer>
  </form>;
}
