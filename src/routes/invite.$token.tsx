import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import InvitationPanel from "@/components/InvitationPanel";
import { authQueryOptions } from "@/lib/auth";
import { redirectToRequiredSso, type InvitedAccount } from "@/lib/invitation-auth";

export const Route = createFileRoute("/invite/$token")({
  component: InvitePage,
});

function InvitePage() {
  const { token } = Route.useParams();
  return (
    <InvitationPanel token={token} title="Workspace invitation">
      {(invitation) => <InviteActions key={token} invitation={invitation} />}
    </InvitationPanel>
  );
}

function InviteActions({ invitation: { email, token, workspace } }: { invitation: InvitedAccount }) {
  const { data: user, isPending, error } = useQuery(authQueryOptions);
  const wrongAccount = user && user.email.toLowerCase() !== email.toLowerCase();
  const action = useMutation({
    mutationFn: async () => {
      const endpoint = wrongAccount ? "/api/auth/signout" : `/api/workspaces/invitations/${encodeURIComponent(token)}/accept`;
      const res = await fetch(endpoint, { method: "POST" });
      if (!res.ok) {
        const data = await res.json();
        if (redirectToRequiredSso(data, token)) return;
        throw new Error(data.error ?? "Unable to continue. Please try again.");
      }
      // Reload to drop cached data from the previous account or active workspace.
      window.location.replace(wrongAccount ? "/signin?invite=" + encodeURIComponent(token) : "/dashboard");
    },
  });

  if (isPending) return <p role="status" className="mt-4 text-center text-sm">Checking your account…</p>;
  if (error) return <p role="alert" className="mt-4">{error.message}</p>;

  return (
    <div className="mt-5 grid gap-3 text-center">
      <p>For <strong>{email}</strong></p>
      {!user ? (
        <>
          <Link to="/signup" search={{ invite: token }} reloadDocument className="auth-primary">Create account</Link>
          <Link to="/signin" search={{ invite: token }} className="auth-secondary">Sign in</Link>
        </>
      ) : (
        <>
          {wrongAccount && (
            <p>You're signed in as {user.email}. Switch to the invited account to join.</p>
          )}
          <button type="button" className="auth-primary" disabled={action.isPending} onClick={() => action.mutate()}>
            {action.isPending ? "Please wait…" : wrongAccount ? "Sign out and switch accounts" : `Join ${workspace.name}`}
          </button>
          {action.error && <p role="alert">{action.error.message}</p>}
        </>
      )}
    </div>
  );
}
