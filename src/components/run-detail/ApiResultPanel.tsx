import type { ApiStepResult } from "@/lib/runner/types";

export function ApiResultPanel({ value }: { value: string | null | undefined }) {
  let result: ApiStepResult;
  try { if (!value) return null; result = JSON.parse(value) as ApiStepResult; } catch { return null; }
  return <div className="mt-4 rounded-xl border border-[#4a535e] bg-[#222931] p-4">
    <div className="flex flex-wrap items-center gap-2 text-xs"><span className="font-bold text-sky-300">{result.method}</span><span className="break-all font-mono text-slate-300">{result.url}</span><span className={`ml-auto font-semibold ${result.status >= 200 && result.status < 300 ? "text-emerald-300" : "text-amber-300"}`}>{result.status || "No response"}</span><span className="text-slate-500">{result.durationMs}ms</span></div>
    <ul className="mt-3 grid gap-1">{result.assertions?.map((assertion, index) => <li key={index} className={`text-xs ${assertion.passed ? "text-emerald-300" : "text-rose-300"}`}>{assertion.passed ? "✓" : "✕"} {assertion.label}{assertion.message ? ` · ${assertion.message}` : ""}</li>)}</ul>
    <div className="mt-3 grid gap-2 sm:grid-cols-2"><details className="min-w-0 text-xs text-slate-400"><summary className="cursor-pointer">Request evidence</summary><pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-3 text-[11px]">{JSON.stringify(result.request, null, 2)}</pre></details><details className="min-w-0 text-xs text-slate-400"><summary className="cursor-pointer">Response evidence{result.response?.bodyTruncated ? " (truncated)" : ""}</summary><pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-3 text-[11px]">{JSON.stringify(result.response, null, 2)}</pre></details></div>
    <p className="mt-3 text-[11px] leading-5 text-slate-400">Sensitive headers, response keys, environment secrets and secret captures are redacted.</p>
  </div>;
}
