import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import type { DefectConnectionSummary, DefectLinkSummary } from "@/lib/defects/types";

export default function FailureDefects({ clusterId, active, canManage }: { clusterId: string; active: boolean; canManage: boolean }) {
  const queryClient = useQueryClient();
  const [connectionId, setConnectionId] = useState("");
  const [includeEvidenceLinks, setIncludeEvidenceLinks] = useState(false);
  const connections = useQuery({ queryKey: ["defects", "connections"], queryFn: () => fetchJson<DefectConnectionSummary[]>("/api/defects/connections") });
  const links = useQuery({ queryKey: ["defects", "links", clusterId], queryFn: () => fetchJson<DefectLinkSummary[]>(`/api/defects/clusters/${clusterId}/links`) });
  const changed = () => queryClient.invalidateQueries({ queryKey: ["defects"] });
  const choices = connections.data?.filter((connection) => connection.enabled && !links.data?.some((link) => link.connectionId === connection.id)) || [];
  const selected = choices.find((choice) => choice.id === connectionId) ?? choices[0];
  const create = useMutation({
    mutationFn: () => fetchJson(`/api/defects/clusters/${clusterId}/issues`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connectionId: selected?.id, includeEvidenceLinks }),
    }),
    onSuccess: async () => { setConnectionId(""); setIncludeEvidenceLinks(false); await changed(); },
    onError: changed,
  });
  const update = useMutation({
    mutationFn: ({ id, reopen }: { id: string; reopen?: boolean }) => fetchJson(`/api/defects/links/${id}/${reopen ? "reopen" : "refresh"}`, { method: "POST" }),
    onMutate: () => create.reset(), onSuccess: changed, onError: changed,
  });
  const pending = create.isPending || update.isPending;
  const error = connections.error || links.error || create.error || update.error;
  return <section className="fi-section" aria-label="Issue tracker links">
    <h3>Linked defects</h3>
    {active && !!links.data?.length && <p>Verify the fix here even if the tracker issue is closed.</p>}
    {links.isLoading && <p role="status" className="text-xs text-slate-500">Loading linked issues…</p>}
    {links.data?.map((link) => {
      const clickUp = link.connection.provider === "clickup";
      const reopenStatus = clickUp ? connections.data?.find((connection) => connection.id === link.connectionId)?.config.reopenStatus : undefined;
      const allowUpdate = canManage && link.connection.enabled;
      const closed = active && link.remoteState === "closed";
      const noun = clickUp ? "task" : "issue";
      return <div key={link.id} className="space-y-2 border-t border-white/10 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            {link.issueUrl ? <a href={link.issueUrl} target="_blank" rel="noreferrer" className="text-xs font-semibold text-cyan-300">{link.issueKey || link.connection.name} ↗</a> : <span className="text-xs text-slate-300">{link.connection.name}</span>}
            <p className="mt-1 text-xs text-slate-400">{link.remoteStatus || link.syncState} · {clickUp ? "ClickUp" : link.connection.provider}{link.lastSyncedAt ? ` · ${new Date(link.lastSyncedAt).toLocaleString()}` : ""}</p>
          </div>
          {allowUpdate && <div className="flex flex-wrap gap-3">
            <button type="button" disabled={pending} onClick={() => update.mutate({ id: link.id })} className="text-xs text-slate-300 disabled:opacity-40">
              {link.issueId ? "Refresh status" : link.syncState === "error" ? `Retry creating ${noun}` : `Find created ${noun}`}
            </button>
            {closed && (!clickUp || reopenStatus) && <button type="button" disabled={pending} onClick={() => update.mutate({ id: link.id, reopen: true })} className="text-xs text-amber-300 disabled:opacity-40">
              {clickUp ? "Reopen ClickUp task" : "Reopen tracker issue"}
            </button>}
          </div>}
        </div>
        {clickUp && allowUpdate && closed && connections.data && <p className="text-xs leading-5 text-slate-400">
          {reopenStatus ? `Reopening sets the task to “${reopenStatus}”.` : "Set an open ClickUp status in Integrations to enable reopening."}
        </p>}
        {link.lastError && <p className="text-xs leading-5 text-amber-200">{link.lastError}</p>}
      </div>;
    })}
    {canManage && selected && links.data && <div className="space-y-3 border-t border-white/10 pt-3">
      <label className="block text-xs text-slate-400">Issue tracker
        <select aria-label="Issue tracker" value={selected.id} disabled={pending} onChange={(event) => setConnectionId(event.target.value)} className="mt-2 w-full rounded-lg border border-white/10 bg-[#101218] px-3 py-2 text-xs text-slate-200">
          {choices.map((connection) => <option key={connection.id} value={connection.id}>{connection.name} · {connection.provider === "clickup" ? "ClickUp" : connection.provider}</option>)}
        </select>
      </label>
      {selected.provider === "clickup" && <p className="text-xs text-slate-400">Creates one task in ClickUp List {selected.config.listId} with failure details and a link to the investigation.</p>}
      <label className="flex items-center gap-2 text-xs text-slate-400"><input type="checkbox" disabled={pending} checked={includeEvidenceLinks} onChange={(event) => setIncludeEvidenceLinks(event.target.checked)} className="accent-cyan-400" />Include authenticated screenshot links</label>
      <button type="button" disabled={pending} onClick={() => { update.reset(); create.mutate(); }} className="rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-3 py-2 text-xs font-semibold text-cyan-300 disabled:opacity-40">
        {create.isPending ? "Creating defect…" : selected.provider === "clickup" ? "Create ClickUp task" : "Create defect"}
      </button>
    </div>}
    {!links.data?.length && !choices.length && !links.isLoading && <p className="text-xs text-slate-400"><a href="/dashboard/settings?tab=integrations" className="text-cyan-300">Connect an issue tracker</a> to create defects here.</p>}
    {error && <p role="alert" className="text-xs text-rose-300">{error.message}</p>}
  </section>;
}
