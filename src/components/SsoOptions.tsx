import { useEffect, useState } from "react";
import { ssoUrl } from "@/lib/invitation-auth";

const storageKey = "testimprint.sso.connection";

function HostedSso() {
  const [link, setLink] = useState(() => {
    try { return localStorage.getItem(storageKey) ?? ""; } catch { return ""; }
  });
  const [remember, setRemember] = useState(!!link);
  const [invalid, setInvalid] = useState(false);
  function signIn() {
    const value = link.trim();
    const prefix = window.location.origin + "/api/auth/sso/";
    const id = value.startsWith(prefix) ? value.slice(prefix.length).match(/^([\w-]+)\/start$/)?.[1] : value;
    if (!id || !/^[\w-]{1,128}$/.test(id)) {
      setInvalid(true);
      return;
    }
    const url = prefix + id + "/start";
    try {
      if (remember) localStorage.setItem(storageKey, url);
      else localStorage.removeItem(storageKey);
    } catch { /* Sign-in works with browser storage disabled. */ }
    window.location.assign(url);
  }
  return (
    <details className="rounded-xl border border-white/15 text-sm text-slate-300">
      <summary className="cursor-pointer px-4 py-3 text-center font-semibold text-white">Sign in with SSO</summary>
      <div className="grid gap-3 border-t border-white/10 p-4">
        <label className="grid gap-2">Workspace sign-in link
          <input className="min-w-0 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-white"
            type="text" autoComplete="off" spellCheck={false} value={link}
            placeholder="Paste your SSO link" aria-invalid={invalid}
            onChange={event => { setLink(event.target.value); setInvalid(false); }}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); signIn(); } }} />
        </label>
        {invalid && <p role="alert" className="text-rose-300">Enter a valid TestImprint SSO link.</p>}
        <p className="text-xs leading-relaxed text-slate-400">First time? Sign in normally, then connect your work account in Settings → Single sign-on to get your link.</p>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />
          Remember this link on this device
        </label>
        <button type="button" className="rounded-lg bg-cyan-400/10 px-4 py-2.5 font-semibold text-cyan-200 hover:bg-cyan-400/20"
          onClick={signIn}>Continue with SSO</button>
      </div>
    </details>
  );
}

export default function SsoOptions({ email, token, hosted = false }: { email: string; token?: string; hosted?: boolean }) {
  if (hosted) return token ? null : <HostedSso />;
  return <DiscoverProviders email={email} token={token} />;
}

function DiscoverProviders({ email, token }: { email: string; token?: string }) {
  const [ssoConnections, setSsoConnections] = useState<Array<{ id: string; name: string; kind: string }>>([]);

  useEffect(() => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return;
    }
    const controller = new AbortController();
    const params = new URLSearchParams({ email });
    if (token) params.set("inviteToken", token);
    const timer = window.setTimeout(() => {
      void fetch(`/api/auth/sso?${params}`, { signal: controller.signal, cache: "no-store" })
        .then((response) => (response.ok ? response.json() : []))
        .then((items) => setSsoConnections(Array.isArray(items) ? items : []))
        .catch(() => undefined);
    }, token ? 0 : 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [email, token]);

  if (!ssoConnections.length) return null;
  return (
    <div className="grid gap-2" aria-label="Single sign-on" role="group">
      {ssoConnections.map((connection) => (
        <a
          key={connection.id}
          href={ssoUrl(`/api/auth/sso/${encodeURIComponent(connection.id)}/start`, token)}
          className="inline-flex items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-400/10 px-4 py-3 text-sm font-semibold text-cyan-200 transition hover:bg-cyan-400/20"
        >
          Continue with {connection.name}
        </a>
      ))}
      <p className="text-center text-xs text-slate-400">or use your password</p>
    </div>
  );
}
