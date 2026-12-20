import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { useAuth } from "@/lib/auth";

export const base = "/api/automation-studio";
export const input = "work-field w-full min-w-0 rounded-lg border border-white/10 bg-[#080c12] px-3 py-2 text-sm text-slate-200 focus:border-cyan-400/60";
export const button = "work-control rounded-lg border border-white/15 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-white/5 disabled:opacity-40";
export const primary = "work-control work-primary rounded-lg bg-cyan-400 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-300 disabled:opacity-40";
export const panel = "work-panel min-w-0 space-y-4 rounded-xl border border-white/10 bg-[#0b0f15] p-4 sm:p-5";
export const split = "grid min-w-0 gap-5 lg:grid-cols-[minmax(280px,2fr)_minmax(0,3fr)]";
export const link = "break-words text-cyan-300 underline-offset-4 hover:underline";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-xs font-medium text-slate-300">{label}{children}</label>;
}
export function Heading({ children }: { children: ReactNode }) {
  return <h3 className="font-display text-lg font-semibold text-white">{children}</h3>;
}
export function Notice({ error, loading }: { error?: Error | null; loading?: boolean }) {
  if (error) return <p role="alert" className="rounded-lg border border-rose-400/30 p-3 text-rose-300">{error.message}</p>;
  return loading ? <p role="status">Working…</p> : null;
}

export function useData<T>(path: string, enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["automation-studio", user?.activeWorkspace?.id, path],
    queryFn: ({ signal }) => fetchJson<T>(path, { signal }),
    enabled, retry: false,
  });
}

export function post<T>(path: string, body: unknown) {
  return fetchJson<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

export function useTask() {
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (err) { setError(err instanceof Error ? err : new Error("Please try again.")); }
    finally { setBusy(false); }
  }
  return { run, busy, feedback: <Notice error={error} loading={busy} /> };
}
