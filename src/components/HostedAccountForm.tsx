import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { fetchJson } from "@/lib/fetch-json";
import type { InvitedAccount } from "@/lib/invitation-auth";
import { useSignupPolicy } from "@/lib/signup-policy";
import { AuthField, AuthSubmit } from "./AuthControls";
import { GoogleSignIn } from "./GoogleSignIn";

export { useSignupPolicy };

export default function HostedAccountForm({ invitation, reset, initialEmail, onBack }: {
  invitation?: InvitedAccount;
  reset?: boolean;
  initialEmail?: string;
  onBack?: (email: string, changed: boolean) => void;
}) {
  const { data: policy } = useSignupPolicy();
  const [email, setEmail] = useState(invitation?.email ?? initialEmail ?? "");
  const [requested, setRequested] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const send = !requested || (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "resend";
    setPending(true);
    setError("");
    setMessage("");
    try {
      const path = send
        ? reset ? "forgot-password" : "signup-code"
        : reset ? "reset-password" : "signup";
      await fetchJson("/api/auth/" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          inviteToken: !reset ? invitation?.token : undefined,
          ...(!send && { code: form.get("code"), password: form.get("password"), workspace: form.get("workspace") }),
        }),
      });
      if (send) {
        setRequested(true);
        setMessage(requested ? "If eligible, you’ll receive a new code. Use the latest one." :
          reset ? "If this email has a password account, we’ll send a reset code." :
          "If this address is approved for the beta, we’ll send a verification code.");
      } else if (reset) {
        onBack?.(email, true);
      } else {
        window.location.replace("/dashboard");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Try again in a moment.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      {!reset && !requested && policy?.google && <GoogleSignIn signup invite={invitation?.token} />}
      <AuthField label="Work email" icon="email" name="email" type="email" autoComplete="username"
        value={email} readOnly={!!invitation || requested || pending} required maxLength={254}
        placeholder="you@company.com" onChange={event => setEmail(event.target.value)}
        action={requested && !invitation && (
          <button type="button" className="auth-link" disabled={pending} onClick={() => {
            setRequested(false); setError(""); setMessage("");
          }}>Change email</button>
        )} />
      {message && <p role="status">{message}</p>}
      {requested && (
        <>
          <AuthField label={reset ? "Reset code" : "Verification code"} icon="code" name="code"
            inputMode="numeric" pattern="[0-9]{8}" autoComplete="one-time-code" required maxLength={8}
            aria-describedby="code-help" placeholder="00000000" />
          <p className="-mt-3 text-xs" id="code-help">The 8-digit code expires in 10 minutes.</p>
          <AuthField label={reset ? "New password" : "Password"} icon="lock" name="password"
            type="password" minLength={12} maxLength={72} required autoComplete="new-password"
            placeholder="At least 12 characters" />
          {!invitation && !reset && (
            <AuthField label={<>Workspace name <span>(optional)</span></>} icon="workspace"
              name="workspace" maxLength={120} placeholder="Acme QA Team" />
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <AuthSubmit pending={pending}>
        {pending ? "Please wait…" : !requested ? reset ? "Send reset code" : "Send verification code"
          : reset ? "Reset password" : invitation ? "Verify and join workspace" : "Verify and create account"}
      </AuthSubmit>
      <div className="auth-switch flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
        {requested && <button type="submit" value="resend" formNoValidate disabled={pending} className="auth-link">Resend code</button>}
        {reset ? (
          <button type="button" disabled={pending} className="auth-link" onClick={() => onBack?.(email, false)}>Back to sign in</button>
        ) : (
          <p>Already have an account?{" "}
            <Link to="/signin" search={invitation ? { invite: invitation.token } : {}} className="auth-link">Sign in</Link>
          </p>
        )}
      </div>
    </form>
  );
}
