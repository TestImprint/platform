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

const primary = "block w-full rounded-full bg-cyan-400 px-4 py-3 text-center text-sm font-bold text-slate-900 hover:bg-cyan-300 disabled:opacity-50";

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
  if (error) return <p role="alert" className="mt-4 text-sm text-rose-300">{error.message}</p>;

  return (
    <div className="mt-5 grid gap-3 text-center text-sm text-slate-300">
      <p className="break-words">For <strong className="text-white">{email}</strong></p>
      {!user ? (
        <>
          <Link to="/signup" search={{ invite: token }} reloadDocument className={primary}>Create account</Link>
          <Link to="/signin" search={{ invite: token }} className="rounded-full border border-white/15 px-4 py-3 font-semibold hover:bg-white/5">Sign in</Link>
        </>
      ) : (
        <>
          {wrongAccount && (
            <p className="break-words text-amber-200">You're signed in as {user.email}. Switch to the invited account to join.</p>
          )}
          <button type="button" className={primary + " break-words"} disabled={action.isPending} onClick={() => action.mutate()}>
            {action.isPending ? "Please wait…" : wrongAccount ? "Sign out and switch accounts" : `Join ${workspace.name}`}
          </button>
          {action.error && <p role="alert" className="text-rose-300">{action.error.message}</p>}
        </>
      )}
    </div>
  );
}
