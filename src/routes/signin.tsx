import { createFileRoute } from "@tanstack/react-router";
import AuthPanel from "@/components/AuthPanel";
import InvitationPanel from "@/components/InvitationPanel";
import { redirectSignedIn, validateInvitationSearch } from "@/lib/invitation-auth";
import SignInForm from "@/components/SignInForm";
import { useState } from "react";
import HostedAccountForm from "@/components/HostedAccountForm";

export const Route = createFileRoute("/signin")({
  validateSearch: validateInvitationSearch,
  beforeLoad: redirectSignedIn,
  component: SignInPage,
});

function SignInPage() {
  const { invite } = Route.useSearch();
  const [state, setState] = useState({ reset: false, email: "", changed: false });
  const formProps = {
    initialEmail: state.email, changed: state.changed,
    onReset: (email: string) => setState({ email, reset: true, changed: false }),
  };
  if (state.reset) {
    return (
      <AuthPanel title="Reset your password" subtitle="Use a one-time email code to set a new password.">
        <HostedAccountForm reset initialEmail={state.email}
          onBack={(email, changed) => setState({ email, changed, reset: false })} />
      </AuthPanel>
    );
  }
  if (invite) {
    return (
      <InvitationPanel token={invite} title="Welcome back">
        {(invitation) => <SignInForm key={invite} invitation={invitation} {...formProps} />}
      </InvitationPanel>
    );
  }
  return (
    <AuthPanel title="Welcome back" subtitle="Sign in to your TestImprint workspace.">
      <SignInForm {...formProps} />
    </AuthPanel>
  );
}
