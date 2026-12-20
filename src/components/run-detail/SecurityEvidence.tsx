import { Link } from "@tanstack/react-router";
import { SECURITY_CHECKS, readSecurityReport } from "@/lib/security-policy";
import { SecurityStatus } from "../SecurityPolicy";

function fromMetrics(metrics?: string) {
  try {
    return metrics ? readSecurityReport(JSON.parse(metrics)?.security) : null;
  } catch {
    return null;
  }
}

export function SecurityEvidence({ metrics, missing }: { metrics?: string; missing: boolean }) {
  const report = fromMetrics(metrics);
  if (!report && !missing) return null;
  const status = report?.status ?? "unavailable";
  return (
    <section aria-label="Security checks" className="mt-4 rounded-xl border border-[#454a53] bg-[#23272e] px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h2 className="text-sm font-semibold text-white">Security checks</h2>
          <SecurityStatus status={status} />
          <span className="rounded-md bg-white/[.065] px-2 py-1 text-xs text-slate-300">
            {report?.mode === "report" ? "Report only" : "Enforced"}
          </span>
        </div>
        <Link to="/dashboard/quality" search={{ tab: "policies" }} hash="security-policy"
          className="text-xs font-medium text-cyan-200 hover:underline">Security policy <span aria-hidden="true">→</span></Link>
      </div>
      {report && (
        <p className="mt-2 text-xs leading-5 text-slate-300">
          This attempt recorded {report.documents} {report.documents === 1 ? "page" : "pages"} and {report.apiResponses} API {report.apiResponses === 1 ? "response" : "responses"}.
          {report.mode === "report" && " Results do not affect the release gate."}
        </p>
      )}
      {status === "unavailable" && <p className="mt-1 text-xs leading-5 text-amber-200">This attempt does not have enough evidence to verify the policy.</p>}
      {!!report?.checks.length && (
        <ul className="mt-3 grid gap-x-6 text-xs lg:grid-cols-2">
          {report.checks.map(({ id, passed, failed, unavailable }) => (
            <li key={id} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-white/[.08] py-2.5">
              <span className="font-medium text-slate-200">{SECURITY_CHECKS.find(check => check.id === id)?.label}</span>
              <span className="flex flex-wrap gap-x-2 gap-y-1 tabular-nums">
                {passed > 0 && <span className="text-emerald-300">{passed} passed</span>}
                {failed > 0 && <span className="text-rose-300">{failed} failed</span>}
                {unavailable > 0 && <span className="text-amber-200">{unavailable} unavailable</span>}
                {passed + failed + unavailable === 0 && <span className="text-slate-400">No applicable responses</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
