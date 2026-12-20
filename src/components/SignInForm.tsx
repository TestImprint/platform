import { useState } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { motion } from "framer-motion";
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
    <motion.form
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.1 }}
      className="mt-6 grid gap-5"
      onSubmit={handleSubmit}
    >
      {changed && <p role="status" className="text-sm text-cyan-200">Password updated. Sign in with your new password.</p>}
      {policy?.hosted && hash === "sso-error" && (
        <p role="alert" className="text-sm text-rose-300">
          Single sign-on failed. Check your workspace link or sign in with your password.
        </p>
      )}
      {error && (
        <motion.p
          role="alert"
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-400"
        >
          {error}
        </motion.p>
      )}
      {policy?.google && <GoogleSignIn invite={invitation?.token} />}
      <label className="grid gap-2 text-sm text-slate-300">
        Work email
        <input
          className="min-w-0 rounded-xl border border-white/10 bg-white/5 px-4 py-3.5 text-white outline-none transition-all focus:border-cyan-500 focus:bg-white/10 placeholder:text-slate-600"
          type="email"
          autoComplete="username"
          name="email"
          placeholder="team@company.com"
          required
          value={email}
          readOnly={!!invitation}
          onChange={(event) => setEmail(event.target.value)}
        />
      </label>
      {policy && !policy.hosted && <SsoOptions key={email} email={email} token={invitation?.token} />}
      <label className="grid gap-2 text-sm text-slate-300">
        Password
        <input
          className="min-w-0 rounded-xl border border-white/10 bg-white/5 px-4 py-3.5 text-white outline-none transition-all focus:border-cyan-500 focus:bg-white/10 placeholder:text-slate-600"
          type="password"
          autoComplete="current-password"
          name="password"
          placeholder="Enter your password"
          required
        />
      </label>
      {policy?.hosted && onReset && (
        <button type="button" disabled={pending} onClick={() => onReset(email)}
          className="-mt-2 justify-self-end text-sm font-semibold text-cyan-300 hover:underline">Forgot password?</button>
      )}
      <button
        className="mt-1 inline-flex items-center justify-center rounded-full bg-cyan-500 px-5 py-3.5 font-bold text-slate-900 shadow-[0_0_20px_rgba(6,182,212,0.3)] transition-all hover:bg-cyan-400 hover:scale-[1.02] disabled:opacity-60 disabled:hover:scale-100"
        type="submit"
        disabled={pending}
      >
        {pending ? "Signing in\u2026" : invitation ? "Sign in and join" : "Sign In"}
      </button>
      {policy?.hosted && !invitation && <SsoOptions hosted email={email} />}
      <p className="mt-2 text-center text-sm text-slate-400">
        {policy?.hosted ? "Invited to the beta?" : "Don’t have an account?"}{" "}
        {/* The appliance gateway checks registration access on the document request. */}
        <Link to="/signup" search={invitation ? { invite: invitation.token } : {}} reloadDocument className="font-semibold text-cyan-400 hover:text-cyan-300 transition-colors">
          Sign up
        </Link>
      </p>
    </motion.form>
  );
}
