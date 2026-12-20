import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { workspaceMembersQueryOptions, workspacesQueryOptions, type WorkspaceMember } from "@/lib/api";
import { authQueryOptions, type ActiveWorkspace } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import OwnershipDialog, { type Reauthentication } from "./OwnershipDialog";

type Ownership = {
  auth: Reauthentication;
  pending: null | {
    id: string;
    ownerId: string;
    ownerEmail: string;
    recipientId: string;
    recipientEmail: string;
    expiresAt: string;
  };
  keyCount: number;
  ssoEnforced: boolean;
};

const button = "min-h-10 rounded-lg border border-white/15 px-3 py-2 text-sm! font-medium! hover:bg-white/5 disabled:opacity-50";

export default function WorkspaceOwnership({ workspace, userId, members }: {
  workspace: ActiveWorkspace;
  userId: string;
  members: WorkspaceMember[];
}) {
  const client = useQueryClient();
  const [review, setReview] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const isOwner = workspace.role === "owner";
  const owner = members.find(m => m.role === "owner");
  const admins = members.filter(m => m.role === "admin" && m.userId !== userId);
  const base = `/api/workspaces/${workspace.id}/ownership`;
  const { data, error, refetch } = useQuery({
    queryKey: ["workspaces", workspace.id, "ownership", userId, workspace.role],
    queryFn: ({ signal }) => fetchJson<Ownership>(base, { signal, cache: "no-store" }),
    staleTime: 0, gcTime: 0, retry: false,
    refetchInterval: 30_000,
  });
  const pending = data?.pending;
  const observedTransfer = useRef(false);

  useEffect(() => {
    // The recipient can accept in another browser while the requester is still here.
    if (observedTransfer.current && pending === null) {
      void client.invalidateQueries({ queryKey: authQueryOptions.queryKey });
      void client.invalidateQueries({ queryKey: workspacesQueryOptions().queryKey, exact: true });
      void client.invalidateQueries({ queryKey: workspaceMembersQueryOptions(workspace.id).queryKey });
    }
    observedTransfer.current = !!pending;
    if (!pending) return;
    const timer = window.setTimeout(() => { void refetch(); }, Math.max(1000, Date.parse(pending.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [pending, refetch, client, workspace.id]);

  const dismiss = useMutation({
    mutationFn: (id: string) => fetchJson(`${base}/${id}/${isOwner ? "cancel" : "decline"}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    }),
    onSuccess: () => setNotice(isOwner ? "Transfer canceled." : "Transfer declined."),
    onSettled: async () => { await refetch(); },
  });

  async function onClose(saved: boolean) {
    setReview(null);
    if (!saved) return;
    if (!isOwner) {
      // Start the new owner with a fresh session view and no cached role data.
      window.location.reload();
      return;
    }
    await refetch();
  }

  const recipient = pending?.recipientId === userId;
  const hasAccess = isOwner || recipient;
  const canRequest = isOwner && owner?.userId === userId && admins.length > 0;
  const action = !data ? null
    : review === "request" && canRequest && !pending ? { mode: "request" as const, auth: data.auth }
    : pending && recipient && review === pending.id ? {
        mode: "accept" as const, auth: data.auth, transferId: pending.id, recipientEmail: pending.recipientEmail,
      } : null;

  if (error) return <p role="alert" className="text-sm text-rose-300">{error.message}</p>;
  if (!data || !hasAccess) return notice ? <p role="status" className="text-sm text-slate-300">{notice}</p> : null;

  return (
    <section aria-labelledby="ownership-heading" className="rounded-xl border border-white/10 bg-white/[0.02] p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 basis-64">
          <h3 id="ownership-heading" className="text-sm font-semibold text-white">Workspace ownership</h3>
          {pending ? (
            <>
              <p className="mt-1 break-words text-sm text-slate-200">{isOwner
                ? `Waiting for ${pending.recipientEmail} to accept in Settings → Team.`
                : `${pending.ownerEmail} asked you to own ${workspace.name}.`}</p>
              <p className="mt-1 text-xs text-amber-200">Expires {new Date(pending.expiresAt).toLocaleString()}</p>
            </>
          ) : (
            <p className="mt-1 text-xs leading-5 text-slate-400">{canRequest
              ? "Choose an admin to become the next owner. You keep ownership until they accept."
              : "To transfer ownership, give another member the Admin role under Members first."}</p>
          )}
        </div>
        {pending ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button + " text-slate-200"} disabled={dismiss.isPending}
              onClick={() => dismiss.mutate(pending.id)}>{isOwner ? "Cancel transfer" : "Decline transfer"}</button>
            {recipient && <button type="button" className={button + " text-cyan-200"}
              disabled={dismiss.isPending} onClick={() => setReview(pending.id)}>Review transfer</button>}
          </div>
        ) : canRequest && (
          <button type="button" className={button + " text-cyan-200"}
            onClick={() => { setNotice(""); dismiss.reset(); setReview("request"); }}>Transfer ownership</button>
        )}
      </div>
      {notice && !pending && <p role="status" className="mt-2 text-xs text-emerald-300">{notice}</p>}
      {dismiss.error && <p role="alert" className="mt-2 text-sm text-rose-300">{dismiss.error.message}</p>}
      {action && owner && (
        <OwnershipDialog action={action} onClose={onClose} workspace={{
          ...workspace, ownerId: owner.userId, ownerEmail: pending?.ownerEmail ?? owner.email, admins,
          keyCount: data.keyCount, ssoEnforced: data.ssoEnforced,
        }} />
      )}
    </section>
  );
}
