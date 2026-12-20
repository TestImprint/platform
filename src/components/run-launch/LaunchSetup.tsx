import type { ReactNode } from "react";
import type { ManagedDataSelection } from "../test-data/ManagedDataPicker";

export const launchInput = "min-w-0 w-full rounded-lg border border-white/15 bg-[var(--workspace-input,#10151d)] px-3 py-2.5 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400/30 disabled:opacity-50";
export const launchLabel = "mb-2 block text-xs font-medium text-slate-300";

export function LaunchSettings({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <details className="group min-w-0 rounded-xl border border-white/10 bg-[var(--workspace-panel,#171c24)]">
      <summary aria-label={title} className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-4 py-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0"><span className="block text-sm font-semibold text-slate-100">{title}</span><span className="mt-1 block text-xs leading-5 text-slate-400">{description}</span></span>
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </summary>
      <div className="min-w-0 space-y-4 border-t border-white/10 p-4">{children}</div>
    </details>
  );
}

export function LaunchSummary({ items, note }: { items: Array<{ label: string; value: ReactNode }>; note?: string }) {
  return (
    <section aria-label="Run selection" className="min-w-0 rounded-xl border border-cyan-300/20 bg-[var(--workspace-input,#10151d)] p-4">
      <h4 className="text-xs font-semibold text-cyan-200">Run selection</h4>
      <dl className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">{items.map((item) => <div key={item.label} className="min-w-0"><dt className="text-[11px] text-slate-400">{item.label}</dt><dd className="mt-1 break-words text-xs leading-5 text-slate-100">{item.value}</dd></div>)}</dl>
      {note && <p className="mt-3 border-t border-white/10 pt-3 text-[11px] leading-5 text-slate-400">{note}</p>}
    </section>
  );
}

export function managedDataSummary(selection: ManagedDataSelection) {
  const parts = [
    ...(selection.factoryIds.length ? [`${selection.factoryIds.length} data factor${selection.factoryIds.length === 1 ? "y" : "ies"}`] : []),
    ...(selection.accountPoolIds.length ? [`${selection.accountPoolIds.length} account pool${selection.accountPoolIds.length === 1 ? "" : "s"}`] : []),
    ...(selection.sessionProfileId ? ["reusable authentication session"] : []),
  ];
  return parts.length ? parts.join(" · ") : "No managed resources selected";
}
