import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { fetchJson } from "@/lib/fetch-json";
import { useSignupPolicy } from "@/lib/signup-policy";

function GoogleMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.57c2.09-1.92 3.27-4.75 3.27-8.09Z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.76c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z" />
      <path fill="#FBBC05" d="M5.84 14.11A6.6 6.6 0 0 1 5.49 12c0-.73.13-1.44.35-2.11V7.05H2.18A11 11 0 0 0 1 12c0 1.78.43 3.45 1.18 4.95l3.66-2.84Z" />
      <path fill="#EA4335" d="M12 5.36c1.62 0 3.06.56 4.2 1.64l3.15-3.15A10.55 10.55 0 0 0 12 1a11 11 0 0 0-9.82 6.05l3.66 2.84C6.71 7.29 9.14 5.36 12 5.36Z" />
    </svg>
  );
}

export function GoogleSignIn({ signup = false, invite }: { signup?: boolean; invite?: string }) {
  const hash = useLocation({ select: location => location.hash });
  const params = new URLSearchParams();
  if (signup) params.set("signup", "1");
  if (invite) params.set("invite", invite);
  const href = "/api/auth/google/start" + (params.size ? "?" + params : "");

  return (
    <div className="grid gap-3">
      {hash === "google-link" && (
        <p role="status" className="text-sm text-cyan-100">
          Sign in with your TestImprint password first. Then link Google in Settings under Profile.
        </p>
      )}
      {hash === "google-error" && (
        <p role="alert" className="text-sm text-rose-300">
          Google sign-in didn’t finish. {signup
            ? "Use the Gmail or Google Workspace address approved for this beta or invitation."
            : "Use your linked Google account. New to the beta? Sign up with your approved email."}
        </p>
      )}
      <a href={href} referrerPolicy="no-referrer"
        className="inline-flex min-h-11 items-center justify-center gap-3 rounded-full border border-[#747775] bg-white px-4 py-2.5 text-sm font-medium text-[#1f1f1f] transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300">
        <GoogleMark />
        {signup ? "Sign up with Google" : "Sign in with Google"}
      </a>
      <div className="flex items-center gap-3 text-xs text-slate-400" aria-hidden="true">
        <span className="h-px flex-1 bg-white/10" />or use email<span className="h-px flex-1 bg-white/10" />
      </div>
    </div>
  );
}

export function GoogleAccount() {
  const { data: policy } = useSignupPolicy();
  const hash = useLocation({ select: location => location.hash });
  const { data } = useQuery({
    queryKey: ["auth", "google-status"],
    enabled: !!policy?.google,
    queryFn: () => fetchJson<{ linked: boolean; canLink: boolean }>("/api/auth/google/status", { cache: "no-store" }),
    retry: false,
    gcTime: 0,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(hash === "google-error" ? "Google couldn’t be linked. Check your email address and try again." : "");

  async function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    event.currentTarget.reset();
    setError("");
    setPending(true);
    try {
      const { url } = await fetchJson<{ url: string }>("/api/auth/google/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: form.get("password") }),
      });
      window.location.assign(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t start Google sign-in.");
      setPending(false);
    }
  }

  if (!policy?.google || (!data?.linked && !data?.canLink)) return null;
  return (
    <article id="google-account" className="rounded-xl border border-white/10 bg-white/[0.03] p-6">
      <h2 className="font-display text-base font-bold text-white">Google sign-in</h2>
      {data.linked ? (
        <p role="status" className="mt-1 text-sm text-slate-400">Google is linked. You can sign in with this Google account.</p>
      ) : (
        <form onSubmit={link} className="mt-2 grid gap-3 text-sm">
          <p className="text-slate-400">Use a Gmail or Google Workspace account with the same email as your TestImprint profile.</p>
          <label className="grid gap-1 text-slate-300">Current TestImprint password
            <input type="password" name="password" autoComplete="current-password" required disabled={pending}
              className="min-w-0 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-white focus:border-cyan-400" />
          </label>
          {error && <p role="alert" className="text-rose-400">{error}</p>}
          <button type="submit" disabled={pending}
            className="inline-flex items-center justify-center gap-3 justify-self-start rounded-full border border-[#747775] bg-white px-4 py-2.5 font-medium text-[#1f1f1f] hover:bg-slate-100 disabled:opacity-60">
            <GoogleMark />{pending ? "Connecting…" : "Link Google account"}
          </button>
        </form>
      )}
    </article>
  );
}
