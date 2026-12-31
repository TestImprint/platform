import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { AuthField, AuthSubmit } from "./AuthControls";
import { redirectToRequiredSso, type InvitedAccount } from "@/lib/invitation-auth";
import SsoOptions from "./SsoOptions";

export default function SignUpForm({ invitation }: { invitation?: InvitedAccount }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setPending(true);
    const fd = new FormData(e.currentTarget);
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: fd.get("email"),
          password: fd.get("password"),
          ...(invitation ? { inviteToken: invitation.token } : { workspace: fd.get("workspace") }),
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        if (redirectToRequiredSso(data, invitation?.token)) return;
        setError(data.error || "Registration failed");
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
      {error && <p role="alert">{error}</p>}
      <AuthField label="Work email" icon="email" type="email" name="email" autoComplete="username"
        placeholder="you@company.com" defaultValue={invitation?.email} readOnly={!!invitation} required />
      {invitation && <SsoOptions email={invitation.email} token={invitation.token} />}
      <AuthField label="Password" icon="lock" type="password" name="password" autoComplete="new-password"
        placeholder="At least 6 characters" minLength={6} required />
      {!invitation && (
        <AuthField label={<>Workspace name <span>(optional)</span></>} icon="workspace"
          name="workspace" placeholder="Acme QA Team" />
      )}
      <AuthSubmit pending={pending}>
        {pending ? "Creating account…" : invitation ? "Create account and join" : "Create Account"}
      </AuthSubmit>
      <p className="auth-switch">
        Already have an account?{" "}
        <Link to="/signin" search={invitation ? { invite: invitation.token } : {}} className="auth-link">
          Sign in
        </Link>
      </p>
    </form>
  );
}
