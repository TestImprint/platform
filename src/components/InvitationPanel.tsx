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
        <p className="mt-4">Ask your workspace owner for a new link.</p>
        <Link to="/signin" className="auth-primary mt-5">Sign in</Link>
      </AuthPanel>
    );
  }
  return (
    <AuthPanel title={title} subtitle={`${data.invitedBy.name || data.invitedBy.email} invited you to join`}>
      <div className="auth-invitation">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg font-semibold uppercase" aria-hidden>
          {data.workspace.name.slice(0, 1)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs">Workspace</p>
          <strong>{data.workspace.name}</strong>
        </div>
        <span className="rounded-full px-2.5 py-1 text-xs font-medium capitalize">{data.role}</span>
      </div>
      {children({ ...data, token })}
    </AuthPanel>
  );
}
