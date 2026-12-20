import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { useState } from "react";
import { useMutation, useQuery, type QueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { integrationDeliveriesQueryOptions } from "@/lib/api";

type Mapping = { id?: string; repositoryId: number; repoSlug?: string; suiteId: string; previewUrlTemplate: string; browser: string; impactEnabled?: boolean };
type Connection = { id: string; name: string; enabled: boolean; connected: boolean; account?: string; repositories: Array<{ id: number; full_name: string }>; mappings: Mapping[]; lastDeliveryStatus: string | null };
type AppState = { configured: boolean; connections: Connection[] };
const inputClass = "w-full rounded-lg border border-white/10 bg-[#101218] px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-400";

export function GitHubAppSection({ queryClient }: { queryClient: QueryClient }) {
  const state = useQuery({ queryKey: ["github-app"], queryFn: () => fetchJson<AppState>("/api/github-app") });
  const suites = useQuery({ queryKey: ["github-app", "suites"], queryFn: () => fetchJson<Array<{ id: string; name: string }>>("/api/suites") });
  const install = useMutation({
    mutationFn: () => fetchJson<{ url: string }>("/api/github-app/install", { method: "POST" }),
    onSuccess: ({ url }) => { window.location.assign(url); },
  });
  const refresh = async () => {
    await Promise.all([queryClient.invalidateQueries({ queryKey: ["github-app"] }), queryClient.invalidateQueries({ queryKey: ["integrations"] })]);
  };
  return (
    <article className="overflow-hidden rounded-xl border border-cyan-500/20 bg-white/[0.03]">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/5 px-6 py-5">
        <div className="max-w-xl"><p className="mb-2 font-mono text-[10px] uppercase tracking-[.18em] text-cyan-400">Pull request automation</p><h2 className="font-display text-lg font-bold text-white">GitHub App</h2><p className="mt-2 text-sm leading-6 text-slate-400">Run a suite against each pull request’s preview and report its quality gate directly on the commit.</p></div>
        <button type="button" disabled={!state.data?.configured || install.isPending} onClick={() => install.mutate()} className="rounded-lg bg-cyan-400 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-cyan-300 disabled:opacity-40">{install.isPending ? "Connecting…" : "Install GitHub App"}</button>
      </div>
      <div className="space-y-5 px-6 py-5">
        {state.isLoading && <p className="text-sm text-slate-400">Loading GitHub connections…</p>}
        {(state.error || install.error) && <p role="alert" className="text-sm text-rose-300">{(state.error || install.error)?.message}</p>}
        {state.data && !state.data.configured && <p className="text-sm text-slate-400">GitHub App setup is available after your administrator configures it. <a href="/docs/github-checks" className="text-cyan-300 underline">Setup guide</a></p>}
        {state.data?.connections.length === 0 && state.data.configured && <p className="text-sm text-slate-400">Install the App, authorize your account, then choose the repositories and suites to run.</p>}
        {state.data?.connections.map((connection) => <ConnectionEditor key={connection.id} connection={connection} suites={suites.data || []} onChanged={refresh} />)}
      </div>
    </article>
  );
}

function ConnectionEditor({ connection, suites, onChanged }: { connection: Connection; suites: Array<{ id: string; name: string }>; onChanged: () => Promise<void> }) {
  const { user } = useAuth();
  const canMap = can(user?.activeWorkspace, "runs:execute");
  const [mappings, setMappings] = useState(connection.mappings);
  const [showLog, setShowLog] = useState(false);
  const deliveries = useQuery({ ...integrationDeliveriesQueryOptions(connection.id), enabled: showLog });
  const save = useMutation({ mutationFn: () => fetchJson<{ mappings: Mapping[] }>(`/api/github-app/${connection.id}/mappings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mappings }) }), onSuccess: async (result) => { setMappings(result.mappings); await onChanged(); } });
  const toggle = useMutation({ mutationFn: () => fetchJson(`/api/integrations/${connection.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !connection.enabled }) }), onSuccess: onChanged });
  const remove = useMutation({ mutationFn: () => fetchJson(`/api/integrations/${connection.id}`, { method: "DELETE" }), onSuccess: onChanged });
  const change = (index: number, value: Partial<Mapping>) => setMappings((current) => current.map((item, i) => i === index ? { ...item, ...value } : item));
  const error = save.error || toggle.error || remove.error;
  return <section className="rounded-xl border border-white/10 p-4">
    <div className="mb-4 flex flex-wrap items-center gap-3"><h3 className="min-w-0 flex-1 font-semibold text-white">{connection.name}</h3><span className="font-mono text-[10px] uppercase text-slate-400">{!connection.connected ? "Authorization pending" : connection.enabled ? "Connected" : "Paused"}</span><button type="button" onClick={() => setShowLog((value) => !value)} className="text-xs text-slate-300">{showLog ? "Hide log" : "Delivery log"}</button><button type="button" disabled={toggle.isPending} onClick={() => toggle.mutate()} className="text-xs text-cyan-300">{connection.enabled ? "Pause" : "Resume"}</button><button type="button" disabled={remove.isPending} onClick={() => remove.mutate()} className="text-xs text-rose-300">Disconnect</button></div>
    {connection.lastDeliveryStatus === "failed" && <p role="status" className="mb-4 text-xs text-amber-300">The latest Check update failed. Review the delivery log before relying on its commit status.</p>}
    {showLog && <div className="mb-4 rounded-lg border border-white/10 px-4 py-2">{deliveries.isLoading && <p className="py-2 text-xs text-slate-400">Loading deliveries…</p>}{deliveries.error && <p className="py-2 text-xs text-rose-300">{deliveries.error.message}</p>}{deliveries.data?.length === 0 && <p className="py-2 text-xs text-slate-500">No Check deliveries yet.</p>}{deliveries.data?.slice(0, 10).map((item) => <div key={item.id} className="border-b border-white/5 py-2 text-xs last:border-0"><p className={item.errorMessage ? "text-rose-300" : "text-slate-300"}>{item.errorMessage || `${item.event} delivered`}</p><time className="mt-1 block text-[10px] text-slate-500">{new Date(item.createdAt).toLocaleString()}</time></div>)}</div>}
    {connection.connected && <>
      <p className="mb-4 text-xs leading-5 text-slate-400">Checks run for opened, updated, and reopened pull requests from this repository. Drafts and forks are skipped. Preview templates support <code className="text-cyan-200">{"{pr}"}</code> and <code className="text-cyan-200">{"{sha}"}</code>.</p>
      <fieldset disabled={!canMap} className="min-w-0">
      <div className="space-y-4">{mappings.map((mapping, index) => <div key={mapping.id || `new-${index}`} className="grid gap-3 rounded-lg bg-black/20 p-4 md:grid-cols-2">
        <label className="grid gap-1.5 text-xs text-slate-400">Repository<select aria-label={`Repository for mapping ${index + 1}`} className={inputClass} value={mapping.repositoryId} onChange={(event) => change(index, { repositoryId: Number(event.target.value) })}><option value={0}>Choose repository</option>{connection.repositories.map((repo) => <option key={repo.id} value={repo.id}>{repo.full_name}</option>)}</select></label>
        <label className="grid gap-1.5 text-xs text-slate-400">Suite<select aria-label={`Suite for mapping ${index + 1}`} className={inputClass} value={mapping.suiteId} onChange={(event) => change(index, { suiteId: event.target.value })}><option value="">Choose suite</option>{suites.map((suite) => <option key={suite.id} value={suite.id}>{suite.name}</option>)}</select></label>
        <label className="grid gap-1.5 text-xs text-slate-400">Preview URL template<input aria-label={`Preview URL for mapping ${index + 1}`} className={inputClass} placeholder="https://preview-{pr}.example.com" value={mapping.previewUrlTemplate} onChange={(event) => change(index, { previewUrlTemplate: event.target.value })} /></label>
        <label className="grid gap-1.5 text-xs text-slate-400">Browser<select className={inputClass} value={mapping.browser} onChange={(event) => change(index, { browser: event.target.value })}><option value="chromium">Chromium</option><option value="firefox">Firefox</option><option value="webkit">WebKit</option></select></label>
        <label className="flex items-start gap-2 text-xs leading-5 text-slate-400 md:col-span-2"><input type="checkbox" checked={!!mapping.impactEnabled} onChange={(event) => change(index, { impactEnabled: event.target.checked })} className="mt-1" /><span>Use change-aware selection and mandatory smoke tests. Unmapped paths, missing rules, or incomplete GitHub data run the full suite. <a className="text-cyan-300 underline" href="/dashboard/test-data?tab=impact">Manage rules and preview selection</a></span></label>
        <button type="button" onClick={() => setMappings((current) => current.filter((_, i) => i !== index))} className="justify-self-start text-xs text-rose-300">Remove mapping</button>
      </div>)}</div>
      <div className="mt-4 flex flex-wrap gap-3"><button type="button" disabled={mappings.length >= 20} onClick={() => setMappings((current) => [...current, { repositoryId: 0, suiteId: "", previewUrlTemplate: "", browser: "chromium" }])} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300 disabled:opacity-40">Add repository mapping</button><button type="button" disabled={save.isPending || mappings.some((item) => !item.repositoryId || !item.suiteId || !item.previewUrlTemplate)} onClick={() => save.mutate()} className="rounded-lg bg-cyan-400 px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-40">{save.isPending ? "Saving…" : "Save mappings"}</button></div>
      </fieldset>
      {!canMap && <p className="mt-3 text-xs text-slate-400">Changing repository mappings requires permission to execute runs.</p>}
      {save.isSuccess && <p role="status" className="mt-3 text-xs text-emerald-300">Mappings saved. New pull request events will trigger checks.</p>}
    </>}
    {error && <p role="alert" className="mt-3 text-xs text-rose-300">{error.message}</p>}
  </section>;
}
