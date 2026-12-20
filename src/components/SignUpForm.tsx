import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { motion } from "framer-motion";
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
    <motion.form
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.1 }}
      className="mt-6 grid gap-5"
      onSubmit={handleSubmit}
    >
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
      <label className="grid gap-2 text-sm text-slate-300">
        Work email
        <input
          className="min-w-0 rounded-xl border border-white/10 bg-white/5 px-4 py-3.5 text-white outline-none transition-all focus:border-cyan-500 focus:bg-white/10 placeholder:text-slate-600"
          defaultValue={invitation?.email}
          readOnly={!!invitation}
          type="email"
          autoComplete="username"
          name="email"
          placeholder="team@company.com"
          required
        />
      </label>
      {invitation && <SsoOptions email={invitation.email} token={invitation.token} />}
      <label className="grid gap-2 text-sm text-slate-300">
        Password
        <input
          className="min-w-0 rounded-xl border border-white/10 bg-white/5 px-4 py-3.5 text-white outline-none transition-all focus:border-cyan-500 focus:bg-white/10 placeholder:text-slate-600"
          type="password"
          autoComplete="new-password"
          name="password"
          placeholder="At least 6 characters"
          minLength={6}
          required
        />
      </label>
      {!invitation && (
        <details className="text-sm text-slate-300">
          <summary className="cursor-pointer hover:text-cyan-300">Customize workspace name (optional)</summary>
          <label className="mt-3 grid gap-2">
            Workspace name
            <input
              className="min-w-0 rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-white outline-none focus:border-cyan-500"
              type="text"
              name="workspace"
              placeholder="Acme QA Team"
            />
          </label>
        </details>
      )}
      <button
        className="mt-1 inline-flex items-center justify-center rounded-full bg-cyan-500 px-5 py-3.5 font-bold text-slate-900 shadow-[0_0_20px_rgba(6,182,212,0.3)] transition-all hover:bg-cyan-400 hover:scale-[1.02] disabled:opacity-60 disabled:hover:scale-100"
        type="submit"
        disabled={pending}
      >
        {pending ? "Creating account\u2026" : invitation ? "Create account and join" : "Create Account"}
      </button>
      <p className="mt-2 text-center text-sm text-slate-400">
        Already have an account?{" "}
        <Link to="/signin" search={invitation ? { invite: invitation.token } : {}} className="font-semibold text-cyan-400 hover:text-cyan-300 transition-colors">
          Sign in
        </Link>
      </p>
    </motion.form>
  );
}
