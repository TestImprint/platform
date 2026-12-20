import type { NativeQualityReport } from "@/lib/mobile/types";

const statusStyle = { passed: "border-emerald-400/20 bg-emerald-400/5 text-emerald-300", failed: "border-rose-400/20 bg-rose-400/5 text-rose-300", unsupported: "border-amber-400/20 bg-amber-400/5 text-amber-200", error: "border-rose-400/20 bg-rose-400/5 text-rose-300" };
const names = { startup: "App startup readiness", memory: "App memory", crash: "Crash and ANR observation", network: "Network conditions", permission: "Permission state", lifecycle: "App lifecycle",biometric:"Biometric scenario" };
const number = (value: number) => Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "Unavailable";

export function NativeQualityEvidence({ report }: { report: NativeQualityReport }) {
  if (!report?.checks?.length) return null;
  const unsuccessful = report.checks.filter((check) => check.status !== "passed").length;
  return <section aria-label="Native quality checks" className="space-y-4 rounded-xl border border-cyan-400/15 bg-black/15 p-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-sm font-semibold text-white">Native quality and resilience</h3><p className="mt-1 text-xs leading-5 text-slate-400">Measured checks and verified device conditions from this execution.</p></div><span className={`rounded-full border px-2.5 py-1 text-[10px] ${unsuccessful ? statusStyle.failed : statusStyle.passed}`}>{report.checks.length - unsuccessful}/{report.checks.length} passed</span></div>
    <ol className="space-y-3">{report.checks.map((check, index) => <li key={`${check.stepId}-${index}`} className="min-w-0 rounded-lg border border-white/10 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-xs font-semibold text-slate-200">{names[check.kind] || check.kind}</h4><span className={`rounded-full border px-2 py-0.5 text-[10px] capitalize ${statusStyle[check.status] || statusStyle.error}`}>{check.status}</span></div>
      {check.metric && <p className="mt-2 break-words font-mono text-sm text-white">{number(check.metric.value)} {check.metric.unit}{check.metric.maximum !== undefined && <span className="text-xs text-slate-400"> · budget ≤ {number(check.metric.maximum)} {check.metric.unit}</span>}</p>}
      {check.metric?.includesDriverLatency && <p className="mt-2 text-[11px] leading-5 text-amber-200/85">Launch-to-visible readiness includes driver and network latency. It is not an OS startup benchmark.</p>}
      {check.message && <p className="mt-2 break-words text-xs leading-5 text-slate-300">{check.message}</p>}
      <p className="mt-2 break-all font-mono text-[10px] text-slate-500">{check.source} · step {check.stepId}</p>
      <p className="mt-1 text-[10px] text-slate-500"><time dateTime={check.startedAt}>{new Date(check.startedAt).toLocaleTimeString()}</time> → <time dateTime={check.finishedAt}>{new Date(check.finishedAt).toLocaleTimeString()}</time></p>
      {check.details && <details className="mt-2"><summary className="cursor-pointer text-[11px] text-cyan-300">Check details</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-black/20 p-3 text-[10px] leading-5 text-slate-400">{JSON.stringify(check.details, null, 2)}</pre></details>}
    </li>)}</ol>
    {!!report.capabilities?.length && <details><summary className="cursor-pointer text-xs text-slate-400">Driver capabilities and limitations</summary><ul className="mt-3 space-y-2 text-[11px] leading-5 text-slate-400">{report.capabilities.map((capability) => <li key={capability.name}><span className="font-semibold text-slate-300">{capability.name}</span> · {capability.supported === true ? "Available" : capability.supported === false ? "Unsupported" : "Not probed"}{capability.reason ? ` — ${capability.reason}` : ""}</li>)}</ul></details>}
  </section>;
}
