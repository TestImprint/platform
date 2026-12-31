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
    <details className="auth-sso">
      <summary className="auth-secondary">Sign in with SSO</summary>
      <div className="grid min-w-0 gap-3 pt-4">
        <label className="auth-field">Workspace sign-in link
          <input className="auth-sso-link" type="text" autoComplete="off" spellCheck={false} value={link}
            placeholder="Paste your SSO link" aria-invalid={invalid}
            onChange={event => { setLink(event.target.value); setInvalid(false); }}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); signIn(); } }} />
        </label>
        {invalid && <p role="alert">Enter a valid TestImprint SSO link.</p>}
        <p className="text-xs leading-relaxed">First time? Sign in normally, then connect your work account in Settings → Single sign-on to get your link.</p>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />
          Remember this link on this device
        </label>
        <button type="button" className="auth-secondary" onClick={signIn}>Continue with SSO</button>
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
          className="auth-secondary"
        >
          Continue with {connection.name}
        </a>
      ))}
      <p className="auth-divider">or use your password</p>
    </div>
  );
}
