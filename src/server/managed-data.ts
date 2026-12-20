import { normalizeExecutionParameters } from "../lib/product-namespace";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import type { Prisma, PrismaClient, RunDataLease } from "@prisma/client";
import { prisma } from "./db";
import { decryptSecret, encryptSecret, maskSecrets } from "./secret-crypto";
import { loadEnvironmentContext } from "../lib/runner/environment-context";
import { validateApiStep } from "../lib/runner/api-steps";
import type { ApiRequestDefinition } from "../lib/runner/types";
import type { ManagedRunData, ManagedDataActionResult } from "../lib/runner/managed-data";

export class ManagedDataBusyError extends HTTPException { constructor() { super(409, { message: "No clean test account is currently available." }); } }
export const RUN_DATA_LEASE_MS = 90_000;
const variableName = z.string().regex(/^[A-Za-z][\w.-]{0,63}$/).refine((key) => !["__proto__", "constructor", "prototype"].includes(key));
export const managedVariablesSchema = z.record(variableName, z.string().max(65536)).refine((value) => Object.keys(value).length <= 200, "At most 200 variables are supported.");
const sensitiveName = /password|passwd|secret|token|authorization|cookie|api[-_]?key|credential|signature|session|jwt|csrf|^(sig|key)$/i;
function actionHasSafeCredentials(action: ApiRequestDefinition): boolean {
  const reference = /^(?:(?:Bearer|Basic)\s+)?\{\{\s*[\w.-]+\s*\}\}$/i;
  const url = new URL(action.url, "https://managed.invalid");
  if (url.username || url.password || [...url.searchParams].some(([key, value]) => sensitiveName.test(key) && !reference.test(value))) return false;
  if (Object.entries(action.headers || {}).some(([key, value]) => sensitiveName.test(key) && !reference.test(value))) return false;
  const safe = (value: unknown): boolean => !value || typeof value !== "object" || Object.entries(value).every(([key, item]) => sensitiveName.test(key) && typeof item === "string" ? reference.test(item) : safe(item));
  if (action.body) { let json: unknown; try { json = JSON.parse(action.body); } catch { return true; } if (!safe(json)) return false; }
  return true;
}
export const managedActionsSchema = z.array(z.custom<ApiRequestDefinition>((value) => { try { validateApiStep({ action: "api", api: value as ApiRequestDefinition }); return actionHasSafeCredentials(value as ApiRequestDefinition); } catch { return false; } }, "Invalid managed API action. Credentials must reference encrypted account, factory or environment variables.")).max(30);
export const dataFactoryDefinitionSchema = z.object({ variables: z.record(variableName, z.object({ kind: z.enum(["uuid", "email", "sequence", "literal"]), prefix: z.string().max(100).optional(), domain: z.string().regex(/^[A-Za-z0-9.-]+$/).max(150).optional(), value: z.string().max(4000).optional(), secret: z.boolean().default(false) }).strict()).refine((value) => Object.keys(value).length <= 100), setupActions: managedActionsSchema.default([]), cleanupActions: managedActionsSchema.default([]) }).strict();
export const managedDataOptionsSchema = z.object({ factoryIds: z.array(z.string().min(1)).max(10).default([]), accountPoolIds: z.array(z.string().min(1)).max(5).default([]), sessionProfileId: z.string().min(1).optional() }).strict();
const cookieSchema = z.object({ name: z.string().min(1).max(1024), value: z.string().max(8192), domain: z.string().min(1).max(255), path: z.string().startsWith("/").max(2000), expires: z.number().finite(), httpOnly: z.boolean(), secure: z.boolean(), sameSite: z.enum(["Strict", "Lax", "None"]) }).strict();
export const sessionStorageSchema = z.object({ cookies: z.array(cookieSchema).max(200), origins: z.array(z.object({ origin: z.string().url().max(1000), localStorage: z.array(z.object({ name: z.string().max(1024), value: z.string().max(65536) }).strict()).max(200) }).strict()).max(30) }).strict().refine((value) => Buffer.byteLength(JSON.stringify(value)) <= 1024 * 1024, "Storage state is limited to 1MB.");
export function encodeManagedValue(value: unknown): string { return `encrypted:v1:${encryptSecret(JSON.stringify(value))}`; }
export function decodeManagedValue<T>(value: string): T { if (!value.startsWith("encrypted:v1:")) throw new Error("Managed credentials must be encrypted."); return JSON.parse(decryptSecret(value.slice(13))) as T; }
type Context = { variables: Record<string, string>; secretValues: string[]; storageState?: ManagedRunData["storageState"]; accountIds: string[]; manualResetAccountIds: string[]; targetUrl: string };
type Ledger = { setup: Array<"pending" | "running" | "succeeded" | "failed">; cleanup: Array<"pending" | "running" | "succeeded" | "failed"> };
const ledgerFor = (lease: RunDataLease): Ledger => JSON.parse(lease.ledger) as Ledger;
function cleanupNeedsManualRetry(lease: RunDataLease): boolean {
  const ledger = ledgerFor(lease), actions = decodeManagedValue<ApiRequestDefinition[]>(lease.cleanupActions);
  return ledger.cleanup.some((state, index) => {
    if (!["running", "failed"].includes(state)) return false;
    const action = actions[index]; if (!action) return true;
    const safeMethod = ["GET", "HEAD", "PUT", "DELETE", "OPTIONS"].includes(action.method);
    const idempotencyKey = Object.entries(action.headers || {}).some(([name, value]) => /^(x-)?idempotency-key$/i.test(name) && !!value.trim());
    return !safeMethod && !idempotencyKey;
  });
}

function dataFor(lease: RunDataLease, token = lease.token): ManagedRunData { const context = decodeManagedValue<Context>(lease.encryptedContext); const ledger = ledgerFor(lease); return { runId: lease.runId, token, expiresAt: (lease.cleanupClaimExpiresAt || lease.expiresAt).toISOString(), variables: context.variables, secretValues: context.secretValues, ...(context.storageState ? { storageState: context.storageState } : {}), setupActions: decodeManagedValue(lease.setupActions), cleanupActions: decodeManagedValue(lease.cleanupActions), completedActions: { setup: ledger.setup.flatMap((state, index) => state === "succeeded" ? [index] : []), cleanup: ledger.cleanup.flatMap((state, index) => state === "succeeded" ? [index] : []) } }; }
export function validateSessionOrigins(state: z.infer<typeof sessionStorageSchema>, origins: string[]): string[] {
  const allowed = [...new Set(origins.map((value) => { const url = new URL(value); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.origin !== value) throw new HTTPException(400, { message: "Session origins must be exact HTTP(S) origins." }); return url.origin; }))];
  if (!allowed.length || allowed.length > 30 || state.origins.some((origin) => !allowed.includes(origin.origin)) || state.cookies.some((cookie) => !allowed.some((origin) => { const host = new URL(origin).hostname; const domain = cookie.domain.replace(/^\./, ""); return host === domain || cookie.domain.startsWith(".") && host.endsWith(`.${domain}`); }))) throw new HTTPException(400, { message: "Every storage origin and cookie domain must be inside the allowed session origins." });
  return allowed;
}

export async function prepareRunData(tx: Prisma.TransactionClient, runId: string): Promise<ManagedRunData | null> {
  const run = await tx.run.findUnique({ where: { id: runId } }); if (!run) throw new HTTPException(404, { message: "Run not found." });
  const parameters = normalizeExecutionParameters(JSON.parse(run.parameters || "{}"));
  const overrides = parameters.__testimprint as { managedData?: unknown } | undefined;
  const raw = overrides?.managedData;
  if (!raw) return null;
  const options = managedDataOptionsSchema.parse(raw);
  if (!options.factoryIds.length && !options.accountPoolIds.length && !options.sessionProfileId) return null;
  const existing = await tx.runDataLease.findUnique({ where: { runId } });
  if (existing) { if (existing.status === "active" && existing.expiresAt > new Date()) { if (ledgerFor(existing).setup.some((state) => ["running", "failed"].includes(state))) throw new HTTPException(409, { message: "An earlier setup action has an uncertain or failed outcome; cleanup is required before a new run." }); return dataFor(existing); } throw new HTTPException(409, { message: "Managed run data has already expired or entered cleanup." }); }
  const token = randomUUID(), now = new Date(), expiresAt = new Date(now.getTime() + RUN_DATA_LEASE_MS);
  const context: Context = { variables: { RUN_ID: run.id, RUN_UNIQUE: randomUUID() }, secretValues: [], accountIds: [], manualResetAccountIds: [], targetUrl: run.targetUrl };
  const environment = await loadEnvironmentContext(tx, run.environmentId, run.environmentSnapshot);
  const scalarParameters = Object.fromEntries(Object.entries(parameters).filter(([key, value]) => key !== "__testimprint" && ["string", "number", "boolean"].includes(typeof value)).map(([key, value]) => [key, String(value)]));
  context.variables = { ...environment.variables, ...scalarParameters, ...context.variables }; context.secretValues.push(...environment.secretValues);
  context.secretValues.push(...Object.entries(scalarParameters).filter(([key, value]) => /password|secret|token|api.?key|credential/i.test(key) && value.length >= 3).map(([, value]) => value));
  const setup: ApiRequestDefinition[] = [], cleanup: ApiRequestDefinition[] = [];
  for (const id of [...new Set(options.factoryIds)]) {
    const factory = await tx.dataFactory.findFirst({ where: { id, workspaceId: run.workspaceId, enabled: true } }); if (!factory) throw new HTTPException(404, { message: "Enabled data factory not found." });
    const definition = dataFactoryDefinitionSchema.parse(decodeManagedValue(factory.definition));
    for (const [key, generator] of Object.entries(definition.variables)) {
      if (Object.hasOwn(context.variables, key)) throw new HTTPException(400, { message: `Managed variable ${key} is defined more than once.` });
      const suffix = `${run.id}-${randomUUID().slice(0, 8)}`;
      const value = generator.kind === "uuid" ? randomUUID() : generator.kind === "email" ? `${generator.prefix || "test"}-${suffix}@${generator.domain || "example.test"}` : generator.kind === "sequence" ? `${generator.prefix || ""}${suffix}` : generator.value || "";
      context.variables[key] = value; if (generator.secret) context.secretValues.push(value);
    }
    setup.push(...definition.setupActions); cleanup.unshift(...definition.cleanupActions);
  }
  for (const poolId of [...new Set(options.accountPoolIds)]) {
    const pool = await tx.accountPool.findFirst({ where: { id: poolId, workspaceId: run.workspaceId, enabled: true } }); if (!pool) throw new HTTPException(404, { message: "Enabled account pool not found." });
    // Conditional UPDATE is the exclusive lease; expired dirty accounts are
    // never stolen and only successful reset returns them to ready.
    const account = await tx.testAccount.findFirst({ where: { poolId, workspaceId: run.workspaceId, enabled: true, state: "ready", leaseToken: null }, orderBy: { createdAt: "asc" } });
    if (!account) throw new ManagedDataBusyError();
    const claimed = await tx.testAccount.updateMany({ where: { id: account.id, state: "ready", leaseToken: null, enabled: true }, data: { state: "leased", leaseToken: token, leaseRunId: runId, leaseExpiresAt: expiresAt } });
    if (!claimed.count) throw new ManagedDataBusyError();
    const variables = managedVariablesSchema.parse(decodeManagedValue(account.encryptedVariables));
    for (const [key, value] of Object.entries(variables)) { if (Object.hasOwn(context.variables, key)) throw new HTTPException(400, { message: `Account variable ${key} conflicts with another managed variable.` }); context.variables[key] = value; context.secretValues.push(value); }
    context.accountIds.push(account.id);
    const resets = managedActionsSchema.parse(decodeManagedValue(pool.resetActions)); cleanup.unshift(...resets); if (!resets.length) context.manualResetAccountIds.push(account.id);
  }
  if (options.sessionProfileId) {
    const profile = await tx.sessionProfile.findFirst({ where: { id: options.sessionProfileId, workspaceId: run.workspaceId, enabled: true } }); if (!profile) throw new HTTPException(404, { message: "Enabled session profile not found." });
    const origins = JSON.parse(profile.origins) as string[];
    if (!origins.includes(new URL(run.targetUrl).origin)) throw new HTTPException(400, { message: "Session profile does not allow this execution origin." });
    context.storageState = sessionStorageSchema.parse(decodeManagedValue(profile.encryptedStorageState));
    for (const cookie of context.storageState.cookies) context.secretValues.push(cookie.value);
    for (const origin of context.storageState.origins) for (const item of origin.localStorage) context.secretValues.push(item.value);
  }
  context.secretValues = [...new Set(context.secretValues.filter(Boolean))];
  if (context.secretValues.length > 500 || Buffer.byteLength(JSON.stringify(context.secretValues)) > 1024 * 1024) throw new HTTPException(400, { message: "Combined managed secrets exceed their limit." });
  managedVariablesSchema.parse(context.variables);
  if (Buffer.byteLength(JSON.stringify(context)) > 2 * 1024 * 1024) throw new HTTPException(400, { message: "Combined managed context exceeds 2MB." });
  if (setup.length > 60 || cleanup.length > 60) throw new HTTPException(400, { message: "Managed data has too many combined lifecycle actions." });
  const lease = await tx.runDataLease.create({ data: { workspaceId: run.workspaceId, runId, userId: run.userId, token, expiresAt, privateLocationId: run.privateLocationId, encryptedContext: encodeManagedValue(context), setupActions: encodeManagedValue(setup), cleanupActions: encodeManagedValue(cleanup), ledger: JSON.stringify({ setup: setup.map(() => "pending"), cleanup: cleanup.map(() => "pending") }) } });
  return dataFor(lease);
}
export async function refreshRunDataLease(tx: Prisma.TransactionClient, runId: string, token: string): Promise<boolean> {
  const now = new Date(), expiresAt = new Date(now.getTime() + RUN_DATA_LEASE_MS);
  const changed = await tx.runDataLease.updateMany({ where: { runId, token, status: "active", expiresAt: { gt: now } }, data: { expiresAt } });
  if (changed.count) await tx.testAccount.updateMany({ where: { leaseRunId: runId, leaseToken: token, state: "leased" }, data: { leaseExpiresAt: expiresAt } });
  return !!changed.count;
}
async function ownedLease(tx: Prisma.TransactionClient, runId: string, token: string): Promise<RunDataLease> {
  const now = new Date();
  // Write before reading the ledger so concurrent acknowledgements serialize.
  const changed = await tx.runDataLease.updateMany({ where: { runId, OR: [{ token, status: { in: ["active", "cleanup_pending"] }, expiresAt: { gt: now }, cleanupClaimToken: null }, { cleanupClaimToken: token, status: "cleaning", cleanupClaimExpiresAt: { gt: now } }] }, data: { updatedAt: now } });
  if (!changed.count) throw new HTTPException(409, { message: "Managed data lease was lost." });
  const lease = await tx.runDataLease.findUniqueOrThrow({ where: { runId } });
  if (lease.cleanupClaimToken === token) return tx.runDataLease.update({ where: { id: lease.id }, data: { cleanupClaimExpiresAt: new Date(now.getTime() + 5 * 60_000) } });
  const expiresAt = new Date(now.getTime() + RUN_DATA_LEASE_MS);
  await tx.testAccount.updateMany({ where: { leaseRunId: runId, leaseToken: token }, data: { leaseExpiresAt: expiresAt } });
  return tx.runDataLease.update({ where: { id: lease.id }, data: { expiresAt, ...(lease.status === "cleanup_pending" ? { nextCleanupAt: expiresAt } : {}) } });
}
export async function acknowledgeRunDataAction(tx: Prisma.TransactionClient, runId: string, token: string, phase: "setup" | "cleanup", index: number, result: ManagedDataActionResult): Promise<void> {
  const lease = await ownedLease(tx, runId, token); if (phase === "setup" && lease.status !== "active") throw new HTTPException(409, { message: "Setup cannot continue after cleanup starts." });
  const ledger = ledgerFor(lease); if (!Number.isInteger(index) || index < 0 || index >= ledger[phase].length) throw new HTTPException(400, { message: "Lifecycle action index is invalid." });
  if (ledger[phase][index] === "succeeded") return;
  if (phase === "setup" && ledger.setup.slice(0, index).some((state) => state !== "succeeded")) throw new HTTPException(409, { message: "Setup actions must be acknowledged in order." });
  const context = decodeManagedValue<Context>(lease.encryptedContext);
  const variables = managedVariablesSchema.parse(result.variables); if (Buffer.byteLength(JSON.stringify(variables)) > 1024 * 1024 || result.secretValues.length > 500 || result.secretValues.some((value) => typeof value !== "string" || value.length > 65536) || Buffer.byteLength(JSON.stringify(result.secretValues)) > 1024 * 1024) throw new HTTPException(400, { message: "Lifecycle variables exceed their limit." });
  context.variables = { ...context.variables, ...variables }; context.secretValues = [...new Set([...context.secretValues, ...result.secretValues])];
  if (Buffer.byteLength(JSON.stringify(context)) > 2 * 1024 * 1024) throw new HTTPException(400, { message: "Combined managed context exceeds 2MB." });
  if (context.secretValues.length > 500 || Buffer.byteLength(JSON.stringify(context.secretValues)) > 1024 * 1024) throw new HTTPException(400, { message: "Combined managed secrets exceed their limit." });
  ledger[phase][index] = result.started ? "running" : result.ok ? "succeeded" : "failed";
  await tx.runDataLease.update({ where: { id: lease.id }, data: { ledger: JSON.stringify(ledger), encryptedContext: encodeManagedValue(context), ...(result.error ? { lastError: maskSecrets(result.error, context.secretValues).slice(0, 2000) } : {}) } });
}
export async function requestRunDataCleanup(tx: Prisma.TransactionClient, runId: string, token: string): Promise<void> {
  const changed = await tx.runDataLease.updateMany({ where: { runId, token, status: "active" }, data: { status: "cleanup_pending" } });
  if (changed.count) {
    const lease = await tx.runDataLease.findUniqueOrThrow({ where: { runId } });
    await tx.runDataLease.update({ where: { id: lease.id }, data: { nextCleanupAt: lease.expiresAt } });
    await tx.testAccount.updateMany({ where: { leaseRunId: runId, leaseToken: token }, data: { state: "reset_pending" } });
  }
}
async function finishCleanup(tx: Prisma.TransactionClient, lease: RunDataLease, ok: boolean, error?: string) {
  const context = decodeManagedValue<Context>(lease.encryptedContext), ledger = ledgerFor(lease);
  const complete = ok && ledger.cleanup.every((state) => state === "succeeded");
  const manual = cleanupNeedsManualRetry(lease);
  const nextStatus = complete ? "released" : manual || lease.cleanupAttempts >= 5 ? "failed" : "cleanup_pending";
  await tx.runDataLease.update({ where: { id: lease.id }, data: { status: nextStatus, expiresAt: new Date(), cleanupClaimToken: null, cleanupClaimExpiresAt: null, nextCleanupAt: complete ? null : new Date(Date.now() + Math.min(60_000 * 2 ** lease.cleanupAttempts, 3_600_000)), lastError: complete ? null : manual ? "A non-idempotent cleanup outcome is uncertain. Inspect it before explicitly retrying cleanup." : maskSecrets(error || "Cleanup has incomplete or failed actions.", context.secretValues).slice(0, 2000) } });
  if (complete) for (const accountId of context.accountIds) await tx.testAccount.updateMany({ where: { id: accountId, leaseRunId: lease.runId, leaseToken: lease.token }, data: { state: context.manualResetAccountIds.includes(accountId) ? "reset_pending" : "ready", leaseToken: null, leaseRunId: null, leaseExpiresAt: null } });
  else await tx.testAccount.updateMany({ where: { leaseRunId: lease.runId, leaseToken: lease.token }, data: { state: "reset_pending" } });
  return complete;
}
export async function finishRunDataCleanup(tx: Prisma.TransactionClient, runId: string, token: string, result: { ok: boolean; error?: string }): Promise<boolean> { const lease = await ownedLease(tx, runId, token); return finishCleanup(tx, lease, result.ok, result.error); }
export async function claimRunDataCleanup(client: PrismaClient = prisma, privateLocationId?: string) {
  const now = new Date();
  const where: Prisma.RunDataLeaseWhereInput = {
    status: "cleanup_pending", expiresAt: { lte: now }, privateLocationId: privateLocationId || null,
    cleanupAttempts: { lt: 5 }, OR: [{ nextCleanupAt: null }, { nextCleanupAt: { lte: now } }],
  };
  // Avoid a BEGIN IMMEDIATE on every idle watchdog tick and connector poll.
  // Only the transactional recheck can select a task for execution.
  if (!await client.runDataLease.findFirst({ where, select: { id: true } })) return null;
  const claimToken = randomUUID(), expires = new Date(now.getTime() + 5 * 60_000);
  return client.$transaction(async (tx) => {
    const row = await tx.runDataLease.findFirst({ where, orderBy: { createdAt: "asc" } });
    if (!row) return null;
    if (cleanupNeedsManualRetry(row)) { await tx.runDataLease.updateMany({ where: { id: row.id, status: "cleanup_pending" }, data: { status: "failed", lastError: "A non-idempotent cleanup outcome is uncertain. Inspect it before explicitly retrying cleanup." } }); return null; }
    const changed = await tx.runDataLease.updateMany({ where: { id: row.id, status: "cleanup_pending", cleanupClaimToken: null }, data: { status: "cleaning", cleanupClaimToken: claimToken, cleanupClaimExpiresAt: expires, cleanupAttempts: { increment: 1 } } });
    if (!changed.count) return null;
    const lease = await tx.runDataLease.findUniqueOrThrow({ where: { id: row.id } }); const context = decodeManagedValue<Context>(lease.encryptedContext);
    return { id: lease.id, runId: lease.runId, claimToken, data: dataFor(lease, claimToken), targetUrl: context.targetUrl };
  });
}
export async function completeRunDataCleanup(tx: Prisma.TransactionClient, id: string, claimToken: string, result: { ok: boolean; error?: string }): Promise<boolean> { const row = await tx.runDataLease.findFirst({ where: { id, cleanupClaimToken: claimToken, status: "cleaning", cleanupClaimExpiresAt: { gt: new Date() } } }); if (!row) return false; const lease = await ownedLease(tx, row.runId, claimToken); return finishCleanup(tx, lease, result.ok, result.error); }
export async function recoverRunDataLeases(client: PrismaClient = prisma, now = new Date()): Promise<number> {
  const rows = await client.runDataLease.findMany({ where: { OR: [{ status: "active", expiresAt: { lte: now } }, { status: "cleaning", cleanupClaimExpiresAt: { lte: now } }] }, take: 100 });
  let count = 0;
  for (const row of rows) count += await client.$transaction(async (tx) => {
    const changed = await tx.runDataLease.updateMany({ where: { id: row.id, status: row.status, ...(row.status === "active" ? { expiresAt: { lte: now } } : { cleanupClaimToken: row.cleanupClaimToken, cleanupClaimExpiresAt: { lte: now } }) }, data: { status: row.cleanupAttempts >= 5 || cleanupNeedsManualRetry(row) ? "failed" : "cleanup_pending", cleanupClaimToken: null, cleanupClaimExpiresAt: null, nextCleanupAt: now, lastError: "Worker lease expired; cleanup is required before account reuse." } });
    if (changed.count) await tx.testAccount.updateMany({ where: { leaseRunId: row.runId, leaseToken: row.token }, data: { state: "reset_pending" } });
    return changed.count;
  }); return count;
}
