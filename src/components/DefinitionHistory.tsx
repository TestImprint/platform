import { can } from "@/lib/permissions";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { useAuth } from "@/lib/auth";

type Revision = { id: string; version: number; contentHash: string; createdAt: string; definition: Record<string, unknown> };
function printable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(printable);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /password|token|secret|authorization|cookie/i.test(key) || (key === "value" && (value as { sensitive?: boolean }).sensitive) ? "[redacted]" : printable(item)]));
  return value;
}

export default function DefinitionHistory({ entityType, entityId }: { entityType: "flow" | "test-case" | "fragment"; entityId: string }) {
  const { user } = useAuth();
  const canRestore = can(user?.activeWorkspace, entityType === "test-case" ? "cases:write" : "flows:write");
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState("");
  const revisions = useQuery({ queryKey: ["definitions", entityType, entityId], queryFn: () => fetchJson<Revision[]>(`/api/definitions/${entityType}/${entityId}`) });
  const latest = revisions.data?.[0];
  const selected = revisions.data?.find((revision) => revision.id === selectedId) ?? revisions.data?.[1] ?? latest;
  const restore = useMutation({
    mutationFn: () => fetchJson(`/api/definitions/${entityType}/${entityId}/restore`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revisionId: selected?.id, expectedVersion: latest?.version }) }),
    onSuccess: async () => { await queryClient.invalidateQueries(); window.location.reload(); },
  });
  const changed = latest && selected ? [...new Set([...Object.keys(latest.definition), ...Object.keys(selected.definition)])].filter((key) => JSON.stringify(latest.definition[key]) !== JSON.stringify(selected.definition[key])) : [];
  return (
    <section className="space-y-5 rounded-xl border border-white/10 bg-[#0b0d12]/80 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4"><div><p className="font-mono text-[10px] uppercase tracking-[.2em] text-cyan-300">Definition history</p><h2 className="mt-2 font-display text-xl font-semibold text-white">Review and restore revisions</h2><p className="mt-2 text-xs leading-5 text-slate-400">Restoring creates a new revision. Existing runs retain their original execution definition.</p></div>{latest && <span className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300">Current · v{latest.version}</span>}</div>
      {revisions.isLoading && <p role="status" className="text-sm text-slate-400">Loading revision history…</p>}{(revisions.error || restore.error) && <p role="alert" className="text-xs text-rose-300">{(revisions.error || restore.error)?.message}</p>}
      {selected && latest && <><div className="flex flex-wrap items-end gap-4"><label className="min-w-0 basis-full flex-1 space-y-2 text-xs text-slate-400 sm:basis-0"><span>Compare with revision</span><select aria-label="Compare with revision" value={selected.id} onChange={(event) => { setSelectedId(event.target.value); restore.reset(); }} className="w-full rounded-lg border border-white/10 bg-[#101218] px-3 py-2.5 text-sm text-white">{revisions.data?.map((revision) => <option key={revision.id} value={revision.id}>v{revision.version} · {new Date(revision.createdAt).toLocaleString()}</option>)}</select></label><button type="button" disabled={!canRestore || selected.id === latest.id || restore.isPending} onClick={() => restore.mutate()} className="w-full rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-4 py-2.5 text-xs sm:w-auto font-semibold text-cyan-300 disabled:opacity-40">{restore.isPending ? "Restoring…" : "Restore selected revision"}</button></div><p className="text-xs text-slate-400">{changed.length ? `Changed fields: ${changed.join(", ")}` : "These revisions have the same definition."}</p><div className="grid min-w-0 gap-4 lg:grid-cols-2">{[{ label: `Selected · v${selected.version}`, value: selected }, { label: `Current · v${latest.version}`, value: latest }].map(({ label, value }) => <div key={label} className="min-w-0 overflow-hidden rounded-xl border border-white/10"><p className="border-b border-white/10 px-4 py-3 text-xs font-semibold text-white">{label}</p><pre className="max-h-[520px] overflow-auto bg-black/30 p-4 text-[11px] leading-5 text-slate-400">{JSON.stringify(printable(value.definition), null, 2)}</pre></div>)}</div></>}
    </section>
  );
}
