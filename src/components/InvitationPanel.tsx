import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { invitationPreviewQueryOptions } from "@/lib/api";
import type { InvitedAccount } from "@/lib/invitation-auth";
import AuthPanel from "./AuthPanel";

export default function InvitationPanel({ token, title, children }: {
  token: string;
  title: string;
  children: (invitation: InvitedAccount) => React.ReactNode;
}) {
  const { data, isPending, error } = useQuery(invitationPreviewQueryOptions(token));
  if (isPending) {
    return <AuthPanel title="Checking invitation…" subtitle="Looking up your workspace.">{null}</AuthPanel>;
  }
  if (error || !data) {
    return (
      <AuthPanel title="Invitation unavailable" subtitle={error?.message ?? "This invitation is invalid or expired."}>
        <p className="mt-4 text-center text-sm text-slate-300">Ask your workspace owner for a new link.</p>
        <Link to="/signin" className="mt-5 block text-center text-sm font-semibold text-cyan-300 hover:underline">Sign in</Link>
      </AuthPanel>
    );
  }
  return (
    <AuthPanel title={title} subtitle={`${data.invitedBy.name || data.invitedBy.email} invited you to join`}>
      <div className="mt-5 flex items-center gap-3 rounded-xl border border-cyan-400/20 bg-cyan-400/[0.06] px-4 py-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-cyan-400/15 font-semibold uppercase text-cyan-200" aria-hidden>
          {data.workspace.name.slice(0, 1)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-slate-400">Workspace</p>
          <p className="break-words font-semibold text-white">{data.workspace.name}</p>
        </div>
        <span className="rounded-full bg-cyan-400/10 px-2.5 py-1 text-xs font-medium text-cyan-200 capitalize">{data.role}</span>
      </div>
      {children({ ...data, token })}
    </AuthPanel>
  );
}
