import { useState } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { AuthField, AuthSubmit } from "./AuthControls";
import { redirectToRequiredSso, type InvitedAccount } from "@/lib/invitation-auth";
import SsoOptions from "./SsoOptions";
import { useSignupPolicy } from "@/lib/signup-policy";
import { GoogleSignIn } from "./GoogleSignIn";

export default function SignInForm({ invitation, initialEmail, changed, onReset }: {
  invitation?: InvitedAccount;
  initialEmail?: string;
  changed?: boolean;
  onReset?: (email: string) => void;
}) {
  const { data: policy } = useSignupPolicy();
  const hash = useLocation({ select: location => location.hash });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [email, setEmail] = useState(invitation?.email ?? initialEmail ?? "");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setPending(true);
    const fd = new FormData(e.currentTarget);
    try {
      const res = await fetch("/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: fd.get("email"), password: fd.get("password"), inviteToken: invitation?.token }),
      });
      if (!res.ok) {
        const data = await res.json();
        if (redirectToRequiredSso(data, invitation?.token)) return;
        setError(data.error || "Sign in failed");
        setPending(false);
        return;
      }
      window.location.replace("/dashboard");
    } catch {
      setError("Network error");
      setPending(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={handleSubmit}>
      {changed && <p role="status">Password updated. Sign in with your new password.</p>}
      {policy?.hosted && hash === "sso-error" && (
        <p role="alert">Single sign-on failed. Check your workspace link or sign in with your password.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {policy?.google && <GoogleSignIn invite={invitation?.token} />}
      <AuthField label="Work email" icon="email" type="email" name="email" autoComplete="username"
        placeholder="you@company.com" required value={email} readOnly={!!invitation}
        onChange={event => setEmail(event.target.value)} />
      {policy && !policy.hosted && <SsoOptions key={email} email={email} token={invitation?.token} />}
      <AuthField label="Password" icon="lock" type="password" name="password" autoComplete="current-password"
        placeholder="Enter your password" required
        action={policy?.hosted && onReset && (
          <button type="button" className="auth-link" disabled={pending} onClick={() => onReset(email)}>
            Forgot password?
          </button>
        )} />
      <AuthSubmit pending={pending}>
        {pending ? "Signing in…" : invitation ? "Sign in and join" : "Sign In"}
      </AuthSubmit>
      {policy?.hosted && !invitation && <SsoOptions hosted email={email} />}
      <p className="auth-switch">
        {policy?.hosted ? "Invited to the beta?" : "Don’t have an account?"}{" "}
        {/* The appliance gateway checks registration access on the document request. */}
        <Link to="/signup" search={invitation ? { invite: invitation.token } : {}} reloadDocument className="auth-link">
          Sign up
        </Link>
      </p>
    </form>
  );
}
