import { can } from "@/lib/permissions";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { useAuth } from "@/lib/auth";
import type { DefectConnectionSummary, DefectProvider } from "@/lib/defects/types";

const fieldClass = "w-full rounded-lg border border-white/10 bg-[#101218] px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-400 disabled:opacity-50";
const labels: Record<DefectProvider, Array<{ key: string; label: string; placeholder: string; optional?: boolean }>> = {
  clickup: [
    { key: "listId", label: "List ID", placeholder: "901234567890" },
    { key: "reopenStatus", label: "Reopen status (optional)", placeholder: "To Do", optional: true },
  ],
  github: [{ key: "repo", label: "Repository", placeholder: "owner/repository" }],
  linear: [{ key: "teamId", label: "Team UUID", placeholder: "Team ID from Linear settings" }, { key: "reopenStateId", label: "Open workflow state UUID (optional)", placeholder: "Used only when you choose Reopen", optional: true }],
  jira: [{ key: "siteUrl", label: "Jira Cloud site", placeholder: "https://company.atlassian.net" }, { key: "email", label: "API token account email", placeholder: "qa@company.com" }, { key: "projectKey", label: "Project key", placeholder: "QA" }, { key: "issueType", label: "Issue type", placeholder: "Bug", optional: true }, { key: "reopenTransitionId", label: "Reopen transition ID (optional)", placeholder: "Used only when you choose Reopen", optional: true }],
};
const help: Record<DefectProvider, string> = {
  clickup: "Use a personal ClickUp API token with permission to read this List and create and update tasks. Test access checks the List and any reopen status without creating a task.",
  github: "Use a dedicated fine-grained token with repository Issues read/write access. GitHub Checks credentials are not reused.",
  linear: "Use a Linear personal API key allowed to read and create issues for this team. Add an open workflow state to enable explicit reopening.",
  jira: "Use your Jira Cloud account email and a site API token with Browse projects, Create issues, and Transition issues permissions. Custom required fields must have project defaults.",
};
export function DefectConnectionsSection() {
  const { user } = useAuth();
  const canManage = can(user?.activeWorkspace, "integrations:manage");
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["defects", "connections"], queryFn: () => fetchJson<DefectConnectionSummary[]>("/api/defects/connections") });
  const [editing, setEditing] = useState<DefectConnectionSummary | "new" | null>(null);
  const [name, setName] = useState("");
  const [provider, setProvider] = useState<DefectProvider>("github");
  const [config, setConfig] = useState<Record<string, string>>({});
  const [token, setToken] = useState("");
  const [verification, setVerification] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["defects"] });
  const save = useMutation({ mutationFn: () => {
    const existing = editing && editing !== "new" ? editing : null;
    return fetchJson(`/api/defects/connections${existing ? `/${existing.id}` : ""}`, { method: existing ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, ...(existing ? {} : { provider }), config, ...(token ? { token } : {}) }) });
  }, onSuccess: async () => { setEditing(null); setToken(""); await refresh(); } });
  const toggle = useMutation({ mutationFn: (connection: DefectConnectionSummary) => fetchJson(`/api/defects/connections/${connection.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !connection.enabled }) }), onSuccess: refresh });
  const verify = useMutation({ mutationFn: (id: string) => fetchJson<{ target: string }>(`/api/defects/connections/${id}/verify`, { method: "POST" }), onSuccess: ({ target }) => setVerification(`Connected to ${target}. Read access verified. Creating defects also requires write permission.`) });
  const begin = (connection?: DefectConnectionSummary) => { setEditing(connection || "new"); setName(connection?.name || ""); setProvider(connection?.provider || "github"); setConfig(connection?.config || {}); setToken(""); setVerification(""); save.reset(); verify.reset(); };
  const error = state.error || save.error || toggle.error || verify.error;
  return <article className="overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]">
    <header className="flex flex-wrap items-start justify-between gap-4 border-b border-white/5 px-6 py-5"><div><p className="font-mono text-[10px] uppercase tracking-[.18em] text-cyan-300">From failure to fix</p><h2 className="mt-2 font-display text-lg font-bold text-white">Defect tracking</h2><p className="mt-2 max-w-xl text-sm leading-6 text-slate-400">Create a ClickUp task or a Jira, Linear, or GitHub issue from the failure inbox. Recurrences keep the original link and show tracker status separately from verification.</p></div>{canManage && !editing && <button type="button" onClick={() => begin()} className="rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-4 py-2.5 text-sm text-cyan-300">Connect issue tracker</button>}</header>
    <div className="space-y-5 p-6">
      {state.isLoading && <p role="status" className="text-sm text-slate-400">Loading issue trackers…</p>}
      {state.data?.length === 0 && !editing && <p className="text-sm text-slate-400">No issue tracker connected. {canManage ? "Connect a project to start creating defects from failures." : "Connecting a project requires permission to manage integrations."}</p>}
      {state.data?.map((connection) => <div key={connection.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 p-4"><div><p className="text-sm font-semibold text-white">{connection.name} <span className="ml-2 font-mono text-[10px] uppercase text-slate-500">{connection.provider} · {connection.enabled ? "enabled" : "disabled"}</span></p><p className="mt-1 text-xs text-slate-400">{connection.provider === "clickup" ? `List ${connection.config.listId}${connection.config.reopenStatus ? ` · Reopen as ${connection.config.reopenStatus}` : ""}` : connection.config.repo || connection.config.projectKey || connection.config.teamId}</p></div>{canManage && <div className="flex gap-4 text-xs"><button type="button" onClick={() => { setVerification(""); verify.mutate(connection.id); }} disabled={verify.isPending} className="text-cyan-300 disabled:opacity-40">Test access</button><button type="button" onClick={() => begin(connection)} className="text-slate-300">Edit</button><button type="button" onClick={() => toggle.mutate(connection)} disabled={toggle.isPending} className="text-slate-400 disabled:opacity-40">{connection.enabled ? "Disable" : "Enable"}</button></div>}</div>)}
      {editing && canManage && <form className="space-y-4 rounded-xl border border-cyan-400/15 bg-black/15 p-5" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
        <div className="grid gap-4 sm:grid-cols-2"><label className="space-y-2 text-xs text-slate-400"><span>Connection name</span><input required value={name} maxLength={100} onChange={(event) => setName(event.target.value)} className={fieldClass} placeholder="Product defects" /></label><label className="space-y-2 text-xs text-slate-400"><span>Tracker</span><select aria-label="Tracker" value={provider} disabled={editing !== "new"} onChange={(event) => { setProvider(event.target.value as DefectProvider); setConfig({}); setToken(""); }} className={fieldClass}><option value="github">GitHub Issues</option><option value="linear">Linear</option><option value="jira">Jira Cloud</option><option value="clickup">ClickUp</option></select></label></div>
        <div className="grid gap-4 sm:grid-cols-2">{labels[provider].map((field) => <label key={field.key} className="space-y-2 text-xs text-slate-400"><span>{field.label}</span><input required={!field.optional} inputMode={field.key === "listId" ? "numeric" : undefined} pattern={field.key === "listId" ? "[1-9][0-9]{0,19}" : undefined} maxLength={field.key === "reopenStatus" ? 100 : 500} value={config[field.key] || ""} onChange={(event) => setConfig((current) => ({ ...current, [field.key]: event.target.value }))} placeholder={field.placeholder} className={fieldClass} /></label>)}</div>
        {provider === "clickup" && <div className="space-y-1 rounded-lg border border-white/10 bg-white/[0.03] p-3 text-xs leading-5 text-slate-300">
          <p>Copy the List link in ClickUp and enter the numeric List ID, without the full URL.</p>
          <p>To enable reopening, enter an open or active status exactly as it appears in this List. Leave it blank to keep reopening disabled.</p>
          <a className="inline-block text-cyan-300" href="https://developer.clickup.com/docs/authentication" target="_blank" rel="noreferrer">Get a ClickUp API token ↗</a>
        </div>}
        <label className="block space-y-2 text-xs text-slate-400"><span>{editing === "new" ? "API token" : "Replacement API token (leave blank to retain)"}</span><input type="password" autoComplete="new-password" required={editing === "new"} value={token} onChange={(event) => setToken(event.target.value)} maxLength={4096} className={fieldClass} /></label><p className="text-xs leading-5 text-slate-400">{help[provider]} Tokens are encrypted on the server and never returned to this form.</p>
        <div className="flex gap-4"><button type="submit" disabled={save.isPending} className="rounded-lg bg-cyan-400 px-4 py-2.5 text-xs font-bold text-slate-950 disabled:opacity-40">{save.isPending ? "Saving…" : "Save issue tracker"}</button><button type="button" onClick={() => { setEditing(null); setToken(""); }} className="text-xs text-slate-400">Cancel</button></div>
      </form>}
      {verification && <p role="status" className="text-xs text-emerald-300">{verification}</p>}{error && <p role="alert" className="text-xs text-rose-300">{error.message}</p>}
      <p className="text-xs leading-5 text-slate-500">Issue exports contain reproduction steps and authenticated evidence links. Screenshot links are optional. Image files and input values stay in TestImprint. <a href="/docs/defects" className="text-cyan-300">Setup and permissions →</a></p>
    </div>
  </article>;
}
