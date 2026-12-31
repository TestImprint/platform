import { createFileRoute } from "@tanstack/react-router";
import AuthPanel from "@/components/AuthPanel";
import InvitationPanel from "@/components/InvitationPanel";
import { redirectSignedIn, validateInvitationSearch } from "@/lib/invitation-auth";
import SignUpForm from "@/components/SignUpForm";
import HostedAccountForm, { useSignupPolicy } from "@/components/HostedAccountForm";

export const Route = createFileRoute("/signup")({
  validateSearch: validateInvitationSearch,
  beforeLoad: redirectSignedIn,
  component: SignUpPage,
});

function SignUpPage() {
  const { invite } = Route.useSearch();
  const policy = useSignupPolicy();
  if (!policy.data) {
    return <AuthPanel title="Create your account" subtitle={policy.isError ? "Unable to check registration settings." : "Checking registration…"}>
      {policy.isError && <button className="auth-primary mt-4" onClick={() => void policy.refetch()}>Try again</button>}
    </AuthPanel>;
  }
  const Form = policy.data.hosted ? HostedAccountForm : SignUpForm;
  if (invite) {
    return (
      <InvitationPanel token={invite} title="Create your account">
        {(invitation) => <Form key={invite} invitation={invitation} />}
      </InvitationPanel>
    );
  }
  const subtitle = policy.data.hosted
    ? "TestImprint Cloud is in private beta. Use your approved email or open your team’s invitation link."
    : "We’ll set up your personal workspace.";
  return (
    <AuthPanel title="Create your account" subtitle={subtitle}>
      <Form />
    </AuthPanel>
  );
}
