import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { useState } from "react";
import { motion } from "framer-motion";
import {
  useMutation,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import {
  integrationDeliveriesQueryOptions,
  integrationsQueryOptions,
  type Integration,
  type IntegrationDelivery,
} from "@/lib/api";
import { fetchJson } from "@/lib/fetch-json";
import { fadeUp } from "@/lib/motion";
import { GitHubAppSection } from "./GitHubAppSection";
import { DefectConnectionsSection } from "./DefectConnectionsSection";
import { QaseConnectionSection } from "../qase/QaseConnectionSection";

function formatDate(iso: string | null): string {
  if (!iso) return "never";
  return new Date(iso).toLocaleString();
}

/* ── Integrations Section ───────────────────────────────────────────────── */

const ALL_EVENTS = [
  { id: "run.completed", label: "Run completed" },
  { id: "run.failed", label: "Run failed" },
  { id: "heal.suggested", label: "Heal suggested" },
  { id: "heal.approved", label: "Heal approved" },
  { id: "schedule.fired", label: "Schedule fired" },
];

const TYPE_META: Record<
  Integration["type"],
  { label: string; urlLabel: string; urlHelp: string; color: string }
> = {
  generic: {
    label: "Generic webhook",
    urlLabel: "Webhook URL",
    urlHelp: "Receives the raw TestImprint payload with HMAC signature header.",
    color: "bg-slate-500/10 text-slate-300 border border-slate-500/30",
  },
  slack: {
    label: "Slack",
    urlLabel: "Incoming webhook URL",
    urlHelp: "https://hooks.slack.com/services/T…",
    color: "bg-emerald-500/10 text-emerald-300 border border-emerald-500/30",
  },
  discord: {
    label: "Discord",
    urlLabel: "Webhook URL",
    urlHelp: "https://discord.com/api/webhooks/…",
    color: "bg-indigo-500/10 text-indigo-300 border border-indigo-500/30",
  },
  pagerduty: {
    label: "PagerDuty",
    urlLabel: "Integration key (routing_key)",
    urlHelp: "32-char Events API v2 integration key from your PagerDuty service.",
    color: "bg-amber-500/10 text-amber-300 border border-amber-500/30",
  },
  email: {
    label: "Email",
    urlLabel: "Recipient email address",
    urlHelp: "We send formatted HTML alerts (with a plain-text fallback) to this address.",
    color: "bg-cyan-500/10 text-cyan-300 border border-cyan-500/30",
  },
  github: {
    label: "GitHub Checks",
    urlLabel: "GitHub App access token",
    urlHelp:
      "App user or installation token with Checks write permission. Use the GitHub App connection above for automatic token refresh.",
    color: "bg-purple-500/10 text-purple-300 border border-purple-500/30",
  },
};

export function IntegrationsSection({
  queryClient,
}: {
  queryClient: QueryClient;
}) {
  const { user } = useAuth();
  const canManage = can(user?.activeWorkspace, "integrations:manage");

  return (
    <motion.section variants={fadeUp} className="space-y-6">
      {canManage && <GitHubAppSection queryClient={queryClient} />}
      <DefectConnectionsSection />
      <QaseConnectionSection />
      {canManage && <WebhookSettings queryClient={queryClient} />}
    </motion.section>
  );
}

function WebhookSettings({ queryClient }: { queryClient: QueryClient }) {
  const { data: allIntegrations = [] } = useQuery(integrationsQueryOptions());
  const integrations = allIntegrations.filter((item) => (item.type as string) !== "github-app");
  const [adding, setAdding] = useState(false);

  return (
    <>
      <article className="rounded-xl border border-white/10 bg-white/[0.03] p-6">
        <h2 className="font-display text-base font-bold text-white mb-1">Outbound webhooks</h2>
        <p className="text-sm text-slate-400 mb-4">
          Get notified in Slack, Discord, PagerDuty, or any HTTP receiver when runs finish, heals are
          suggested, or schedules fire. Generic-type payloads include an HMAC signature you can verify with the
          integration secret.
        </p>
        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-4 py-2 text-sm font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20"
          >
            Add integration
          </button>
        )}
        {adding && (
          <NewIntegrationForm
            onCancel={() => setAdding(false)}
            onCreated={() => {
              setAdding(false);
              queryClient.invalidateQueries({ queryKey: ["integrations"] });
            }}
          />
        )}
      </article>

      <article className="rounded-xl border border-white/10 bg-white/[0.03] overflow-hidden">
        <div className="border-b border-white/5 px-6 py-4">
          <h3 className="font-display text-sm font-bold text-white">
            Your integrations ({integrations.length})
          </h3>
        </div>
        {integrations.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-slate-500">No integrations yet.</div>
        ) : (
          <ul className="divide-y divide-white/5">
            {integrations.map((integration) => (
              <IntegrationRow
                key={integration.id}
                integration={integration}
                onChanged={() => queryClient.invalidateQueries({ queryKey: ["integrations"] })}
              />
            ))}
          </ul>
        )}
      </article>
    </>
  );
}

function NewIntegrationForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (i: Integration) => void;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState<Integration["type"]>("slack");
  const [url, setUrl] = useState("");
  const [defaultRepo, setDefaultRepo] = useState("");
  const [events, setEvents] = useState<string[]>(["run.failed", "heal.suggested"]);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const meta = TYPE_META[type];

  const createMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        name: name.trim(),
        type,
        url: url.trim(),
        events,
      };
      if (type === "github") body.defaultRepo = defaultRepo.trim();
      const res = await fetch("/api/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      return (await res.json()) as Integration & { secret: string };
    },
    onSuccess: (i) => {
      setCreatedSecret(i.secret);
    },
  });

  function toggleEvent(id: string) {
    setEvents((prev) => (prev.includes(id) ? prev.filter((e) => e !== id) : [...prev, id]));
  }

  async function copySecret() {
    if (!createdSecret) return;
    try {
      await navigator.clipboard.writeText(createdSecret);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  }

  if (createdSecret) {
    return (
      <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
        <h4 className="font-display text-sm font-bold text-amber-300 mb-1">
          Integration created - save the secret
        </h4>
        <p className="text-xs text-slate-400 mb-3">
          Verify webhook deliveries with this secret. It won&apos;t be shown again.
        </p>
        <div className="flex gap-2">
          <code className="flex-1 truncate rounded-md border border-white/10 bg-obsidian/70 px-3 py-2 font-mono text-xs text-slate-200">
            {createdSecret}
          </code>
          <button
            type="button"
            onClick={copySecret}
            className="shrink-0 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-400 hover:bg-cyan-500/20"
          >
            {copied ? "Copied!" : "Copy"}
          </button>
        </div>
        <button
          type="button"
          onClick={() => createMutation.data && onCreated(createMutation.data)}
          className="mt-3 rounded-md border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/10"
        >
          Done
        </button>
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim() || !url.trim() || events.length === 0) return;
        if (type === "github" && !defaultRepo.trim()) return;
        createMutation.mutate();
      }}
      className="mt-4 space-y-3"
    >
      <div>
        <label htmlFor="int-name" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
          Name
        </label>
        <input
          id="int-name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. #qa-alerts in Slack"
          maxLength={120}
          className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50"
        />
      </div>

      <div>
        <p className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">Type</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {(Object.keys(TYPE_META) as Integration["type"][]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setType(t)}
              className={`rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                type === t
                  ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                  : "bg-white/5 text-slate-400 border border-white/10 hover:bg-white/10"
              }`}
            >
              {TYPE_META[t].label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <label htmlFor="int-url" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
          {meta.urlLabel}
        </label>
        <input
          id="int-url"
          type={type === "email" ? "email" : "text"}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={type === "email" ? "alerts@example.com" : meta.urlHelp}
          inputMode={type === "email" ? "email" : undefined}
          autoComplete={type === "email" ? "email" : "url"}
          className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50"
        />
        <p className="mt-1 text-[11px] text-slate-500">{meta.urlHelp}</p>
      </div>

      {type === "github" && (
        <div>
          <label htmlFor="int-default-repo" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            Default repository
          </label>
          <input
            id="int-default-repo"
            type="text"
            value={defaultRepo}
            onChange={(e) => setDefaultRepo(e.target.value)}
            placeholder="acme/billing-frontend"
            className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50 font-mono"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Owner/name. Per-run repoSlug overrides this when launching from CI.
          </p>
        </div>
      )}

      <div>
        <p className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">Events</p>
        <div className="flex flex-wrap gap-2">
          {ALL_EVENTS.map((ev) => {
            const on = events.includes(ev.id);
            return (
              <button
                key={ev.id}
                type="button"
                onClick={() => toggleEvent(ev.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  on
                    ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                    : "bg-white/5 text-slate-400 border border-white/10 hover:bg-white/10"
                }`}
              >
                {ev.label}
              </button>
            );
          })}
        </div>
      </div>

      {createMutation.isError && (
        <p className="text-xs text-rose-400">
          {createMutation.error instanceof Error ? createMutation.error.message : "Failed to create"}
        </p>
      )}

      <div className="flex gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-white/10 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-white/5"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={
            createMutation.isPending ||
            !name.trim() ||
            !url.trim() ||
            events.length === 0 ||
            (type === "github" && !defaultRepo.trim())
          }
          className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold !text-slate-900 transition-colors hover:bg-cyan-400 hover:!text-slate-900 disabled:opacity-50"
        >
          {createMutation.isPending ? "Creating…" : "Create"}
        </button>
      </div>
    </form>
  );
}

function IntegrationRow({
  integration,
  onChanged,
}: {
  integration: Integration;
  onChanged: () => void;
}) {
  const [showDeliveries, setShowDeliveries] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const meta = TYPE_META[integration.type];

  const toggleMutation = useMutation({
    mutationFn: async () => {
      await fetchJson(`/api/integrations/${integration.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !integration.enabled }),
      });
    },
    onSuccess: onChanged,
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      await fetchJson(`/api/integrations/${integration.id}`, { method: "DELETE" });
    },
    onSuccess: onChanged,
  });

  const testMutation = useMutation({
    mutationFn: async () => {
      return fetchJson<{ ok: boolean; statusCode: number | null; error: string | null; durationMs: number }>(
        `/api/integrations/${integration.id}/test`,
        { method: "POST" },
      );
    },
    onSuccess: (data) => {
      setTestResult(
        data.ok
          ? `✓ Sent (${data.statusCode} · ${data.durationMs}ms)`
          : `✗ ${data.error ?? "failed"} (${data.durationMs}ms)`,
      );
      setTimeout(() => setTestResult(null), 4000);
      onChanged();
    },
  });

  const statusDot =
    integration.lastDeliveryStatus === "ok"
      ? "bg-emerald-500"
      : integration.lastDeliveryStatus === "failed"
      ? "bg-rose-500"
      : "bg-slate-600";

  return (
    <li className="px-6 py-4">
      <div className="flex flex-wrap items-center gap-4">
        <span className={`h-2 w-2 rounded-full ${statusDot}`} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium text-white">{integration.name}</span>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ${meta.color}`}>
              {meta.label}
            </span>
            {!integration.enabled && (
              <span className="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest bg-white/5 text-slate-500 border border-white/10">
                Paused
              </span>
            )}
          </div>
          <p className="mt-1 truncate font-mono text-[11px] text-slate-500">{integration.url}</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {integration.events.map((ev) => (
              <span key={ev} className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
                {ev}
              </span>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            {integration.lastDeliveryAt
              ? `Last fired ${formatDate(integration.lastDeliveryAt)} (${integration.lastDeliveryStatus})`
              : "Never fired"}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => testMutation.mutate()}
            disabled={testMutation.isPending}
            className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50"
          >
            {testMutation.isPending ? "Sending…" : "Test"}
          </button>
          <button
            type="button"
            onClick={() => toggleMutation.mutate()}
            className="rounded-md border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/10"
          >
            {integration.enabled ? "Pause" : "Resume"}
          </button>
          <button
            type="button"
            onClick={() => setShowDeliveries((v) => !v)}
            className="rounded-md border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/10"
          >
            {showDeliveries ? "Hide log" : "Log"}
          </button>
          <button
            type="button"
            onClick={() => deleteMutation.mutate()}
            disabled={deleteMutation.isPending}
            className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-400 hover:bg-rose-500/20 disabled:opacity-50"
          >
            Delete
          </button>
        </div>
      </div>
      {testResult && (
        <p className={`mt-2 text-xs font-mono ${testResult.startsWith("✓") ? "text-emerald-400" : "text-rose-400"}`}>
          {testResult}
        </p>
      )}
      {showDeliveries && <DeliveryLog integrationId={integration.id} />}
    </li>
  );
}

function DeliveryLog({ integrationId }: { integrationId: string }) {
  const { data: deliveries = [] } = useQuery(integrationDeliveriesQueryOptions(integrationId));
  if (deliveries.length === 0) {
    return <p className="mt-3 text-xs text-slate-500">No deliveries yet.</p>;
  }
  return (
    <ul className="mt-3 divide-y divide-white/5 rounded-md border border-white/5 bg-obsidian/30">
      {deliveries.slice(0, 20).map((d: IntegrationDelivery) => (
        <li key={d.id} className="px-3 py-2 flex flex-wrap items-center gap-3 text-[11px]">
          <span
            className={`h-1.5 w-1.5 rounded-full shrink-0 ${
              d.errorMessage ? "bg-rose-500" : "bg-emerald-500"
            }`}
          />
          <span className="font-mono text-slate-300">{d.event}</span>
          <span className="font-mono text-slate-500">{d.statusCode ?? " - "}</span>
          <span className="font-mono text-slate-500">{d.durationMs ?? " - "}ms</span>
          <span className="text-slate-500">{formatDate(d.createdAt)}</span>
          {d.errorMessage && <span className="font-mono text-rose-400">{d.errorMessage}</span>}
        </li>
      ))}
    </ul>
  );
}
