import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";

export type Provider = {
  id: string;
  name: string;
  kind: "oidc" | "saml";
  domains: string[];
  enabled: boolean;
  enforce: boolean;
  lastTestedAt: string | null;
  issuerUrl: string | null;
  clientId: string | null;
  clientSecretConfigured: boolean;
  metadataUrl: string | null;
  spMetadataUrl: string | null;
  entryPoint: string | null;
  certificate: string | null;
  callbackUrl: string;
  scimEnabled: boolean;
};

export const adminApi = "/api/quality/admin/sso";
export const primary = "inline-flex items-center justify-center rounded-lg bg-cyan-400 px-4 py-2.5 text-sm font-semibold !text-slate-950 hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-50";
export const secondary = "inline-flex items-center justify-center rounded-lg border border-white/15 bg-white/[.03] px-3 py-2 text-sm font-medium text-slate-200 hover:bg-white/10 disabled:opacity-50";
const field = "min-w-0 w-full rounded-lg border border-white/15 bg-[#10151b] px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none";
const label = "grid min-w-0 content-start gap-1.5 text-sm text-slate-200";
const guid = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const entraIssuer = /^https:\/\/login\.microsoftonline\.com\/([\da-f-]{36})\/v2\.0\/?$/i;
const googleIssuer = "https://accounts.google.com";
const providerLabels = { entra: "Microsoft Entra ID", google: "Google Workspace", oidc: "OpenID Connect", saml: "SAML 2.0" };
type Kind = keyof typeof providerLabels;

export function providerLabel(provider: Provider, hosted = false) {
  return providerLabels[getKind(provider, hosted)];
}
function getKind(provider: Provider, hosted: boolean): Kind {
  if (hosted && provider.issuerUrl === googleIssuer) return "google";
  return entraIssuer.test(provider.issuerUrl || "") ? "entra" : provider.kind;
}

export default function SsoForm({ existing, email, hosted = false, onSave, onCancel }: {
  existing?: Provider;
  email: string;
  hosted?: boolean;
  onSave: (provider: Provider) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<Kind>(existing ? getKind(existing, hosted) : "entra");
  const [samlManual, setSamlManual] = useState(!!existing?.entryPoint && !existing.metadataUrl);
  const entra = kind === "entra";
  const save = useMutation({
    mutationFn: async (form: HTMLFormElement) => {
      const values = new FormData(form);
      const read = (name: string) => String(values.get(name) ?? "").trim();
      const domains = [...new Set(read("domains").toLowerCase().split(/[\s,]+/).filter(Boolean))];
      if (!domains.length) throw new Error("Enter an email domain, such as company.com.");
      const oidc = kind !== "saml";
      const config = oidc ? {
        issuerUrl: entra ? "https://login.microsoftonline.com/" + read("tenantId").toLowerCase() + "/v2.0"
          : kind === "google" ? googleIssuer : read("issuerUrl"),
        clientId: read("clientId"),
        clientSecret: read("clientSecret") || undefined,
      } : samlManual ? {
        metadataUrl: null,
        entryPoint: read("entryPoint"),
        certificate: read("certificate") || undefined,
      } : { metadataUrl: read("metadataUrl"), entryPoint: null, certificate: null };
      return fetchJson<Provider>(existing ? adminApi + "/" + existing.id : adminApi, {
        method: existing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...config, name: read("name"), domains,
          ...(existing ? {} : { kind: oidc ? "oidc" : "saml", enabled: false }),
        }),
      });
    },
    onSuccess: onSave,
  });

  return (
    <form className="space-y-5" onSubmit={event => { event.preventDefault(); save.mutate(event.currentTarget); }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-display text-lg font-semibold text-white">{existing ? "Edit provider" : "Add identity provider"}</h3>
        {existing ? <span className="text-sm text-slate-400">{providerLabels[kind]}</span> : (
          <select className={field + " sm:w-auto"} value={kind} aria-label="Identity provider" disabled={save.isPending}
            onChange={event => { setKind(event.target.value as Kind); save.reset(); }}>
            {Object.entries(providerLabels).filter(([id]) => hosted ? id === "entra" || id === "google" : id !== "google")
              .map(([id, name]) => <option value={id} key={id}>{name}</option>)}
          </select>
        )}
      </div>
      {entra && (
        <div className="rounded-xl border border-cyan-400/15 bg-cyan-400/[.045] p-4 text-sm leading-relaxed text-slate-300">
          <p>In <a href="https://entra.microsoft.com/" target="_blank" rel="noreferrer" className="font-semibold text-cyan-300 hover:underline">Microsoft Entra</a>, register a single-tenant web application. Add the <code>email</code> claim to its ID token and create a client secret.</p>
          <p className="mt-2">Save here to get the Web redirect URI. Add it to the app registration, then test sign-in before enabling it for your team.</p>
        </div>
      )}
      {kind === "google" && (
        <div className="rounded-xl border border-cyan-400/15 bg-cyan-400/[.045] p-4 text-sm leading-relaxed text-slate-300">
          <p>In <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer" className="font-semibold text-cyan-300 hover:underline">Google Cloud</a>, create a web application client for your organization. Copy its client ID and secret here.</p>
          <p className="mt-2">Save the connection, add the web redirect URI to the client, then test with a managed Google Workspace account.</p>
        </div>
      )}
      <fieldset key={kind} disabled={save.isPending} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <label className={label}>Display name
          <input className={field} name="name" required maxLength={120} defaultValue={existing?.name ?? (entra || kind === "google" ? providerLabels[kind] : "")} placeholder="Company sign-in" />
        </label>
        <label className={label}>Email domains
          <input className={field} name="domains" required defaultValue={existing?.domains.join(", ") ?? email.split("@").at(-1)} placeholder="company.com, example.org" />
        </label>
        {kind === "saml" ? (
          <>
            <label className={label + " sm:col-span-2"}>Identity provider configuration
              <select className={field} value={samlManual ? "manual" : "url"} onChange={event => setSamlManual(event.target.value === "manual")}>
                <option value="url">Metadata URL</option><option value="manual">Sign-in URL and certificate</option>
              </select>
            </label>
            {samlManual ? (
              <>
                <label className={label + " sm:col-span-2"}>Sign-in URL
                  <input className={field} type="url" name="entryPoint" required defaultValue={existing?.entryPoint ?? ""} placeholder="https://idp.example.com/sso" />
                </label>
                <label className={label + " sm:col-span-2"}>Signing certificate
                  <textarea className={field + " font-mono"} name="certificate" rows={4} required={!existing?.certificate} placeholder={existing?.certificate ? "Leave blank to keep the current certificate" : "-----BEGIN CERTIFICATE-----"} />
                </label>
              </>
            ) : (
              <label className={label + " sm:col-span-2"}>Identity provider metadata URL
                <input className={field} type="url" name="metadataUrl" required defaultValue={existing?.metadataUrl ?? ""} placeholder="https://idp.example.com/metadata" />
              </label>
            )}
          </>
        ) : (
          <>
            {entra ? (
              <label className={label}>Directory (tenant) ID
                <input className={field} name="tenantId" required pattern={guid} title="Enter the directory ID as a GUID" defaultValue={existing?.issuerUrl?.match(entraIssuer)?.[1]} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
              </label>
            ) : kind === "google" ? null : (
              <label className={label}>Issuer URL
                <input className={field} name="issuerUrl" type="url" required defaultValue={existing?.issuerUrl ?? ""} placeholder="https://idp.example.com" />
              </label>
            )}
            <label className={label}>{entra ? "Application (client) ID" : "Client ID"}
              <input className={field} name="clientId" required pattern={entra ? guid : undefined} title={entra ? "Enter the application ID as a GUID" : undefined} defaultValue={existing?.clientId ?? ""} placeholder={entra ? "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" : "Application ID"} />
            </label>
            <label className={label + " sm:col-span-2"}>Client secret value
              <input className={field} type="password" name="clientSecret" autoComplete="new-password" required={!existing?.clientSecretConfigured} minLength={8} placeholder={existing?.clientSecretConfigured ? "Leave blank to keep the current secret" : "Paste the secret value"} />
            </label>
          </>
        )}
      </fieldset>
      <p className="text-xs leading-relaxed text-slate-400">
        {existing ? "Changing provider settings or domains pauses sign-in until you test again. Changing provider identity can require members to reconnect." : "New connections start disabled. Members link their own accounts. A matching domain alone gives no workspace access."}
      </p>
      {save.error && <p role="alert" className="text-sm text-rose-300">{save.error.message}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={save.isPending} type="submit">{save.isPending ? "Saving…" : existing ? "Save changes" : "Save connection"}</button>
        <button type="button" className={secondary} disabled={save.isPending} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
