import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { fetchJson } from "@/lib/fetch-json";
import type { InvitedAccount } from "@/lib/invitation-auth";
import { useSignupPolicy } from "@/lib/signup-policy";
import { GoogleSignIn } from "./GoogleSignIn";

export { useSignupPolicy };

const field = "min-w-0 w-full rounded-xl border border-white/15 bg-white/5 px-4 py-3 text-white outline-none focus:border-cyan-400 focus:ring-2 focus:ring-cyan-400/15 read-only:text-slate-300";
const link = "text-sm font-semibold text-cyan-300 hover:underline disabled:opacity-50";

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
    <form className="mt-6 grid gap-4 text-sm text-slate-300" onSubmit={submit}>
      {!reset && !requested && policy?.google && <GoogleSignIn signup invite={invitation?.token} />}
      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="beta-email">Work email</label>
          {requested && !invitation && (
            <button type="button" className={link} disabled={pending} onClick={() => {
              setRequested(false); setError(""); setMessage("");
            }}>Change email</button>
          )}
        </div>
        <input id="beta-email" name="email" className={field} type="email" autoComplete="username"
          value={email} readOnly={!!invitation || requested || pending} required maxLength={254}
          placeholder="team@company.com" onChange={event => setEmail(event.target.value)} />
      </div>
      {message && <p role="status" className="leading-5 text-cyan-100">{message}</p>}
      {requested && (
        <>
          <label className="grid gap-2">
            {reset ? "Reset code" : "Verification code"}
            <input className={field + " font-mono text-lg tracking-[0.24em]"} name="code" type="text"
              inputMode="numeric" pattern="[0-9]{8}" autoComplete="one-time-code" required maxLength={8}
              aria-describedby="code-help" placeholder="00000000" />
          </label>
          <p className="-mt-2 text-xs text-slate-400" id="code-help">The 8-digit code expires in 10 minutes.</p>
          <label className="grid gap-2">
            {reset ? "New password" : "Password"}
            <input name="password" className={field} type="password" minLength={12} maxLength={72}
              required autoComplete="new-password" placeholder="At least 12 characters" />
          </label>
          {!invitation && !reset && (
            <label className="grid gap-2">Workspace name (optional)
              <input name="workspace" className={field} maxLength={120} placeholder="Acme QA" />
            </label>
          )}
        </>
      )}
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      <button type="submit" disabled={pending}
        className="mt-1 rounded-full bg-cyan-400 px-5 py-3.5 font-bold text-slate-950 hover:bg-cyan-300 disabled:opacity-60">
        {pending ? "Please wait…" : !requested ? reset ? "Send reset code" : "Send verification code"
          : reset ? "Reset password" : invitation ? "Verify and join workspace" : "Verify and create account"}
      </button>
      <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
        {requested && <button type="submit" value="resend" formNoValidate disabled={pending} className={link}>Resend code</button>}
        {reset ? (
          <button type="button" disabled={pending} className={link} onClick={() => onBack?.(email, false)}>Back to sign in</button>
        ) : (
          <Link to="/signin" search={invitation ? { invite: invitation.token } : {}} className={link}>Sign in</Link>
        )}
      </div>
    </form>
  );
}
