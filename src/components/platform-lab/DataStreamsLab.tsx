import { can } from "@/lib/permissions";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { useAuth } from "@/lib/auth";
import { LabPanel, LabField, LabNotice, LabJson, labInput, labButton } from "../testing-lab/LabUI";

type RecordItem = { id: string; name: string; status: string; version: number; createdAt: string; data: { driver?: string; target?: string; checkKind?: string; assertionCount?: number; result?: { status: string; durationMs: number; attempts: number; error?: string; observations: Array<{ source: string; path?: string; operator: string; passed: boolean; actual?: unknown; expected?: unknown }>; events?: Array<{ type: string; elapsedMs: number; message?: string }> } } };
type Overview = { connections: RecordItem[]; checks: RecordItem[]; jobs: RecordItem[]; capabilities: { database: string[]; protocols: string[]; sqliteRootConfigured: boolean; privateTargetsAllowed: boolean } };
const templates: Record<string, unknown> = {
 database: { kind: "database", connectionId: "CHOOSE_CONNECTION", sql: "SELECT COUNT(*) AS total FROM orders WHERE status = ?", parameters: ["paid"], assertions: [{ source: "column", column: "total", operator: "gte", expected: 1 }], waitMs: 5000, intervalMs: 500 },
 websocket: { kind: "websocket", url: "wss://your-app.example/events", headers: {}, actions: [{ type: "send", value: { type: "subscribe", topic: "orders" } }, { type: "expect", path: "$.type", operator: "equals", expected: "subscribed" }, { type: "disconnect" }, { type: "reconnect" }, { type: "send", value: { type: "ping" } }, { type: "expect", path: "$.type", operator: "equals", expected: "pong" }], assertions: [{ source: "messageCount", operator: "gte", expected: 2 }], timeoutMs: 10000, maxMessages: 30 },
 sse: { kind: "sse", url: "https://your-app.example/events", headers: {}, actions: [{ type: "expect", path: "$.event", operator: "equals", expected: "order.created" }], assertions: [], timeoutMs: 10000, maxMessages: 30 },
 grpc: { kind: "grpc", url: "https://your-grpc.example:443", headers: {}, proto: 'syntax = "proto3"; package shop; service Orders { rpc Watch (WatchRequest) returns (stream Order); } message WatchRequest { string customer = 1; } message Order { string id = 1; string status = 2; }', service: "shop.Orders", method: "Watch", requests: [{ customer: "test-customer" }], actions: [{ type: "expect", path: "$.status", operator: "equals", expected: "paid" }], assertions: [{ source: "messageCount", operator: "gte", expected: 1 }], timeoutMs: 10000, maxMessages: 30 },
 graphql: { kind: "websocket", url: "wss://your-app.example/graphql", headers: {}, graphql: { operation: "subscription Orders { orderCreated { id status } }", variables: {}, connectionParams: {} }, actions: [{ type: "expect", path: "$.payload.data.orderCreated.status", operator: "equals", expected: "paid" }], assertions: [], timeoutMs: 10000, maxMessages: 30 },
};
export default function DataStreamsLab() {
  const { user } = useAuth(), client = useQueryClient();
  const admin = can(user?.activeWorkspace, "quality:manage"), writable = can(user?.activeWorkspace, "flows:write"), canRun = can(user?.activeWorkspace, "runs:execute");
  const query = useQuery({ queryKey: ["platform", "data-streams"], queryFn: () => fetchJson<Overview>("/api/data-streams"), refetchInterval: 2500 });
  const [connectionName, setConnectionName] = useState(""), [driver, setDriver] = useState("sqlite"), [target, setTarget] = useState(""), [tls, setTls] = useState(true);
  const [checkName, setCheckName] = useState(""), [kind, setKind] = useState("database"), [definition, setDefinition] = useState(JSON.stringify(templates.database, null, 2)), [message, setMessage] = useState("");
  const mutate = useMutation({ mutationFn: ({ path, body }: { path: string; body: unknown }) => fetchJson<Record<string, unknown>>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), onSuccess: () => client.invalidateQueries({ queryKey: ["platform", "data-streams"] }) });
  const act = async (path: string, body: unknown, success: string) => { setMessage(""); try { await mutate.mutateAsync({ path, body }); setMessage(success); } catch { /* The mutation error is displayed below. */ } };
  const selectTemplate = (next: string) => { setKind(next); setDefinition(JSON.stringify(templates[next], null, 2)); };
  return <div className="space-y-6">
    <LabPanel title="Observe the business outcome" description="Run read-only database assertions and ordered protocol conversations. Each execution freezes its configuration, has a bounded lease, and retains the measurements that determined its outcome.">
      <div className="flex flex-wrap gap-2">{["SQLite", "PostgreSQL", "WebSocket", "SSE", "gRPC", "GraphQL subscriptions"].map((label) => <span key={label} className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-400">{label}</span>)}</div>
      <p className="text-xs leading-6 text-slate-500">SQLite files live under the deployment’s DATA_ASSERTION_ROOT. PostgreSQL connections run in read-only transactions. Private targets require the administrator’s deployment setting. Credentials and saved request payloads are encrypted.</p>
    </LabPanel>
    {(query.error || mutate.error) && <LabNotice error>{query.error?.message || mutate.error?.message}</LabNotice>}{message && <LabNotice>{message}</LabNotice>}
    <div className="grid min-w-0 gap-6 xl:grid-cols-[.8fr_1.2fr]">
      <div className="space-y-6">
        <LabPanel title="Database connections" description="Save a target once and use it for multiple business checks.">
          {admin && <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void act("/api/data-streams/connections", { name: connectionName, config: driver === "sqlite" ? { driver, path: target } : { driver, url: target, tls } }, "Encrypted connection saved."); }}>
            <LabField label="Connection name"><input required className={labInput} value={connectionName} onChange={(event) => setConnectionName(event.target.value)} /></LabField>
            <LabField label="Database driver"><select className={labInput} value={driver} onChange={(event) => { setDriver(event.target.value); setTarget(""); }}><option value="sqlite">SQLite fixture database</option><option value="postgres">PostgreSQL</option></select></LabField>
            <LabField label={driver === "sqlite" ? "Database path relative to assertion root" : "PostgreSQL connection URL"}><input required type={driver === "sqlite" ? "text" : "password"} autoComplete="off" className={labInput} placeholder={driver === "sqlite" ? "shop.db" : "postgresql://readonly:password@host:5432/shop"} value={target} onChange={(event) => setTarget(event.target.value)} /></LabField>
            {driver === "postgres" && <label className="flex gap-3 text-xs text-slate-400"><input type="checkbox" checked={tls} onChange={(event) => setTls(event.target.checked)} />Verify TLS certificate</label>}
            <button className={labButton} disabled={mutate.isPending}>Save connection</button>
          </form>}
          <div className="space-y-3">{query.data?.connections.map((row) => <div key={row.id} className="rounded-xl border border-white/10 p-4"><p className="text-sm text-slate-200">{row.name}</p><p className="mt-2 break-all text-xs text-slate-500">{row.data.driver} · {row.data.target}</p><p className="mt-1 break-all font-mono text-[10px] text-slate-600">{row.id}</p>{admin && <button className={`${labButton} mt-3 text-xs`} disabled={mutate.isPending} onClick={() => void act(`/api/data-streams/connections/${row.id}/probe`, {}, "Live read-only connection probe succeeded.")}>Probe connection</button>}</div>)}</div>
        </LabPanel>
        <LabPanel title="Saved checks">
          {query.data?.checks.length === 0 && <p className="text-sm text-slate-500">Create a database check or protocol conversation to start.</p>}
          {query.data?.checks.map((row) => <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 p-4"><div className="min-w-0"><p className="text-sm text-slate-200">{row.name}</p><p className="mt-1 text-xs text-slate-500">{row.data.checkKind} · {row.data.assertionCount} assertions</p></div>{canRun && <button className={labButton} disabled={mutate.isPending} onClick={() => void act("/api/data-streams/jobs", { checkId: row.id }, "Frozen check queued for execution.")}>Run check</button>}</div>)}
        </LabPanel>
      </div>
      <LabPanel title="Author a precise check" description="Templates show the supported message actions and observation assertions. Review the target and expected values before saving.">
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); try { let check = JSON.parse(definition) as Record<string, unknown>; if (check.kind === "database" && check.connectionId === "CHOOSE_CONNECTION" && query.data?.connections[0]) check = { ...check, connectionId: query.data.connections[0].id }; void act("/api/data-streams/checks", { name: checkName, check }, "Encrypted check saved."); } catch { setMessage("Enter a valid JSON check definition."); } }}>
          <LabField label="Check name"><input required className={labInput} value={checkName} onChange={(event) => setCheckName(event.target.value)} disabled={!writable} /></LabField>
          <LabField label="Check template"><select className={labInput} value={kind} onChange={(event) => selectTemplate(event.target.value)}>{Object.keys(templates).map((value) => <option value={value} key={value}>{value === "graphql" ? "GraphQL subscription" : value}</option>)}</select></LabField>
          <LabField label="Check definition JSON"><textarea rows={23} spellCheck={false} className={`${labInput} resize-y font-mono text-xs leading-6`} value={definition} onChange={(event) => setDefinition(event.target.value)} disabled={!writable} /></LabField>
          <p className="text-xs leading-6 text-slate-500">Database queries accept one SELECT and positional parameters (? for SQLite, $1 for PostgreSQL). Polling waits for actual matching state. Protocol expectations consume received messages in order. Messages and results have explicit size and duration budgets.</p>
          <button className={labButton} disabled={!writable || mutate.isPending}>Save check</button>
        </form>
      </LabPanel>
    </div>
    <LabPanel title="Execution evidence" description="An unavailable connection, interruption, timeout or missing observation cannot produce a pass.">
      <div className="space-y-4">{query.data?.jobs.map((row) => <article key={row.id} className="rounded-xl border border-white/10 p-4 sm:p-5"><div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-sm font-semibold text-slate-200">{row.name}</h3><p className="mt-2 text-xs text-slate-500">{new Date(row.createdAt).toLocaleString()} · {row.data.checkKind}</p></div><span className={`rounded-full border px-3 py-1 text-xs ${row.status === "passed" ? "border-emerald-400/25 text-emerald-300" : ["failed", "error"].includes(row.status) ? "border-rose-400/25 text-rose-300" : "border-white/15 text-slate-400"}`}>{row.status}</span>{canRun && ["queued", "running"].includes(row.status) && <button className={labButton} onClick={() => void act(`/api/data-streams/jobs/${row.id}/cancel`, {}, "Cancellation requested.")}>Cancel check</button>}</div>{row.data.result && <div className="mt-4 space-y-3"><p className="text-xs text-slate-500">{row.data.result.durationMs}ms · {row.data.result.attempts} observation attempts</p>{row.data.result.error && <LabNotice error>{row.data.result.error}</LabNotice>}<LabJson value={row.data.result.observations} /><details><summary className="cursor-pointer text-xs text-cyan-300">Protocol event timeline</summary><div className="mt-3"><LabJson value={row.data.result.events || []} /></div></details></div>}</article>)}{query.data?.jobs.length === 0 && <p className="py-5 text-center text-sm text-slate-500">Run a saved check to see its observed result.</p>}</div>
    </LabPanel>
  </div>;
}
