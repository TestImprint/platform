import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import { can } from "@/lib/permissions";

type Target = { build: string; action: "apply" | "rollback"; sha256: string };
type Status = {
  current: string | null; previous: string | null; workspaceId: string; owner: boolean;
  state: "empty" | "available" | "stale" | "invalid"; updatedAt: string | null;
  available: (Target & { compatible: boolean })[];
  history: { at: string; action: string; build: string; status: string; sha256: string }[];
  requests: (Target & { current: string; id: string; createdAt: string })[];
};
const url = "/api/update-center";
const panel = "min-w-0 space-y-3 rounded-xl border border-white/10 bg-white/[0.02] p-4";
const button = "rounded-lg border border-white/15 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50";
const date = (value: string) => new Date(value).toLocaleString();
const actionLabel = (item: Target) => item.action === "apply" ? "Update" : "Rollback";

export default function UpdateCenter() {
  const workspace = useAuth().user?.activeWorkspace;
  if (!workspace || !can(workspace, "operations:manage")) return <p>Manage operations permission is required to view appliance updates.</p>;
  return <Center key={workspace.id} workspaceId={workspace.id} />;
}

function Center({ workspaceId }: { workspaceId: string }) {
  const [confirm, setConfirm] = useState<Target>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const query = useQuery({
    queryKey: ["update-center", workspaceId], retry: false,
    queryFn: ({ signal }) => fetchJson<Status>(url, { signal, cache: "no-store" }),
  });
  if (query.isPending) return <p role="status">Loading release information…</p>;
  if (query.isError || query.data.workspaceId !== workspaceId) return <button className={button} type="button" onClick={() => void query.refetch()}>Could not load updates. Retry</button>;
  const state = query.data;
  async function request(target: Target) {
    setBusy(true);
    setNotice("");
    try {
      const receipt = await fetchJson<{ id: string }>(url + "/requests", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, confirm: true, current: state.current,
          build: target.build, sha256: target.sha256, action: target.action }),
      });
      setNotice("Request " + receipt.id + " recorded. Share the receipt with your appliance operator to schedule maintenance.");
      setConfirm(undefined);
      await query.refetch();
    } catch (err) { setNotice(err instanceof Error ? err.message : "Could not record this request."); }
    finally { setBusy(false); }
  }
  return <section className="min-w-0 space-y-5 text-sm text-slate-300">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-semibold text-white">Appliance updates</h2>
      <Link className="work-link ml-auto" to="/dashboard/settings" search={{ tab: "updates" }}>System updates</Link>
      <button className={button} type="button" disabled={query.isFetching || busy} onClick={() => { setConfirm(undefined); void query.refetch(); }}>Refresh</button>
    </header>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className={panel}><p className="text-slate-400">Running build</p><code className="break-all text-cyan-200">{state.current ?? "Build ID unavailable"}</code></div>
      <div className={panel}><p className="text-slate-400">Previous build</p><code className="break-all">{state.previous ?? "None recorded"}</code></div>
    </div>
    <section className={panel}>
      <h3 className="font-semibold text-white">Offline releases</h3>
      <p>Workspace requests create receipts to share with your operator. Designated operators can install releases in System updates.</p>
      {state.updatedAt && <p className="text-xs text-slate-400">Operator catalog published {date(state.updatedAt)}</p>}
      {state.state === "invalid" || state.state === "stale" ? <p role="alert" className="text-amber-200">The catalog is invalid or belongs to another build. Ask your operator to publish it again.</p>
        : !state.available.length && <p className="text-slate-400">No release is staged. Ask the operator to verify and stage an offline package on the appliance.</p>}
      {state.available.map(item => {
        const blocked = item.action === "rollback" && (!item.compatible || item.build !== state.previous);
        const confirming = confirm?.action === item.action && confirm.sha256 === item.sha256 && confirm.build === item.build;
        return <div key={item.action + item.build} className="space-y-3 border-t border-white/10 pt-4">
          <h4 className="break-words font-semibold text-white">{actionLabel(item)} · {item.build}</h4>
          <code className="block break-all text-xs text-slate-400">SHA256 {item.sha256}</code>
          {blocked ? <p className="text-amber-200">Rollback requires operator review because the database migrations differ.</p>
            : !state.owner ? <p>Only the workspace owner can request this change.</p>
            : confirming ? <div className="flex flex-wrap items-center gap-3">
              <span>The operator will need a maintenance window for all workspaces.</span>
              <button type="button" disabled={busy} className={button} onClick={() => void request(item)}>Confirm request</button>
              <button type="button" disabled={busy} className={button} onClick={() => setConfirm(undefined)}>Cancel</button>
            </div> : <button className={button} type="button" disabled={busy} onClick={() => setConfirm(item)}>Request {actionLabel(item).toLowerCase()}</button>}
        </div>;
      })}
      {notice && <p role="status" className="break-words text-cyan-200">{notice}</p>}
    </section>
    <div className="grid gap-4 lg:grid-cols-2">
      <section className={panel}>
        <h3 className="font-semibold text-white">Operator history</h3>
        {!state.history.length && <p>No published actions.</p>}
        {state.history.map((event, index) => <details key={index} className="border-t border-white/10 pt-2">
          <summary className="cursor-pointer break-words">{event.action} · {event.build} · {event.status}</summary>
          <p className="py-1 text-xs text-slate-400">{date(event.at)}</p>
          <code className="break-all text-xs">SHA256 {event.sha256}</code>
        </details>)}
      </section>
      <section className={panel}>
        <h3 className="font-semibold text-white">Workspace receipts</h3>
        {!state.requests.length && <p>No requests recorded.</p>}
        {state.requests.map(item => <details key={item.id} className="border-t border-white/10 pt-2">
          <summary className="cursor-pointer break-words">{actionLabel(item)} · {item.current} → {item.build}</summary>
          <p className="py-1 text-xs text-slate-400">{date(item.createdAt)} · {item.id}</p>
          <code className="break-all text-xs">SHA256 {item.sha256}</code>
        </details>)}
      </section>
    </div>
  </section>;
}
