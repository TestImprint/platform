type Snapshot = { schemaVersion: number; flow: { name: string; revision: number; definitionHash: string }; steps: Array<{ id: string; action: string; selector?: string }>; fragments: Array<{ id: string; revision: number }>; dependencies: Array<{ id: string; revision: number }> };
export function SnapshotEvidencePanel({ raw, deviceConfig }: { raw?: string | null; deviceConfig?: string }) {
  let snapshot: Snapshot;
  let device: { viewport?: { width: number; height: number }; locale?: string; timezoneId?: string; isMobile?: boolean } = {};
  try { if (!raw) return null; snapshot = JSON.parse(raw); if (deviceConfig) device = JSON.parse(deviceConfig); } catch { return null; }
  if (!snapshot?.flow || !Array.isArray(snapshot.steps)) return null;
  return <details className="mt-5 min-w-0 rounded-xl border border-[#454a53] bg-[#262b33] p-4">
    <summary className="cursor-pointer text-sm font-semibold leading-6 text-slate-100">Captured definition · v{snapshot.flow.revision} · {snapshot.steps.length} steps{device.viewport ? ` · ${device.viewport.width} × ${device.viewport.height}` : ""}</summary>
    <p className="mt-3 text-xs leading-6 text-slate-300">This run and its retries use the definition captured when queued. Later edits apply to future runs.</p>
    <div className="mt-3 flex flex-wrap gap-3 text-xs text-slate-300">{deviceConfig && <span>{device.isMobile ? "Mobile" : "Desktop"}</span>}{device.locale && <span>{device.locale}</span>}{device.timezoneId && <span>{device.timezoneId}</span>}<span>{snapshot.fragments?.length ?? 0} fragments · {snapshot.dependencies?.length ?? 0} dependencies</span></div>
    <p className="mt-3 break-all font-mono text-[11px] leading-5 text-slate-400">Definition SHA-256: {snapshot.flow.definitionHash}</p>
    <ol className="mt-4 max-h-72 space-y-2 overflow-auto text-xs text-slate-300">{snapshot.steps.map((step, index) => <li key={`${step.id}:${index}`} className="break-words rounded-lg border border-[#3d444e] bg-[#20242b] px-3 py-2.5"><span className="mr-3 font-mono text-slate-400">{index + 1}</span><span className="font-semibold text-slate-100">{step.action}</span>{step.selector && <code className="ml-3 break-all">{step.selector}</code>}</li>)}</ol>
  </details>;
}
