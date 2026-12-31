import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { QualityPolicy } from "@/lib/api";
import { fetchJson } from "@/lib/fetch-json";
import { SECURITY_CHECKS, type SecurityReport } from "@/lib/security-policy";

const modes = [
  { value: "off", label: "Off", note: "New runs skip security checks. Previous results stay available." },
  { value: "report", label: "Report only", note: "Record results on new runs without affecting the run’s quality verdict." },
  { value: "enforce", label: "Enforce", note: "Fail the run’s quality check when checks fail or evidence is unavailable." },
] as const;

export function SecurityPolicy({ policy, onChange, canManage }: {
  policy: QualityPolicy;
  onChange: (policy: QualityPolicy) => void;
  canManage: boolean;
}) {
  const { securityMode, securityChecks } = policy;
  const enabled = securityMode !== "off";
  return (
    <section id="security-policy" aria-label="Security policy" className="min-w-0 scroll-mt-24 rounded-xl border border-white/10 bg-[var(--workspace-panel)] p-5 sm:p-6 xl:col-span-2">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-semibold text-white">Security policy</h2>
          <p className="mt-1 max-w-xl text-sm leading-6 text-slate-400">
            Check page and API responses during normal test runs. No extra requests are sent.
          </p>
        </div>
        <fieldset disabled={!canManage} aria-label="Security mode" className="grid w-full min-w-0 grid-cols-[.7fr_1.3fr_1fr] rounded-lg border border-white/10 bg-black/20 p-1 sm:w-80">
          {modes.map(({ value, label }) => (
            <label key={value} className="min-w-0">
              <input type="radio" name="security-mode" value={value} checked={securityMode === value}
                onChange={() => onChange({ ...policy, securityMode: value })} className="peer sr-only" />
              <span className="flex min-h-10 cursor-pointer items-center justify-center rounded-md px-1 text-center text-xs font-semibold text-slate-300 transition-colors hover:bg-white/5 peer-checked:bg-cyan-300 peer-checked:text-slate-950 peer-focus-visible:ring-2 peer-focus-visible:ring-white peer-disabled:cursor-default">
                {label}
              </span>
            </label>
          ))}
        </fieldset>
      </div>
      <p aria-live="polite" className={`mt-3 text-xs leading-5 ${securityMode === "enforce" ? "text-amber-200" : "text-slate-300"}`}>
        {modes.find(mode => mode.value === securityMode)?.note}
      </p>
      {enabled && (
        <fieldset disabled={!canManage} className="mt-5 min-w-0">
          <legend className="mb-2 text-xs font-semibold text-slate-200">Security checks · {securityChecks.length} selected</legend>
          <div className="grid gap-x-6 md:grid-cols-2">
            {SECURITY_CHECKS.map(({ id, label, description, scope }) => (
              <label key={id} className="flex min-w-0 items-start gap-3 border-t border-white/[.08] py-3.5">
                <input type="checkbox" aria-label={label} checked={securityChecks.includes(id)}
                  onChange={event => onChange({ ...policy, securityChecks: event.target.checked
                    ? [...securityChecks, id] : securityChecks.filter(other => other !== id) })}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-cyan-300" />
                <span className="min-w-0">
                  <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="text-sm font-medium text-white">{label}</span>
                    <span className="font-mono text-[11px] text-slate-400">{scope === "all" ? "Page + API" : "Page only"}</span>
                  </span>
                  <span className="mt-1 block break-words text-xs leading-5 text-slate-400">{description}</span>
                </span>
              </label>
            ))}
          </div>
          {!securityChecks.length && <p role="alert" className="mt-1 text-sm text-amber-200">Select at least one check before publishing.</p>}
          {securityChecks.length > 0 && !SECURITY_CHECKS.some(check => check.scope === "all" && securityChecks.includes(check.id)) && (
            <p className="mt-1 text-xs leading-5 text-amber-200">Only page checks are selected. API-only runs will have no applicable evidence.</p>
          )}
        </fieldset>
      )}
      {!canManage && <p className="mt-3 text-xs text-slate-400">Only members with Manage quality permission can change this policy.</p>}
    </section>
  );
}

const tones = {
  passed: "text-emerald-300",
  failed: "text-rose-300",
  unavailable: "text-amber-200",
};

export function SecurityStatus({ status }: { status: SecurityReport["status"] }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${tones[status]}`}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {{ passed: "Passed", failed: "Failed", unavailable: "Unavailable" }[status]}
    </span>
  );
}

type SecurityRun = import("@/lib/security-center").RunEvidence;

export function SecurityHistory({ workspaceId, timeAgo }: { workspaceId?: string; timeAgo: (date: string) => string }) {
  const { data, isPending, error } = useQuery({
    queryKey: ["quality", "security-runs", workspaceId],
    queryFn: ({ signal }) => fetchJson<{ runs: SecurityRun[] }>("/api/quality/security-runs", { signal, headers: workspaceId ? { "X-Workspace": workspaceId } : {} }),
    enabled: !!workspaceId,
  });
  return (
    <section aria-label="Recent security checks" className="mt-6 overflow-hidden rounded-xl border border-white/10 bg-[var(--workspace-panel)]">
      <h2 className="px-5 pt-5 font-display text-lg font-semibold text-white">Recent security checks</h2>
      {isPending || error || !data?.runs.length ? (
        <p role={error ? "alert" : "status"} className="px-5 pb-5 pt-2 text-sm text-slate-400">
          {error ? "Could not load recent checks." : isPending ? "Loading checks…" : "Results appear here after a run with security checks enabled."}
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-white/[.07]">
          {data.runs.map(({ id, flowName, createdAt, security }) => (
            <li key={id}>
              <Link to="/dashboard/runs/$id" params={{ id }}
                className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-5 py-3 hover:bg-white/[.035] focus-visible:outline-cyan-300 sm:grid-cols-[minmax(0,1fr)_6rem_7rem_7rem]">
                <span className="truncate text-sm font-medium text-cyan-200">{flowName}</span>
                <SecurityStatus status={security.status} />
                <span className="text-xs text-slate-400">{security.mode === "enforce" ? "Enforced" : "Report only"} · {security.checks.length} {security.checks.length === 1 ? "check" : "checks"}</span>
                <time dateTime={createdAt} title={new Date(createdAt).toLocaleString()} className="text-right font-mono text-xs text-slate-400">{timeAgo(createdAt)}</time>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
