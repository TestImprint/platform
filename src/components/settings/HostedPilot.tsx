import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";

type Pilot = { workspaceId: string; available: boolean; optedIn: boolean; used: number; limit: number; paused: boolean };
type Applicant = { email: string; createdAt: string; status: string; notified: boolean };
type Administration = {
  queueConnected: boolean; requests: Applicant[]; hasMore: boolean; google: boolean;
  ai: {
    configured: boolean; enabled: boolean; budget: number; reserved: number; limit: number;
    workspaces: { id: string; name: string; enabled: boolean; optedIn: boolean; used: number }[];
  };
};

function usePilotAction(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ path, body }: { path: "pilot" | "administration/ai" | "administration/requests"; body: object }) =>
      fetchJson("/api/hosted/" + path, {
        method: path === "administration/requests" ? "POST" : "PUT",
        headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
        body: JSON.stringify(body),
      }),
    onSettled: async () => {
      await Promise.all(["hosted-pilot", "hosted-admin", "ai-status"].map(key =>
        client.invalidateQueries({ queryKey: [key] })));
    },
  });
}

export function HostedAiSettings({ workspaceId, owner }: { workspaceId: string; owner: boolean }) {
  const action = usePilotAction(workspaceId);
  const { data, error } = useQuery({
    queryKey: ["hosted-pilot", workspaceId],
    queryFn: () => fetchJson<Pilot>("/api/hosted/pilot", { headers: { "X-Workspace": workspaceId } }),
  });
  if (error) return <p role="alert">{error.message}</p>;
  if (!data) return <p role="status">Loading AI settings…</p>;
  return (
    <section className="hosted-panel">
      <h2>AI test drafts</h2>
      <p>Turn a requirement into draft test cases. Review the steps and expected results before saving any case.</p>
      <div className="hosted-row">
        <div>
          <h3>{!data.available ? "Pilot unavailable" : data.optedIn ? "Enabled for this workspace" : "Off for this workspace"}</h3>
          <p>{data.used} of {data.limit} attempts used this month. Resets on the first day of each month at 00:00 UTC.</p>
          {data.paused && <p>Monthly limit reached. Generation is paused.</p>}
        </div>
      </div>
      <p>Editors can preview the masked text before sending it to OpenAI. Remove any remaining secrets or personal data.
        Only the submitted requirement is sent. Failed attempts also count toward the limit.</p>
      <p>OpenAI may retain request data for abuse monitoring. <a href="https://developers.openai.com/api/docs/guides/your-data" target="_blank" rel="noreferrer">Read the data policy</a></p>
      {!owner ? <p>Only the workspace owner can change this setting.</p> : (data.available || data.optedIn) && (
        <button type="button" className="hosted-primary" disabled={action.isPending} onClick={() =>
          action.mutate({ path: "pilot", body: { workspaceId, enabled: !data.optedIn } })}>
          {data.optedIn ? "Disable AI test drafts" : "Allow sending requirements to OpenAI"}
        </button>
      )}
      {action.error && <p role="alert">{action.error.message}</p>}
    </section>
  );
}

export function BetaAdministration({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const [page, setPage] = useState(0);
  const action = usePilotAction(workspaceId);
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ["hosted-admin", userId, workspaceId, page], retry: false, gcTime: 0,
    queryFn: () => fetchJson<Administration>("/api/hosted/administration?page=" + page,
      { cache: "no-store", headers: { "X-Workspace": workspaceId } }),
  });
  if (error) return <p role="alert">{error.message}</p>;
  if (!data) return <p role="status">Loading beta administration…</p>;
  const busy = action.isPending || isFetching;
  const { ai } = data;
  const change = (enabled: boolean, id?: string) =>
    action.mutate({ path: "administration/ai", body: { workspaceId: id, enabled } });
  function requestButton(email: string, verb: string, label: string) {
    return <button type="button" className={verb === "approve" ? "hosted-primary" : ""} disabled={busy}
      onClick={() => {
        if ((verb === "approve" || verb === "retry") && !window.confirm("Send the beta signup link to " + email + "?")) return;
        action.mutate({ path: "administration/requests", body: { email, action: verb } });
      }}>{label}</button>;
  }
  return (
    <div className="grid gap-5">
      {action.error && <p role="alert">{action.error.message}</p>}
      <section className="hosted-panel">
        <div className="hosted-line">
          <h2>Beta requests</h2>
          <button type="button" disabled={busy} onClick={() => void refetch()}>Refresh</button>
        </div>
        <p>Approval lets an applicant create their own workspace. Declining sends no email.</p>
        {!data.queueConnected && <p role="alert">The website request list is unavailable.</p>}
        {data.queueConnected && !data.requests.length && <p>No requests yet.</p>}
        {data.requests.map(({ email, createdAt, status, notified }) => (
          <div key={email} className="hosted-row">
            <div>
              <h3>{email}</h3>
              <p>{createdAt.slice(0, 10)} · <span className="capitalize">{status}</span>
                {status === "approved" && (notified ? " · Email sent" : " · Email unconfirmed")}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {status === "pending" && <>{requestButton(email, "decline", "Decline")}{requestButton(email, "approve", "Approve and email")}</>}
              {status === "declined" && requestButton(email, "reopen", "Reopen")}
              {status === "approved" && <>{requestButton(email, "revoke", "Revoke approval")}{!notified && requestButton(email, "retry", "Retry email")}</>}
            </div>
          </div>
        ))}
        {(page > 0 || data.hasMore) && <div className="hosted-line">
          <button type="button" disabled={busy || !page} onClick={() => setPage(page - 1)}>Previous</button>
          <button type="button" disabled={busy || !data.hasMore} onClick={() => setPage(page + 1)}>Next</button>
        </div>}
      </section>
      <section className="hosted-panel">
        <div className="hosted-line">
          <h2>AI pilot</h2>
          <button type="button" disabled={busy || (!ai.configured && !ai.enabled)} onClick={() => change(!ai.enabled)}>
            {ai.enabled ? "Pause all workspaces" : "Enable pilot"}
          </button>
        </div>
        <p>{ai.enabled ? "Enabled" : "Paused"} · ${ai.reserved.toFixed(2)} of ${ai.budget} reserved this month (UTC).
          Each attempt reserves $0.05, including failed attempts. This is a spending limit estimate.</p>
        <p>Allow individual workspaces below. The owner must also opt in under AI test drafts.</p>
        {ai.workspaces.map(ws => (
          <div className="hosted-row" key={ws.id}>
            <div>
              <h3>{ws.name}</h3>
              <p>{ws.enabled ? "Allowed" : "Blocked"} · {ws.optedIn ? "Owner opted in" : "Awaiting consent"} · {ws.used} of {ai.limit} attempts</p>
            </div>
            <button type="button" disabled={busy} onClick={() => change(!ws.enabled, ws.id)}>
              {ws.enabled ? "Block workspace" : "Allow workspace"}
            </button>
          </div>
        ))}
      </section>
      <section className="hosted-panel">
        <h2>Provider configuration</h2>
        <p>Google sign-in · {data.google ? "Configured" : "OAuth client required"}</p>
        <p>OpenAI · {ai.configured ? "Configured" : "Project API key required"}</p>
      </section>
    </div>
  );
}
