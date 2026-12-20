import Icon from "../navbar/Icon";
import "../execution.css";
import { can } from "@/lib/permissions";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import ImpactRulesManager from "./ImpactRulesManager";
const input = "w-full";
const button = "ex-button ex-primary";
const panel = "ex-box";
type Factory = { id: string; name: string; enabled: boolean; definition: Record<string, unknown> };
type Account = {
  id: string;
  name: string;
  state: string;
  enabled: boolean;
  leaseRunId?: string;
  leaseExpiresAt?: string;
};
type Pool = { id: string; name: string; enabled: boolean; accounts: Account[] };
type Session = { id: string; name: string; enabled: boolean; origins: string | string[] };
type Lease = {
  id: string;
  runId: string;
  status: string;
  ledger: string;
  cleanupAttempts: number;
  nextCleanupAt?: string;
  lastError?: string;
};
const sampleFactory = JSON.stringify(
  {
    variables: {
      CUSTOMER_EMAIL: { kind: "email", prefix: "checkout", domain: "example.test" },
      ORDER_REFERENCE: { kind: "sequence", prefix: "order-" },
    },
    setupActions: [],
    cleanupActions: [],
  },
  null,
  2,
);
const request = (url: string, method: string, body?: unknown) =>
  fetchJson(url, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-2 text-xs text-slate-400">
      <span>{label}</span>
      {children}
    </label>
  );
}
export default function TestDataClient() {
  const { user } = useAuth();
  const admin = can(user?.activeWorkspace, "quality:manage");
  const client = useQueryClient();
  const [tab, setTab] = useState(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "impact"
      ? "impact"
      : "factories",
  );
  const [factoryName, setFactoryName] = useState("");
  const [factoryJson, setFactoryJson] = useState(sampleFactory);
  const [poolName, setPoolName] = useState("");
  const [resetJson, setResetJson] = useState("[]");
  const [poolId, setPoolId] = useState("");
  const [accountName, setAccountName] = useState("");
  const [accountJson, setAccountJson] = useState('{"USERNAME":"","PASSWORD":""}');
  const [sessionName, setSessionName] = useState("");
  const [origins, setOrigins] = useState("");
  const [storageJson, setStorageJson] = useState("");
  const factories = useQuery({
    queryKey: ["managed-data", "factories"],
    queryFn: () => fetchJson<{ factories: Factory[] }>("/api/data-lifecycle/factories"),
  });
  const pools = useQuery({
    queryKey: ["managed-data", "pools"],
    queryFn: () => fetchJson<{ pools: Pool[] }>("/api/data-lifecycle/pools"),
  });
  const profiles = useQuery({
    queryKey: ["managed-data", "sessions"],
    queryFn: () => fetchJson<{ profiles: Session[] }>("/api/data-lifecycle/sessions"),
  });
  const leases = useQuery({
    queryKey: ["managed-data", "leases"],
    queryFn: () => fetchJson<{ leases: Lease[] }>("/api/data-lifecycle/leases"),
    refetchInterval: tab === "cleanup" ? 10000 : false,
  });
  const mutate = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: string; body?: unknown }) =>
      request(`/api/data-lifecycle/${path}`, method, body),
    onSuccess: () => client.invalidateQueries({ queryKey: ["managed-data"] }),
  });
  const createFactory = useMutation({
    mutationFn: () =>
      request("/api/data-lifecycle/factories", "POST", {
        name: factoryName,
        definition: JSON.parse(factoryJson),
        enabled: true,
      }),
    onSuccess: async () => {
      setFactoryName("");
      await client.invalidateQueries({ queryKey: ["managed-data", "factories"] });
    },
  });
  const createPool = useMutation({
    mutationFn: () =>
      request("/api/data-lifecycle/pools", "POST", {
        name: poolName,
        resetActions: JSON.parse(resetJson),
        enabled: true,
      }),
    onSuccess: async () => {
      setPoolName("");
      await client.invalidateQueries({ queryKey: ["managed-data", "pools"] });
    },
  });
  const createAccount = useMutation({
    mutationFn: () =>
      request("/api/data-lifecycle/accounts", "POST", {
        poolId,
        name: accountName,
        variables: JSON.parse(accountJson),
        enabled: true,
      }),
    onSuccess: async () => {
      setAccountName("");
      setAccountJson('{"USERNAME":"","PASSWORD":""}');
      await client.invalidateQueries({ queryKey: ["managed-data", "pools"] });
    },
  });
  const createSession = useMutation({
    mutationFn: () =>
      request("/api/data-lifecycle/sessions", "POST", {
        name: sessionName,
        origins: origins.split(/\s+/).filter(Boolean),
        storageState: JSON.parse(storageJson),
        enabled: true,
      }),
    onSuccess: async () => {
      setSessionName("");
      setStorageJson("");
      await client.invalidateQueries({ queryKey: ["managed-data", "sessions"] });
    },
  });
  const error =
    factories.error ||
    pools.error ||
    profiles.error ||
    leases.error ||
    mutate.error ||
    createFactory.error ||
    createPool.error ||
    createAccount.error ||
    createSession.error;
  const sections = [
    ["factories", "Factories", factories.data?.factories.length],
    ["accounts", "Account pools", pools.data?.pools.length],
    ["sessions", "Sessions", profiles.data?.profiles.length],
    [
      "cleanup",
      "Cleanup ledger",
      leases.data?.leases.filter((lease) => ["cleanup_pending", "failed"].includes(lease.status)).length,
    ],
    ["impact", "PR selection", undefined],
  ] as const;
  return (
    <div className="ex-workspace ex-data">
      <header className="ex-head">
        <h1 className="font-display">Test data &amp; selection</h1>
        <a href="/docs/managed-test-data" className="ex-link">
          <Icon name="doc" />
          Lifecycle guide
        </a>
        <button
          type="button"
          title="Refresh test data"
          aria-label="Refresh test data"
          className="ex-button ex-square"
          onClick={() =>
            void client.invalidateQueries({ queryKey: [tab === "impact" ? "impact" : "managed-data"] })
          }
        >
          <Icon name="refresh" />
        </button>
      </header>
      <nav aria-label="Test data sections" className="ex-tabs">
        {sections.map(([key, label, total]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            aria-current={tab === key ? "page" : undefined}
          >
            {label}
            {total !== undefined && (key !== "cleanup" || total > 0) && (
              <span className="ex-count" aria-hidden="true">
                {total}
              </span>
            )}
          </button>
        ))}
      </nav>
      {!admin && (
        <p className="text-xs text-slate-500">
          You can inspect these resources. Workspace administrators manage credentials and lifecycle
          configuration.
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-400/20 bg-rose-400/5 p-4 text-sm text-rose-300"
        >
          {error.message}
        </p>
      )}
      {tab === "factories" && (
        <div className="ex-grid">
          <section className={panel}>
            <h2 className="font-display text-xl font-semibold text-white">Factory definitions</h2>
            <p className="ex-note">
              Generate fresh data for each run and track setup and cleanup in the ledger.
            </p>
            <div className="mt-5 space-y-3">
              {factories.data?.factories.map((item) => (
                <article key={item.id} className="rounded-xl border border-white/10 p-4">
                  <div className="flex flex-wrap gap-3">
                    <p className="min-w-0 flex-1 text-sm font-semibold text-white">{item.name}</p>
                    <span className="text-xs text-slate-500">{item.enabled ? "Enabled" : "Paused"}</span>
                    {admin && (
                      <>
                        <button
                          className="text-xs text-cyan-300"
                          onClick={() =>
                            mutate.mutate({
                              path: `factories/${item.id}`,
                              method: "PATCH",
                              body: { enabled: !item.enabled },
                            })
                          }
                        >
                          {item.enabled ? "Pause" : "Enable"}
                        </button>
                        <button
                          className="text-xs text-rose-300"
                          onClick={() => mutate.mutate({ path: `factories/${item.id}`, method: "DELETE" })}
                        >
                          Remove
                        </button>
                      </>
                    )}
                  </div>
                  <details className="mt-3 text-xs text-slate-400">
                    <summary className="cursor-pointer">Definition · secrets redacted</summary>
                    <pre className="mt-3 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px]">
                      {JSON.stringify(item.definition, null, 2)}
                    </pre>
                  </details>
                </article>
              ))}
              {factories.data?.factories.length === 0 && (
                <div className="ex-empty">
                  <span className="ex-icon">
                    <Icon name="api" />
                  </span>
                  <strong>No factories yet</strong>
                  <p>
                    {admin
                      ? "The sample definition generates a customer email and an order reference. Name the factory to save it."
                      : "Factories will appear here when your team creates them."}
                  </p>
                </div>
              )}
            </div>
          </section>
          {admin && (
            <form
              className={`${panel} space-y-4`}
              onSubmit={(event) => {
                event.preventDefault();
                createFactory.mutate();
              }}
            >
              <h2 className="text-sm font-semibold text-white">Create a data factory</h2>
              <Field label="Factory name">
                <input
                  required
                  className={input}
                  value={factoryName}
                  onChange={(event) => setFactoryName(event.target.value)}
                  placeholder="Checkout customers"
                />
              </Field>
              <Field label="Variables and lifecycle API actions (JSON)">
                <textarea
                  aria-label="Factory definition"
                  rows={14}
                  className={`${input} font-mono text-xs leading-5`}
                  value={factoryJson}
                  onChange={(event) => setFactoryJson(event.target.value)}
                />
              </Field>
              <p className="text-xs leading-5 text-slate-500">
                Use uuid, email, sequence or literal generators. Reference <code>{"{{VARIABLE}}"}</code> in API
                steps. Cleanup should use generated IDs and be safe to retry.
              </p>
              <button className={button} disabled={createFactory.isPending}>
                Create factory
              </button>
            </form>
          )}
        </div>
      )}
      {tab === "accounts" && (
        <div className="ex-grid">
          <section className="space-y-4">
            {pools.data?.pools.map((pool) => (
              <article key={pool.id} className={panel}>
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="flex-1 text-lg font-semibold text-white">{pool.name}</h2>
                  <span className="text-xs text-slate-500">
                    {pool.accounts.filter((account) => account.state === "ready").length} ready
                  </span>
                  {admin && (
                    <button
                      className="text-xs text-cyan-300"
                      onClick={() =>
                        mutate.mutate({
                          path: `pools/${pool.id}`,
                          method: "PATCH",
                          body: { enabled: !pool.enabled },
                        })
                      }
                    >
                      {pool.enabled ? "Pause" : "Enable"}
                    </button>
                  )}
                </div>
                <div className="mt-4 divide-y divide-white/5">
                  {pool.accounts.map((account) => (
                    <div key={account.id} className="flex flex-wrap items-center gap-3 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-slate-200">{account.name}</p>
                        <p
                          className={`mt-1 text-[11px] ${account.state === "ready" ? "text-emerald-300" : "text-amber-300"}`}
                        >
                          {account.state.replaceAll("_", " ")}
                          {account.leaseRunId && ` · run ${account.leaseRunId.slice(-8)}`}
                        </p>
                      </div>
                      {admin && account.state === "reset_pending" && !account.leaseRunId && (
                        <button
                          className="text-xs text-amber-200"
                          onClick={() =>
                            mutate.mutate({
                              path: `accounts/${account.id}/confirm-reset`,
                              method: "POST",
                              body: {},
                            })
                          }
                        >
                          Confirm manual reset
                        </button>
                      )}
                      {admin && !account.leaseRunId && (
                        <button
                          className="text-xs text-rose-300"
                          onClick={() => mutate.mutate({ path: `accounts/${account.id}`, method: "DELETE" })}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </article>
            ))}
            {pools.data?.pools.length === 0 && (
              <div className="ex-box ex-empty">
                <span className="ex-icon">
                  <Icon name="suite" />
                </span>
                <strong>No account pools yet</strong>
                <p>Group accounts so each test can reserve its own credentials.</p>
              </div>
            )}
          </section>
          {admin && (
            <div className="space-y-5">
              <form
                className={`${panel} space-y-4`}
                onSubmit={(event) => {
                  event.preventDefault();
                  createPool.mutate();
                }}
              >
                <h2 className="text-sm font-semibold text-white">Create an account pool</h2>
                <Field label="Pool name">
                  <input
                    required
                    className={input}
                    value={poolName}
                    onChange={(event) => setPoolName(event.target.value)}
                  />
                </Field>
                <Field label="Reset API actions (JSON array)">
                  <textarea
                    rows={5}
                    className={`${input} font-mono text-xs`}
                    value={resetJson}
                    onChange={(event) => setResetJson(event.target.value)}
                  />
                </Field>
                <p className="text-xs leading-5 text-slate-500">
                  Without a reset action, used accounts require manual reset confirmation before reuse.
                </p>
                <button className={button} disabled={createPool.isPending}>
                  Create pool
                </button>
              </form>
              <form
                className={`${panel} space-y-4`}
                onSubmit={(event) => {
                  event.preventDefault();
                  createAccount.mutate();
                }}
              >
                <h2 className="text-sm font-semibold text-white">Add an encrypted test account</h2>
                <Field label="Pool">
                  <select
                    required
                    className={input}
                    value={poolId}
                    onChange={(event) => setPoolId(event.target.value)}
                  >
                    <option value="">Choose pool</option>
                    {pools.data?.pools.map((pool) => (
                      <option key={pool.id} value={pool.id}>
                        {pool.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Account label">
                  <input
                    required
                    className={input}
                    value={accountName}
                    onChange={(event) => setAccountName(event.target.value)}
                  />
                </Field>
                <Field label="Credential variables (stored encrypted)">
                  <textarea
                    rows={5}
                    autoComplete="off"
                    className={`${input} font-mono text-xs`}
                    value={accountJson}
                    onChange={(event) => setAccountJson(event.target.value)}
                  />
                </Field>
                <button className={button} disabled={createAccount.isPending}>
                  Store account
                </button>
              </form>
            </div>
          )}
        </div>
      )}
      {tab === "sessions" && (
        <div className="ex-grid">
          <section className={panel}>
            <h2 className="font-display text-xl font-semibold text-white">Reusable authentication</h2>
            <p className="mt-2 text-xs leading-6 text-slate-400">
              Browser cookies and local storage are encrypted and only delivered to a worker for an allowed
              origin. Stored state is never returned by this page.
            </p>
            <div className="mt-5 space-y-3">
              {profiles.data?.profiles.length === 0 && (
                <div className="ex-empty">
                  <span className="ex-icon">
                    <Icon name="browser" />
                  </span>
                  <strong>No saved sessions yet</strong>
                </div>
              )}
              {profiles.data?.profiles.map((profile) => (
                <article key={profile.id} className="rounded-xl border border-white/10 p-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="flex-1 text-sm font-semibold text-white">{profile.name}</p>
                    {admin && (
                      <button
                        className="text-xs text-rose-300"
                        onClick={() => mutate.mutate({ path: `sessions/${profile.id}`, method: "DELETE" })}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <p className="mt-2 break-all font-mono text-[11px] text-slate-500">
                    {(typeof profile.origins === "string" ? JSON.parse(profile.origins) : profile.origins).join(
                      " · ",
                    )}
                  </p>
                </article>
              ))}
            </div>
          </section>
          {admin && (
            <form
              className={`${panel} space-y-4`}
              onSubmit={(event) => {
                event.preventDefault();
                createSession.mutate();
              }}
            >
              <h2 className="text-sm font-semibold text-white">Store a browser session</h2>
              <Field label="Session name">
                <input
                  required
                  className={input}
                  value={sessionName}
                  onChange={(event) => setSessionName(event.target.value)}
                />
              </Field>
              <Field label="Allowed origins (one per line)">
                <textarea
                  required
                  rows={3}
                  className={input}
                  value={origins}
                  onChange={(event) => setOrigins(event.target.value)}
                  placeholder="https://staging.example.com"
                />
              </Field>
              <Field label="Playwright storage state (cookies and origins JSON)">
                <textarea
                  required
                  rows={9}
                  autoComplete="off"
                  className={`${input} font-mono text-xs`}
                  value={storageJson}
                  onChange={(event) => setStorageJson(event.target.value)}
                  placeholder={'{"cookies":[],"origins":[]}'}
                />
              </Field>
              <button className={button} disabled={createSession.isPending}>
                Encrypt session state
              </button>
            </form>
          )}
        </div>
      )}
      {tab === "cleanup" && (
        <section className={panel}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-white">Cleanup ledger</h2>
              <p className="mt-2 max-w-2xl text-xs leading-6 text-slate-400">
                Worker loss schedules cleanup automatically. Private tasks wait for their original connector.
                Accounts remain unavailable until reset succeeds; failed cleanup can be retried after
                inspection.
              </p>
            </div>
            <button className="text-xs text-cyan-300" onClick={() => leases.refetch()}>
              Refresh
            </button>
          </div>
          <div className="mt-5 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 text-slate-500">
                <tr>
                  {["Run", "Status", "Actions", "Attempts", "Latest error", ""].map((heading) => (
                    <th key={heading} className="px-3 py-3 font-medium">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {leases.data?.leases.map((lease) => {
                  const ledger = JSON.parse(lease.ledger) as { setup: string[]; cleanup: string[] };
                  return (
                    <tr key={lease.id} className="border-b border-white/5">
                      <td className="px-3 py-4">
                        <a className="font-mono text-cyan-300" href={`/dashboard/runs/${lease.runId}`}>
                          {lease.runId.slice(-10)}
                        </a>
                      </td>
                      <td
                        className={`px-3 py-4 ${lease.status === "released" ? "text-emerald-300" : "text-amber-300"}`}
                      >
                        {lease.status.replaceAll("_", " ")}
                      </td>
                      <td className="px-3 py-4 text-slate-400">
                        {ledger.cleanup.filter((state) => state === "succeeded").length}/{ledger.cleanup.length}{" "}
                        cleaned
                      </td>
                      <td className="px-3 py-4 text-slate-400">{lease.cleanupAttempts}</td>
                      <td className="max-w-sm break-words px-3 py-4 text-slate-500">
                        {lease.lastError || "—"}
                      </td>
                      <td className="px-3 py-4">
                        {admin && ["failed", "cleanup_pending"].includes(lease.status) && (
                          <button
                            className="text-cyan-300"
                            onClick={() =>
                              mutate.mutate({
                                path: `leases/${lease.id}/retry-cleanup`,
                                method: "POST",
                                body: {},
                              })
                            }
                          >
                            Retry cleanup
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {leases.data?.leases.length === 0 && (
            <p className="py-10 text-center text-sm text-slate-500">
              Lifecycle activity appears after a run uses managed data.
            </p>
          )}
        </section>
      )}
      {tab === "impact" && <ImpactRulesManager canManage={admin} />}
    </div>
  );
}
