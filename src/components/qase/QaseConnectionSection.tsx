import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import type { ActiveWorkspace } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { canManage, danger, field, hint, primary, qasePost, secondary, useQase, type Connection } from "./shared";

const notices = {
  save: "Project verified and connected.",
  verify: "Project access verified.",
  enable: "Qase enabled.",
  disable: "Qase disabled. Imported cases are unchanged.",
  disconnect: "Qase disconnected. Imported cases are unchanged.",
};

export function QaseConnectionSection() {
  const { workspace, connection, query } = useQase();
  return <article id="qase" aria-label="Qase" className="scroll-mt-6 overflow-hidden rounded-xl border border-white/10 bg-white/[0.03] p-4 sm:p-6 [overflow-wrap:anywhere]">
    <header>
      <p className="font-mono text-[10px] uppercase tracking-[.18em] text-cyan-300">Test management</p>
      <h2 className="mt-2 font-display text-lg font-bold text-white">Qase</h2>
      <p className="mt-2 max-w-xl text-sm leading-6 text-slate-400">Import selected cases from one Qase project. Publish individual pass or fail results to a run you choose.</p>
    </header>
    {query.isError ? <div role="alert" className="mt-3 text-sm text-rose-300">{query.error.message}
      <button type="button" className={secondary + " ml-3"} onClick={() => void query.refetch()}>Retry</button>
    </div> : workspace && connection !== undefined
      ? <Project key={workspace.id} workspace={workspace} connection={connection} refreshing={query.isFetching} />
      : <p role="status" className={hint}>Checking Qase connection…</p>}
  </article>;
}

function Project({ workspace, connection, refreshing }: {
  workspace: ActiveWorkspace; connection: Connection | null; refreshing: boolean;
}) {
  const client = useQueryClient();
  const [mode, setMode] = useState<"edit" | "disconnect" | null>(null);
  const [revision, setRevision] = useState<string>();
  const [code, setCode] = useState("");
  // Do not put API tokens in query keys, cached mutation variables or form defaults.
  const token = useRef<HTMLInputElement>(null);
  const manage = canManage(workspace);
  const changed = mode !== null && revision !== connection?.updatedAt;
  const update = useMutation({
    retry: false,
    mutationFn: async (action: keyof typeof notices) => {
      if (action === "save") {
        await qasePost("connection", { code: code.trim().toUpperCase(), token: token.current?.value.trim() });
      } else if (action === "verify") {
        await qasePost("verify", {});
      } else if (action === "disconnect") {
        await fetchJson("/api/qase/connection", { method: "DELETE" });
      } else {
        await fetchJson("/api/qase/connection", {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: action === "enable" }),
        });
      }
    },
    onSuccess: () => setMode(null),
    onSettled: () => client.invalidateQueries({ queryKey: ["qase", workspace.id] }),
  });
  const busy = update.isPending || refreshing;
  function begin(next: typeof mode) {
    update.reset();
    setCode(connection?.code ?? "");
    setRevision(connection?.updatedAt);
    setMode(next);
  }
  return <div className="mt-4 grid min-w-0 gap-3 border-t border-white/10 pt-4">
    {connection ? <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
      <strong className="font-mono text-cyan-200">{connection.code}</strong>
      <span className="font-medium text-white">{connection.title}</span>
      <span className={connection.enabled ? "text-emerald-300" : "text-amber-300"}>{connection.enabled ? "Enabled" : "Disabled"}</span>
    </div> : !mode && <p className={hint}>No project connected to {workspace.name}.</p>}
    {!manage ? <p className={hint}>Changing the Qase connection requires permission to manage integrations.</p>
      : changed ? <div role="alert" className="text-sm text-amber-200">The connection changed. Review the current project before continuing.
        <button type="button" onClick={() => begin(null)} className={secondary + " ml-2"}>Close</button>
      </div>
      : mode === "edit" ? <form onSubmit={event => {
        event.preventDefault();
        if (!busy) update.mutate("save");
      }}>
        <fieldset className="grid min-w-0 gap-3" disabled={busy}>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <label className="grid min-w-0 gap-1.5 text-sm text-slate-300">Qase project code
              <input required className={field} value={code} onChange={event => setCode(event.target.value.toUpperCase())}
                minLength={2} maxLength={10} pattern="[A-Za-z]{2,10}" title="Use 2–10 letters" autoComplete="off" spellCheck={false} placeholder="SHOP" />
            </label>
            <label className="grid min-w-0 gap-1.5 text-sm text-slate-300">Qase API token
              <input required className={field} type="password" autoComplete="new-password" ref={token} data-private
                maxLength={2048} pattern="[!-~]+" title="Use printable characters without spaces" />
            </label>
          </div>
          <p className={hint}>Use the project’s 2–10 letter code and a token that can read cases and publish results. Saving verifies access and enables the project for this workspace.</p>
          {connection && <p className="text-xs leading-5 text-amber-200">Enter a new token to replace the saved connection. Cases from a different project stay here, but you can only publish to the connected project.</p>}
          <div className="flex flex-wrap gap-2">
            <button className={primary} type="submit">{update.isPending ? "Verifying…" : "Verify and save"}</button>
            <button className={secondary} type="button" onClick={() => begin(null)}>Cancel</button>
          </div>
        </fieldset>
      </form>
      : mode === "disconnect" ? <>
        <p className="text-sm text-slate-300">Remove the saved token and disconnect {connection?.code}? Imported cases and their local results will stay in this workspace.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={danger} disabled={busy} onClick={() => update.mutate("disconnect")}>Confirm disconnect</button>
          <button type="button" className={secondary} disabled={busy} onClick={() => begin(null)}>Cancel</button>
        </div>
      </> : <div className="flex flex-wrap gap-2">
        {connection ? <>
          <button type="button" className={secondary} disabled={busy} onClick={() => update.mutate("verify")}>Test Qase access</button>
          <button type="button" className={secondary} disabled={busy} onClick={() => begin("edit")}>Edit Qase</button>
          <button type="button" className={secondary} disabled={busy} onClick={() => update.mutate(connection.enabled ? "disable" : "enable")}>
            {connection.enabled ? "Disable Qase" : "Enable Qase"}
          </button>
          <button type="button" className={danger} disabled={busy} onClick={() => begin("disconnect")}>Disconnect Qase</button>
        </> : <button type="button" className={primary} disabled={busy} onClick={() => begin("edit")}>Connect Qase</button>}
      </div>}
    {update.isError && <p role="alert" className="text-sm text-rose-300">{update.error.message}</p>}
    {update.isSuccess && <p role="status" className="text-sm text-emerald-300">{notices[update.variables]}</p>}
    {!mode && connection?.enabled && can(workspace, "cases:write") &&
      <a href="/dashboard/test-cases?import=qase" className={primary + " w-fit text-slate-950!"}>Import test cases from Qase</a>}
  </div>;
}
