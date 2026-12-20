import { runOutsideMaintenance } from "./update-maintenance";
import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { LabRecord } from "@prisma/client";
import { prisma } from "./db";
import { createLabRecord, getLabRecord, listLabRecords } from "./lab-records";
import { encryptSecret, decryptSecret } from "./secret-crypto";
import { dataEvidenceSecrets, sanitizeDataEvidence } from "../lib/data-streams/evidence";
import { validateReadQuery, executeDatabaseCheck, queryDatabase } from "../lib/data-streams/database";
import { executeStreamCheck } from "../lib/data-streams/streams";
import type { DataCheck, DataCheckResult, DataConnection } from "../lib/data-streams/types";

const name = z.string().trim().min(1).max(160), id = z.string().min(1).max(200);
const scalar = z.union([z.string().max(8192), z.number().finite(), z.boolean(), z.null()]);
const assertion = z.object({ source: z.enum(["rowCount", "column", "messageCount", "message"]), column: z.string().min(1).max(200).optional(), messageIndex: z.number().int().min(0).max(99).optional(), path: z.string().max(500).optional(), operator: z.enum(["equals", "contains", "exists", "gte", "lte"]), expected: z.unknown().optional() }).strict().refine((item) => item.source !== "column" || Boolean(item.column), "Column assertions need a column.").refine((item) => item.operator === "exists" || item.expected !== undefined, "The assertion needs an expected value.");
const headers = z.record(z.string().max(200), z.string().max(8192)).refine((value) => Object.keys(value).length <= 30, "At most 30 headers are supported.");
export const connectionSchema = z.object({ name, config: z.discriminatedUnion("driver", [z.object({ driver: z.literal("sqlite"), path: z.string().min(1).max(500) }).strict(), z.object({ driver: z.literal("postgres"), url: z.string().min(1).max(4000).refine((value) => { try { const parsed = new URL(value); return ["postgres:", "postgresql:"].includes(parsed.protocol) && Boolean(parsed.hostname) && !parsed.search && !parsed.hash; } catch { return false; } }, "Use a valid PostgreSQL URL without query options or fragments."), tls: z.boolean().default(true) }).strict()]) }).strict();
const action = z.object({ type: z.enum(["send", "expect", "disconnect", "reconnect"]), value: z.unknown().optional(), path: z.string().max(500).optional(), operator: z.enum(["equals", "contains", "exists"]).optional(), expected: z.unknown().optional(), timeoutMs: z.number().int().min(100).max(30000).optional() }).strict().refine((item) => item.type !== "send" || item.value !== undefined, "A send action needs a value.").refine((item) => item.type !== "expect" || item.operator === "exists" || item.expected !== undefined, "A receive expectation needs an expected value.");
const database = z.object({ kind: z.literal("database"), connectionId: id, sql: z.string().min(1).max(20000), parameters: z.array(scalar).max(50).default([]), assertions: z.array(assertion).min(1).max(30), waitMs: z.number().int().min(0).max(30000).default(0), intervalMs: z.number().int().min(100).max(5000).default(500) }).strict();
const stream = z.object({ kind: z.enum(["websocket", "sse", "grpc"]), url: z.string().min(1).max(2000), headers: headers.default({}), actions: z.array(action).max(100).default([]), assertions: z.array(assertion).max(30).default([]), timeoutMs: z.number().int().min(100).max(60000).default(10000), maxMessages: z.number().int().min(1).max(100).default(30), proto: z.string().max(65536).optional(), service: z.string().max(200).optional(), method: z.string().max(200).optional(), requests: z.array(z.unknown()).max(100).optional(), graphql: z.object({ operation: z.string().min(1).max(20000), variables: z.record(z.string(), z.unknown()).optional(), connectionParams: z.record(z.string(), z.unknown()).optional() }).strict().optional() }).strict().refine((item) => item.actions.some((a) => a.type === "expect") || item.assertions.length > 0, "A protocol scenario needs an observed assertion.").refine((item) => item.kind !== "grpc" || Boolean(item.proto && item.service && item.method), "gRPC needs a protobuf definition, service and method.").refine((item) => item.kind === "websocket" || item.actions.every((a) => a.type === "expect"), "SSE and gRPC actions contain receive expectations only.").refine((item) => !item.graphql || item.kind === "websocket", "GraphQL subscriptions use WebSocket scenarios.");
export const checkSchema = z.object({ name, check: z.union([database, stream]) }).strict();
export type SavedConnection = z.infer<typeof connectionSchema>;
export type SavedCheck = z.infer<typeof checkSchema>;
type JobData = { encryptedSnapshot: string; claim?: string; leaseExpiresAt?: string; cancelRequested?: boolean; result?: DataCheckResult; checkId: string; checkName: string; checkKind: string; startedAt?: string; finishedAt?: string };
const kinds = { connection: "data-stream.connection", check: "data-stream.check", job: "data-stream.job" };
const decode = <T = Record<string, unknown>>(row: LabRecord) => JSON.parse(row.data) as T;
const unseal = <T>(row: LabRecord): T => JSON.parse(decryptSecret(decode<{ encryptedConfig: string }>(row).encryptedConfig)) as T;
export function publicDataRecord(row: LabRecord) {
  const data = decode(row);
  const { encryptedConfig: _config, encryptedSnapshot: _snapshot, claim: _claim, ...safe } = data;
  return { ...row, data: safe };
}
export async function dataOverview(workspaceId: string) {
  const [connections, checks, jobs] = await Promise.all([listLabRecords(workspaceId, kinds.connection), listLabRecords(workspaceId, kinds.check), listLabRecords(workspaceId, kinds.job)]);
  return { connections: connections.map(publicDataRecord), checks: checks.map(publicDataRecord), jobs: jobs.map(publicDataRecord), capabilities: { database: ["sqlite", "postgres"], protocols: ["websocket", "sse", "grpc", "graphql-transport-ws"], sqliteRootConfigured: Boolean(process.env.DATA_ASSERTION_ROOT), privateTargetsAllowed: process.env.ALLOW_PRIVATE_DATA_TARGETS === "1", limits: { rows: 100, messageBytes: 65536, messages: 100, durationMs: 60000 } } };
}
export async function saveDataConnection(workspaceId: string, actorId: string, raw: unknown) {
  const input = connectionSchema.parse(raw);
  const label = input.config.driver === "sqlite" ? input.config.path : (() => { const url = new URL(input.config.url); return `${url.hostname}:${url.port || "5432"}${url.pathname}`; })();
  return publicDataRecord(await createLabRecord({ workspaceId, createdById: actorId, kind: kinds.connection, name: input.name, status: "configured", data: { driver: input.config.driver, target: label, hasCredentials: input.config.driver === "postgres", encryptedConfig: encryptSecret(JSON.stringify(input.config)) } }));
}
export async function probeDataConnection(workspaceId: string, connectionId: string) {
  const row = await getLabRecord(workspaceId, kinds.connection, connectionId);
  const result = await queryDatabase(unseal<DataConnection>(row), "SELECT 1 AS testimprint_probe", [], AbortSignal.timeout(7000));
  return { available: result.length === 1, driver: decode(row).driver, checkedAt: new Date().toISOString() };
}
export async function saveDataCheck(workspaceId: string, actorId: string, raw: unknown) {
  const input = checkSchema.parse(raw), check = input.check as DataCheck;
  if (Buffer.byteLength(JSON.stringify(input)) > 256 * 1024) throw new HTTPException(400, { message: "The check exceeds 256 KiB." });
  if (check.kind === "database") { try { validateReadQuery(check.sql); } catch (error) { throw new HTTPException(400, { message: error instanceof Error ? error.message : "Invalid read-only query." }); } await getLabRecord(workspaceId, kinds.connection, check.connectionId); }
  return publicDataRecord(await createLabRecord({ workspaceId, createdById: actorId, kind: kinds.check, name: input.name, status: "ready", data: { checkKind: check.kind, ...(check.kind === "database" ? { connectionId: check.connectionId, assertionCount: check.assertions.length } : { target: safeTarget(check.url), assertionCount: check.actions.filter((a) => a.type === "expect").length + check.assertions.length, actionCount: check.actions.length }), encryptedConfig: encryptSecret(JSON.stringify(check)) } }));
}
function safeTarget(value: string) { try { const url = new URL(value); return `${url.protocol}//${url.host}${url.pathname}`; } catch { return "invalid target"; } }
export async function startDataJob(workspaceId: string, actorId: string, checkId: string) {
  const row = await getLabRecord(workspaceId, kinds.check, checkId), check = unseal<DataCheck>(row);
  const connection = check.kind === "database" ? unseal<DataConnection>(await getLabRecord(workspaceId, kinds.connection, check.connectionId)) : undefined;
  if (await prisma.labRecord.count({ where: { workspaceId, kind: kinds.job, status: { in: ["queued", "running"] } } }) >= 20) throw new HTTPException(409, { message: "Wait for existing data checks before queuing more." });
  const job = await createLabRecord({ workspaceId, createdById: actorId, parentId: row.id, kind: kinds.job, name: `${row.name} · execution`.slice(0, 200), status: "queued", data: { encryptedSnapshot: encryptSecret(JSON.stringify({ check, connection })), checkId: row.id, checkName: row.name, checkKind: check.kind } });
  if (process.env.DATA_STREAM_WORKER_DISABLED !== "1") void drainDataStreamJobs().catch(() => console.error("[data-streams] Queue polling failed."));
  return publicDataRecord(job);
}
export async function getDataJob(workspaceId: string, id: string) { return publicDataRecord(await getLabRecord(workspaceId, kinds.job, id)); }
export async function cancelDataJob(workspaceId: string, id: string) {
  const row = await getLabRecord(workspaceId, kinds.job, id);
  if (!["queued", "running"].includes(row.status)) throw new HTTPException(409, { message: "This check is already finished." });
  await prisma.labRecord.updateMany({ where: { id, workspaceId, kind: kinds.job, version: row.version, status: row.status }, data: { status: "cancelled", version: { increment: 1 }, data: JSON.stringify({ ...decode(row), cancelRequested: true, finishedAt: new Date().toISOString() }) } });
  active.get(id)?.abort(new Error("Cancelled.")); return getDataJob(workspaceId, id);
}
const active = new Map<string, AbortController>(); let draining = false, timer: ReturnType<typeof setInterval> | undefined;
async function ownedUpdate(row: LabRecord, claim: string, changes: Record<string, unknown>, status = "running") {
  for (let i = 0; i < 3; i++) {
    const current = await prisma.labRecord.findFirst({ where: { id: row.id, workspaceId: row.workspaceId, kind: kinds.job, status: "running" } });
    if (!current || decode<JobData>(current).claim !== claim) return false;
    const changed = await prisma.labRecord.updateMany({ where: { id: current.id, version: current.version, status: "running" }, data: { status, version: { increment: 1 }, data: JSON.stringify({ ...decode(current), ...changes }) } });
    if (changed.count) return true;
  }
  return false;
}
export function executeDataJob(id: string) {
  return runOutsideMaintenance(() => executeJob(id));
}

async function executeJob(id: string) {
  const row = await prisma.$transaction(async (tx) => {
    const job = await tx.labRecord.findFirst({ where: { id, kind: kinds.job, status: "queued" } }); if (!job) return null;
    if (await tx.labRecord.count({ where: { kind: kinds.job, status: "running" } }) >= 2 || await tx.labRecord.count({ where: { kind: kinds.job, workspaceId: job.workspaceId, status: "running" } })) return null;
    const claim = randomUUID(), data: JobData = { ...decode<JobData>(job), claim, leaseExpiresAt: new Date(Date.now() + 45000).toISOString(), startedAt: new Date().toISOString() };
    if (!(await tx.labRecord.updateMany({ where: { id, version: job.version, status: "queued" }, data: { status: "running", data: JSON.stringify(data), version: { increment: 1 } } })).count) return null;
    return { ...job, status: "running", data: JSON.stringify(data) };
  });
  if (!row) return;
  const { claim, encryptedSnapshot } = decode<JobData>(row);
  let snapshot: { check: DataCheck; connection?: DataConnection };
  try { snapshot = JSON.parse(decryptSecret(encryptedSnapshot)); } catch {
    await ownedUpdate(row, claim!, { finishedAt: new Date().toISOString(), result: { status: "error", durationMs: 0, attempts: 0, observations: [], error: "The frozen configuration could not be decrypted. Check the deployment keyring." } }, "error"); return;
  }
  const controller = new AbortController(); active.set(row.id, controller);
  const beganAt = Date.now();
  const budget = snapshot.check.kind === "database" ? snapshot.check.waitMs + 10000 : snapshot.check.timeoutMs + 1000;
  const deadline = setTimeout(() => controller.abort(new Error("The check exceeded its execution budget.")), budget);
  const heartbeat = setInterval(() => { void ownedUpdate(row, claim!, { leaseExpiresAt: new Date(Date.now() + 45000).toISOString() }).then((changed) => { if (!changed) controller.abort(new Error("The execution claim was lost.")); }).catch(() => controller.abort(new Error("The execution claim could not be renewed."))); }, 10000);
  const cancelled = setInterval(() => { void prisma.labRecord.findUnique({ where: { id: row.id } }).then((value) => { if (!value || value.status !== "running") controller.abort(new Error("The check was cancelled.")); }).catch(() => controller.abort(new Error("The execution claim could not be checked."))); }, 1000);
  const secrets = dataEvidenceSecrets(snapshot.check, snapshot.connection);
  try {
    const result = snapshot.check.kind === "database" ? await executeDatabaseCheck(snapshot.check, snapshot.connection!, controller.signal) : await executeStreamCheck(snapshot.check, controller.signal);
    controller.signal.throwIfAborted();
    const clean = sanitizeDataEvidence(result, secrets);
    if (Buffer.byteLength(JSON.stringify(clean)) > 1024 * 1024) throw new Error("The result exceeded its evidence budget.");
    await ownedUpdate(row, claim!, { result: clean, finishedAt: new Date().toISOString() }, result.status);
  } catch (error) {
    const result: DataCheckResult = { status: "error", durationMs: Date.now() - beganAt, attempts: 1, observations: [], error: error instanceof Error ? error.message : "The data check could not complete." };
    await ownedUpdate(row, claim!, { result: sanitizeDataEvidence(result, secrets), finishedAt: new Date().toISOString() }, "error");
  } finally { clearTimeout(deadline); clearInterval(heartbeat); clearInterval(cancelled); active.delete(row.id); }
}
export async function recoverDataStreamJobs(workspaceId?: string) {
  const jobs = await prisma.labRecord.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), kind: kinds.job, status: "running" }, take: 1000 });
  for (const row of jobs) if (!(Date.parse(decode<JobData>(row).leaseExpiresAt || "") > Date.now())) await prisma.labRecord.updateMany({ where: { id: row.id, status: "running", version: row.version }, data: { status: "error", version: { increment: 1 }, data: JSON.stringify({ ...decode(row), finishedAt: new Date().toISOString(), result: { status: "error", observations: [], attempts: 0, durationMs: 0, error: "Execution lease expired; protocol side effects were not replayed." } }) } });
}
export function drainDataStreamJobs() {
  return runOutsideMaintenance(drainJobs);
}

async function drainJobs() {
  if (draining || process.env.DATA_STREAM_WORKER_DISABLED === "1") return; draining = true;
  try { await recoverDataStreamJobs(); const jobs = await prisma.labRecord.findMany({ where: { kind: kinds.job, status: "queued" }, orderBy: { createdAt: "asc" }, take: 20 }); const seen = new Set<string>(); const selected = jobs.filter((job) => { if (seen.has(job.workspaceId)) return false; seen.add(job.workspaceId); return true; }).slice(0, 2); await Promise.all(selected.map((job) => executeDataJob(job.id))); } finally { draining = false; }
}
export function startDataStreamWorker() { if (timer || process.env.DATA_STREAM_WORKER_DISABLED === "1") return; timer = setInterval(() => { void drainDataStreamJobs().catch(() => console.error("[data-streams] Worker polling failed.")); }, 2000); timer.unref(); void drainDataStreamJobs().catch(() => {}); }
export async function stopDataStreamWorker() { if (timer) clearInterval(timer); timer = undefined; for (const controller of active.values()) controller.abort(new Error("Server shutting down.")); const deadline = Date.now() + 7000; while (active.size && Date.now() < deadline) await new Promise((done) => setTimeout(done, 25)); }
