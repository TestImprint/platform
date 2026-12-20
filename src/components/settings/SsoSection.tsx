import { useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { fetchJson } from "@/lib/fetch-json";
import type { ActiveWorkspace } from "@/lib/auth";
import SsoForm, { adminApi, primary, providerLabel, secondary, type Provider } from "./SsoForm";

type PersonalConnection = Pick<Provider, "id" | "name" | "kind"> & {
  linked: boolean; startUrl?: string; multipleWorkspaces?: boolean; primaryRequired?: boolean;
};
const card = "min-w-0 rounded-2xl border border-white/10 bg-white/[.025] p-4 sm:p-6";
const resultMessages = {
  success: "The connection test succeeded. You can now enable the provider and connect your account.",
  linked: "Your account is connected. Enter your work email on the sign-in page to use single sign-on.",
  failure: "We couldn’t verify this sign-in. Check the redirect URI, provider settings and the email on your work account, then try again.",
};

function CopyUrl({ label, url }: { label: string; url: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const id = useId();
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setMessage("Copied");
    } catch {
      ref.current?.focus();
      ref.current?.select();
      setMessage("Link selected. Use your device’s Copy command.");
    }
  }
  return (
    <div>
      <label htmlFor={id} className="text-xs font-medium text-slate-300">{label}</label>
      <div className="mt-1.5 flex min-w-0 gap-2">
        <input id={id} className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/20 px-3 font-mono text-xs text-slate-200" readOnly ref={ref} value={url}
          onFocus={event => event.currentTarget.select()} />
        <button type="button" className={secondary} aria-label={"Copy " + label} onClick={copy}>Copy</button>
      </div>
      {message && <p role="status" className="mt-1 text-xs text-cyan-200">{message}</p>}
    </div>
  );
}

function ProviderRow({ provider, hosted, onEdit, refresh }: {
  provider: Provider;
  hosted: boolean;
  onEdit: () => void;
  refresh: () => Promise<void>;
}) {
  const [removing, setRemoving] = useState(false);
  const change = useMutation({
    mutationFn: (action: "delete" | "toggle") => fetchJson(adminApi + "/" + provider.id,
      action === "delete" ? { method: "DELETE" } : {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(provider.enabled ? { enabled: false, enforce: false } : { enabled: true }),
      }),
    onSuccess: refresh,
  });
  const saml = provider.kind === "saml";
  return (
    <section className={card + " grid gap-4"}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="break-words font-display text-lg font-semibold text-white">{provider.name}</h3>
          <p className="mt-1 break-words text-sm text-slate-400">{providerLabel(provider, hosted)} · {provider.domains.join(", ") || "All domains"}</p>
        </div>
        <span className={"rounded-full px-3 py-1 text-xs font-semibold " + (provider.enabled ? "bg-emerald-400/10 text-emerald-300" : "bg-white/[.07] text-slate-300")}>
          {provider.enabled ? provider.enforce ? "Required" : "Enabled" : "Disabled"}
        </span>
      </div>
      <CopyUrl label={saml ? "Assertion Consumer Service URL" : "Web redirect URI"} url={provider.callbackUrl} />
      {saml && provider.spMetadataUrl && <CopyUrl label="Service provider entity ID" url={provider.spMetadataUrl} />}
      <p className="text-sm leading-relaxed text-slate-400">
        {provider.lastTestedAt
          ? "Last successful test on " + new Date(provider.lastTestedAt).toLocaleString()
          : "Register the " + (saml ? "URLs" : "redirect URI") + " above with your provider, then test with your own work account."}
      </p>
      {change.error && <p className="text-sm text-rose-300" role="alert">{change.error.message}</p>}
      {removing ? (
        <div className="space-y-3 rounded-xl border border-rose-400/25 bg-rose-400/5 p-4">
          <p className="text-sm text-rose-100">Remove this provider and its account links? People who only use this provider could lose access.{provider.scimEnabled && " SCIM provisioning will stop."}</p>
          <div className="flex gap-2">
            <button type="button" disabled={change.isPending} className={secondary + " text-rose-200"} onClick={() => change.mutate("delete")}>Confirm removal</button>
            <button type="button" disabled={change.isPending} className={secondary} onClick={() => setRemoving(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <a className={provider.lastTestedAt ? secondary : primary} href={"/api/auth/sso/" + provider.id + "/test"}>Test connection</a>
          <button type="button" className={provider.enabled ? secondary : primary} disabled={change.isPending || (!provider.enabled && !provider.lastTestedAt)}
            onClick={() => change.mutate("toggle")}>{provider.enabled ? "Disable" : "Enable"}</button>
          <button type="button" className={secondary} disabled={change.isPending} onClick={onEdit}>Edit</button>
          <button type="button" className="ml-auto px-2 py-2 text-sm text-rose-300 hover:underline" disabled={change.isPending} onClick={() => setRemoving(true)}>Remove</button>
        </div>
      )}
    </section>
  );
}

export default function SsoSection({ workspace, email, hosted = false }: {
  workspace: ActiveWorkspace; email: string; hosted?: boolean;
}) {
  const queryClient = useQueryClient();
  const { ssoResult } = useSearch({ from: "/dashboard/settings" });
  const owner = workspace.role === "owner";
  const [editing, setEditing] = useState<Provider | "new" | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const prefix = ["sso", workspace.id];
  const providers = useQuery({
    queryKey: [...prefix, "providers"], queryFn: () => fetchJson<Provider[]>(adminApi), enabled: owner, retry: false,
  });
  const mine = useQuery({
    queryKey: [...prefix, "mine", email], queryFn: () => fetchJson<PersonalConnection[]>("/api/auth/sso/mine"), retry: false,
  });
  const refresh = async () => {
    setDismissed(true);
    await queryClient.invalidateQueries({ queryKey: prefix });
  };
  const hasProviders = !!providers.data?.length;
  const hasMine = !!mine.data?.length;
  const multipleWorkspaces = mine.data?.some(item => item.multipleWorkspaces);
  const confirmed = ssoResult === "failure"
    || (ssoResult === "success" && providers.data?.some(item => item.lastTestedAt))
    || (ssoResult === "linked" && mine.data?.some(item => item.linked));

  return (
    <div className="grid min-w-0 gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-xl font-semibold text-white">Single sign-on</h2>
          <p className="mt-1 break-words text-sm text-slate-400">
            {owner ? "Manage sign-in providers for " : "Work account for "}<span className="text-slate-200">{workspace.name}</span>
          </p>
        </div>
        {owner && !editing && providers.isSuccess && (
          <button type="button" className={primary} onClick={() => setEditing("new")}>Add provider</button>
        )}
      </header>
      {!dismissed && confirmed && ssoResult && (
        <div role="status" className={"flex items-start gap-3 rounded-lg border p-3 text-sm " + (ssoResult === "failure" ? "border-amber-400/30 bg-amber-400/5 text-amber-200" : "border-emerald-400/30 bg-emerald-400/5 text-emerald-200")}>
          <span className="flex-1">{hosted && ssoResult === "linked"
            ? "Your work account is connected. Save the sign-in link below for next time."
            : resultMessages[ssoResult]}</span>
          <button type="button" className="underline" onClick={() => setDismissed(true)}>Dismiss</button>
        </div>
      )}
      {(mine.error || providers.error) && <p role="alert" className="text-sm text-rose-300">{(mine.error || providers.error)?.message}</p>}
      {(mine.isLoading || providers.isLoading) && <p role="status" className="text-sm text-slate-400">Loading sign-in options…</p>}
      {owner && editing && (
        <section className={card}>
          <SsoForm key={editing === "new" ? "new" : editing.id} existing={editing === "new" ? undefined : editing}
            hosted={hosted} email={email} onSave={async () => { await refresh(); setEditing(null); }} onCancel={() => setEditing(null)} />
        </section>
      )}
      {hasMine && !editing && (
        <section className={card}>
          <h3 className="font-display font-semibold text-white">Your work account</h3>
          <p className="mt-1 break-words text-sm text-slate-400">
            {hosted ? multipleWorkspaces
              ? "Workspace SSO is available to members of one workspace during the beta. Use your regular sign-in to access multiple workspaces."
              : `Connect the account for ${email} and bookmark its sign-in link. You can also paste the link on the sign-in page.`
              : `Use the account for ${email}. On your next sign-in, enter your email to see connected providers.`}
          </p>
          {hosted && !multipleWorkspaces && <p className="mt-2 text-xs text-slate-400">
            Use your regular sign-in to manage your profile, team, API keys and sign-in providers.
          </p>}
          {mine.data?.map(item => (
            <div key={item.id} className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
              <span className="break-words text-sm font-medium text-white">{item.name}</span>
              {item.multipleWorkspaces ? <span className="text-sm text-slate-400">Unavailable</span>
                : item.linked ? <span className="text-sm text-emerald-300">Connected</span>
                : item.primaryRequired ? <span className="text-sm text-slate-400">Sign in without SSO to connect</span>
                : <a className={primary} href={"/api/auth/sso/" + item.id + "/link"}>Connect account</a>}
              {hosted && item.linked && !item.multipleWorkspaces && item.startUrl && (
                <div className="w-full"><CopyUrl label="SSO sign-in link" url={item.startUrl} /></div>
              )}
            </div>
          ))}
        </section>
      )}
      {!owner && mine.isSuccess && !hasMine && (
        <p className={card + " text-sm text-slate-300"}>No sign-in providers are available for your email. Ask your workspace owner to set one up.</p>
      )}
      {owner && !editing && providers.isSuccess && !hasProviders && (
        <section className={card + " grid gap-4"}>
          <div>
            <h3 className="font-display text-lg font-semibold text-white">{hosted ? "Microsoft Entra ID or Google Workspace" : "Sign in with Microsoft Entra ID"}</h3>
            <p className="mt-2 max-w-prose text-sm leading-relaxed text-slate-400">{hosted
              ? "Register a web application with your identity provider. You’ll need its client ID, client secret and your team’s email domains."
              : "Connect your team’s Microsoft 365 accounts. You’ll need a single-tenant app registration, its client secret and the email domains your team uses."}</p>
          </div>
          <ol className="grid gap-3 border-y border-white/10 py-4 text-sm text-slate-300 sm:grid-cols-3">
            {["Save a connection", "Register the redirect URI", "Test and enable"].map((step, index) => (
              <li key={step} className="flex items-center gap-2"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-cyan-400/10 text-xs text-cyan-300">{index + 1}</span>{step}</li>
            ))}
          </ol>
          <p className="text-xs text-slate-400">{hosted
            ? "SSO is optional during the beta. Members must accept an invitation and link their accounts here. Only people in a single workspace can use workspace SSO."
            : "You can also add an OpenID Connect or SAML 2.0 provider. Password sign-in stays available."}</p>
        </section>
      )}
      {owner && !editing && providers.data?.map(provider => (
        <ProviderRow key={provider.id} hosted={hosted} provider={provider} onEdit={() => setEditing(provider)} refresh={refresh} />
      ))}
    </div>
  );
}
