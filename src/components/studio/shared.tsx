import { useState } from "react";
import { fetchJson } from "@/lib/fetch-json";
import type { Card } from "@/lib/team-studio";

export const panel =
  "work-panel min-w-0 rounded-xl border border-white/10 bg-white/[.025] p-4 space-y-4";
export const btn =
  "work-control inline-flex items-center justify-center gap-1 rounded-lg border border-white/15 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50";
export const primary =
  "work-control work-primary inline-flex items-center justify-center rounded-lg bg-cyan-300 px-4 py-2 font-semibold text-slate-950 hover:bg-cyan-200 disabled:cursor-not-allowed disabled:opacity-50";
export const field =
  "work-field block w-full min-w-0 rounded-lg border border-white/15 bg-obsidian px-3 py-2 text-sm text-white focus:border-cyan-400";
export const heading = "work-heading text-lg font-semibold text-white";
export const row = "flex flex-wrap items-center gap-2";
export const muted = "text-xs leading-relaxed text-slate-400";

export function request<T>(workspace: string, path: string, payload?: unknown) {
  return fetchJson<T>("/api/" + path, {
    method: payload === undefined ? "GET" : "POST",
    headers: { "X-Workspace": workspace, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function useAction(refresh: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function perform(work: () => Promise<unknown>, reload = true) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
      if (reload) await refresh();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not complete the request.",
      );
    } finally {
      setBusy(false);
    }
  }
  return {
    perform,
    busy,
    notice: error ? (
      <p
        role="alert"
        className="rounded-lg border border-rose-400/30 p-3 text-rose-300"
      >
        {error}
      </p>
    ) : null,
  };
}

export function Summary({ card: c }: { card: Card }) {
  const progress = c.total ? Math.round((c.passed / c.total) * 100) : 0;
  return (
    <section className={panel}>
      <div className={row + " justify-between"}>
        <h2 className={heading + " break-words"}>{c.title}</h2>
        <strong className={c.ready ? "text-emerald-300" : "text-amber-300"}>
          {c.ready ? "Ready for review" : "Not ready"}
        </strong>
      </div>
      <div>
        <div className={row + " justify-between"}>
          <span>
            {c.passed} of {c.total} checks passed
          </span>
          <strong>{progress}%</strong>
        </div>
        <div className="flex mt-2 h-2 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
          {[c.passed, c.failed, c.blocked, c.stale, c.other].map((value, index) =>
            <span key={index} className={["bg-emerald-400", "bg-rose-400", "bg-amber-400", "bg-slate-500", "bg-slate-400"][index]} style={{ flexGrow: value }} />
          )}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {Object.entries({
          Failed: c.failed,
          Blocked: c.blocked,
          Stale: c.stale,
          Remaining: c.other,
        }).map(([label, value]) => (
          <div key={label} className="border-l border-white/15 pl-3">
            <dt className={muted}>{label}</dt>
            <dd className="text-xl font-semibold text-white">{value}</dd>
          </div>
        ))}
      </dl>
      <div className={row + " justify-between"}>
        <p>
          {c.gaps} of {c.requirements} requirements without passing coverage
        </p>
        <time className={muted}>{new Date(c.time).toLocaleString()}</time>
      </div>
    </section>
  );
}
