import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { planningWrite, type CaseChoice, type Readiness } from "@/lib/release-api";

import { StateLabel, SymbolIcon } from "./releaseUi";
import "./releases.css";
import "./planning-detail.css";

export const inputStyle = "rl-field w-full";
export const primaryStyle = "rl-button rl-primary";
export const secondaryStyle = "rl-button";
export function usePlanningAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method = "POST", body }: { path: string; method?: string; body?: unknown }) =>
      planningWrite<any>(path, method, body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["planning"] });
    },
  });
}
export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`pd-panel ${className}`}>{children}</section>;
}
export const Badge = StateLabel;
export function ErrorMessage({ error }: { error?: Error | null }) {
  return error ? (
    <p role="alert" className="rounded-lg border border-rose-400/20 bg-rose-400/5 px-4 py-3 text-sm text-rose-300">
      {error.message}
    </p>
  ) : null;
}
export function ReadinessStrip({ readiness }: { readiness: Readiness }) {
  const parts = [
    ["Passed", readiness.passed, "var(--color-emerald-400)"],
    ["Needs work", readiness.failed + readiness.blocked + readiness.stale, "var(--color-rose-400)"],
    ["Remaining", readiness.untested + readiness.retest + readiness.pending + readiness.skipped, "var(--muted)"],
  ] as const;
  return (
    <section className="pd-summary" aria-label="Plan readiness">
      <div className="pd-readiness">
        <div>
          <SymbolIcon name={readiness.ready ? "plan" : "warning"} />
          <strong>{readiness.ready ? "Ready for approval" : "Evidence needed"}</strong>
          <span>{readiness.total} selected test cases</span>
        </div>
        <div className="pd-bar" aria-hidden="true">
          {parts
            .filter(([, n]) => n > 0)
            .map(([label, n, tone]) => (
              <i key={label} style={{ flex: n, background: tone }} />
            ))}
        </div>
      </div>
      {parts.map(([label, count, tone]) => (
        <div key={label}>
          <span>{label}</span>
          <strong style={{ color: tone }}>{count}</strong>
        </div>
      ))}
    </section>
  );
}
export function CasePicker({
  cases,
  selected,
  onChange,
  excluded = [],
}: {
  cases: CaseChoice[];
  selected: string[];
  onChange: (ids: string[]) => void;
  excluded?: string[];
}) {
  const [search, setSearch] = useState("");
  const available = cases.filter(
    (item) =>
      item.status !== "archived" &&
      !excluded.includes(item.id) &&
      item.title.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <div>
      <label className="grid gap-2 text-xs text-slate-400">
        Find test cases
        <input
          className={inputStyle}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search cases by title"
        />
      </label>
      <div className="mt-3 max-h-52 overflow-auto rounded-lg border border-white/10">
        {available.map((item) => (
          <label
            key={item.id}
            className="flex cursor-pointer items-start gap-3 border-b border-white/5 px-3 py-3 text-sm text-slate-300 last:border-0 hover:bg-white/[.03]"
          >
            <input
              type="checkbox"
              checked={selected.includes(item.id)}
              onChange={(event) =>
                onChange(event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))
              }
              className="mt-1 accent-cyan-400"
            />
            <span className="min-w-0 break-words">{item.title}</span>
          </label>
        ))}
        {available.length === 0 && (
          <p className="p-5 text-xs text-slate-500">
            No matching cases. Create a test case first, or adjust your search.
          </p>
        )}
      </div>
      <p className="mt-2 text-xs text-slate-500">
        {selected.length} selected · Each selection freezes the current definition.
      </p>
    </div>
  );
}
