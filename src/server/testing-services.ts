import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { performance } from "node:perf_hooks";
import type { LabRecord } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import Ajv from "ajv";
import { prisma } from "./db";
import { appendLabEvent, createLabRecord, getLabRecord, listLabRecords, serializeLabRecord, updateLabRecord } from "./lab-records";
import { decryptSecret, encryptSecret } from "./secret-crypto";
import { isPublicAddress } from "./outbound-http";
import { jsonPathValue, redactApiEvidence, validateApiStep } from "../lib/runner/api-steps";
import type { ApiRequestDefinition } from "../lib/runner/types";
import type { ContractChange, ContractDiff, InboxWaitInput, InboxWaitResult, LoadReport, StoryEntry } from "../lib/testing-services";
import { writeStepScreenshot, readStoredImage, deleteStoredImage } from "./screenshot-storage";
import { diffPngs } from "./visual-diff";

export const SERVICE_KINDS = {
  inbox: "service-inbox", message: "service-message", preview: "service-preview", contract: "service-contract",
  contractCheck: "service-contract-check", contractFamily: "service-contract-family", load: "service-load", loadRun: "service-load-run",
  components: "service-components", componentRun: "service-component-run", componentBaseline: "service-component-baseline",
} as const;
const jobKinds = new Set<string>([SERVICE_KINDS.contractCheck, SERVICE_KINDS.loadRun, SERVICE_KINDS.componentRun]);
const nameSchema = z.string().trim().min(1).max(150);
const headersSchema = z.record(z.string(), z.string().max(4096)).refine((headers) => Object.keys(headers).length <= 30, "At most 30 headers are supported.");
const urlSchema = z.string().url().max(4096);
const stringsSchema = z.record(z.string().regex(/^[A-Za-z][\w.-]{0,63}$/), z.string().max(8192)).refine((values) => Object.keys(values).length <= 50, "At most 50 variables are supported.");
export const inboxSchema = z.object({ name: nameSchema, runId: z.string().min(1).optional(), ttlMinutes: z.number().int().min(1).max(10080).default(60), totpSecret: z.string().trim().regex(/^[A-Z2-7]{16,128}$/i).optional() }).strict();
export const messageSchema = z.object({ channel: z.enum(["email", "sms", "webhook"]), from: z.string().max(500).optional(), to: z.string().max(500).optional(), subject: z.string().max(1000).optional(), text: z.string().max(32768).default(""), payload: z.unknown().optional() }).strict();
export const waitSchema = z.object({ runId: z.string().optional(), channel: z.enum(["email", "sms", "webhook"]).optional(), contains: z.string().max(500).optional(), timeoutMs: z.number().int().min(0).max(30000).default(5000), extract: z.object({ kind: z.enum(["otp", "url", "json"]), path: z.string().max(512).optional() }).strict().optional() }).strict();
const adapterSchema = z.object({ url: urlSchema, method: z.enum(["POST", "DELETE", "PUT"]).default("POST"), headers: headersSchema.default({}), body: z.string().max(32768).default("{}") }).strict();
export const previewSchema = z.object({ name: nameSchema, ttlMinutes: z.number().int().min(1).max(10080).default(60), provision: adapterSchema, cleanup: adapterSchema, readinessPath: z.string().max(1000).default("/"), seed: adapterSchema.optional(), variables: stringsSchema.default({}) }).strict();
export const contractSchema = z.object({ name: nameSchema, service: nameSchema, consumer: z.string().trim().max(150).default(""), versionLabel: nameSchema, document: z.record(z.string(), z.unknown()) }).strict();
export const verifyContractSchema = z.object({ providerBaseUrl: urlSchema, variables: stringsSchema.default({}), headers: headersSchema.default({}), allowWrites: z.boolean().default(false), baselineId: z.string().optional() }).strict();
export const loadSchema = z.object({ name: nameSchema, url: urlSchema, method: z.enum(["GET", "POST", "PUT", "DELETE", "HEAD"]).default("GET"), headers: headersSchema.default({}), body: z.string().max(32768).optional(), profile: z.enum(["load", "spike", "soak"]).default("load"), durationSeconds: z.number().int().min(1).max(3600).default(5), concurrency: z.number().int().min(1).max(10).default(2), ratePerSecond: z.number().int().min(1).max(25).default(5), maxRequests: z.number().int().min(1).max(5000).default(100), timeoutMs: z.number().int().min(100).max(5000).default(2000), p95Ms: z.number().min(1).max(60000).default(1000), maxErrorRate: z.number().min(0).max(1).default(0) }).strict();
const componentAction = z.discriminatedUnion("type", [z.object({ type: z.literal("click"), selector: z.string().min(1).max(500) }).strict(), z.object({ type: z.literal("fill"), selector: z.string().min(1).max(500), value: z.string().max(2000) }).strict(), z.object({ type: z.literal("check"), selector: z.string().min(1).max(500), checked: z.boolean().default(true) }).strict()]);
export const componentSchema = z.object({ name: nameSchema, baseUrl: urlSchema, assetOrigins: z.array(urlSchema).max(8).default([]), width: z.number().int().min(240).max(1920).default(1280), height: z.number().int().min(240).max(1080).default(720), checks: z.array(z.object({ selector: z.string().min(1).max(500), text: z.string().max(1000).optional() }).strict()).max(10).default([]), interactions: z.array(componentAction).max(20).default([]), accessibility: z.boolean().default(true), visualThresholdPercent: z.number().min(0).max(100).default(.1) }).strict();
type InboxConfig = z.infer<typeof inboxSchema>;
type Message = z.infer<typeof messageSchema>;
type PreviewConfig = z.infer<typeof previewSchema>;
type ContractConfig = z.infer<typeof contractSchema>;
type LoadConfig = z.infer<typeof loadSchema>;
type ComponentConfig = z.infer<typeof componentSchema>;
type Json = Record<string, unknown>;
type JournalEntry = { phase: string; state: "started" | "succeeded" | "failed"; at: string; detail?: string };
type State = { encryptedConfig?: string; operationId?: string; journal?: JournalEntry[]; result?: unknown; error?: string; attempts?: number; resourceId?: string; previewUrl?: string; encryptedVariables?: string; [key: string]: unknown };
const controllers = new Map<string, AbortController>();
const privateAllowed = () => process.env.ALLOW_PRIVATE_TESTING_SERVICES === "1";
const decode = <T = State>(record: LabRecord): T => JSON.parse(record.data) as T;
const seal = (value: unknown) => encryptSecret(JSON.stringify(value));
const unseal = <T>(record: LabRecord): T => JSON.parse(decryptSecret(decode(record).encryptedConfig!)) as T;
const boundedJson = (value: unknown, maximum = 128 * 1024) => { if (Buffer.byteLength(JSON.stringify(value) || "") > maximum) throw new HTTPException(400, { message: "The supplied data exceeds its size limit." }); };
function safeError(error: unknown, secrets: string[] = []) { return redactApiEvidence(error instanceof Error ? error.message : "The operation could not complete.", secrets).slice(0, 1000); }
function validateServiceUrlShape(value: string) { let url: URL; try { url = new URL(value); } catch { throw new HTTPException(400, { message: "Use a valid absolute HTTP(S) URL." }); } if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash || [...url.searchParams.keys()].some((key) => /password|secret|token|authorization|credential|api.?key|signature/i.test(key))) throw new HTTPException(400, { message: "Use HTTP(S) without URL credentials, secret query parameters or a fragment. Store credentials in encrypted headers." }); return url; }
function template(value: string, variables: Record<string, string>) { const result = value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key: string) => { if (!Object.hasOwn(variables, key)) throw new Error(`Missing adapter variable ${key}.`); return variables[key]; }); return result; }
async function pause(ms: number, signal?: AbortSignal) { signal?.throwIfAborted(); if (ms <= 0) return; await new Promise<void>((resolve, reject) => { const done = () => { signal?.removeEventListener("abort", aborted); resolve(); }; const timer = setTimeout(done, ms); const aborted = () => { clearTimeout(timer); signal?.removeEventListener("abort", aborted); reject(signal?.reason || new Error("Cancelled.")); }; signal?.addEventListener("abort", aborted, { once: true }); }); }

/** Every connection is pinned to a validated DNS result, including redirects and browser subresources. */
export async function testingServiceRequest(input: { url: string; method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; maxBytes?: number; signal?: AbortSignal }) {
  const deadline = Date.now() + Math.min(10000, Math.max(100, input.timeoutMs || 5000)); const first = new URL(input.url); let target = first;
  for (let redirects = 0; redirects <= 3; redirects++) {
    if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || target.hash) throw new Error("Targets must use HTTP(S) without URL credentials or fragments.");
    if ([...target.searchParams.keys()].some((key) => /password|secret|token|authorization|credential|api.?key|signature/i.test(key))) throw new Error("Place target credentials in encrypted headers, not URL query parameters.");
    const hostname = target.hostname.replace(/^\[|\]$/g, ""); const family = isIP(hostname);
    let dnsTimer: ReturnType<typeof setTimeout> | undefined;
    const addresses = await Promise.race([family ? Promise.resolve([{ address: hostname, family }]) : lookup(hostname, { all: true, verbatim: true }), new Promise<never>((_, reject) => { dnsTimer = setTimeout(() => reject(new Error("Target DNS timed out.")), Math.max(1, deadline - Date.now())); })]).finally(() => { if (dnsTimer) clearTimeout(dnsTimer); });
    if (!addresses.length || !privateAllowed() && addresses.some((entry) => !isPublicAddress(entry.address) || /^(?:::ffff:|64:ff9b:|2002:|2001:(?:0:|:))/i.test(entry.address))) throw new Error("Private or reserved targets are blocked. Use an explicitly configured local testing deployment.");
    const headers = { ...input.headers }; for (const [key, value] of Object.entries(headers)) if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(key) || /^(host|connection|proxy-.+|transfer-encoding|content-length|upgrade|accept-encoding)$/i.test(key) || /[\r\n]/.test(value)) throw new Error("Unsupported request header.");
    input.signal?.throwIfAborted();
    const response = await new Promise<{ status: number; headers: Record<string, string>; body: Buffer; url: string }>((resolve, reject) => {
      const transport = target.protocol === "https:" ? https : http; const remaining = Math.max(1, deadline - Date.now());
      const request = transport.request({ hostname: addresses[0].address, family: addresses[0].family, servername: hostname, port: target.port || undefined, path: target.pathname + target.search, method: input.method || "GET", headers: { ...headers, Host: target.host, "Accept-Encoding": "identity", ...(input.body === undefined ? {} : { "Content-Length": String(Buffer.byteLength(input.body)) }) }, signal: input.signal }, (incoming) => {
        const buffers: Buffer[] = []; let size = 0;
        incoming.on("data", (chunk: Buffer) => { size += chunk.length; if (size > (input.maxBytes || 1024 * 1024)) { incoming.destroy(new Error("Response exceeds the supported size.")); return; } buffers.push(chunk); });
        incoming.on("error", reject); incoming.on("end", () => resolve({ status: incoming.statusCode || 0, headers: Object.fromEntries(Object.entries(incoming.headers).filter((entry) => entry[1] !== undefined).map(([key, value]) => [key, Array.isArray(value) ? value.join(", ") : String(value)])), body: Buffer.concat(buffers), url: target.toString() }));
      });
      const timer = setTimeout(() => request.destroy(new Error("Target request timed out.")), remaining); request.once("close", () => clearTimeout(timer)); request.on("error", reject); request.end(input.body);
    });
    if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.location) return response;
    if (!["GET", "HEAD", "OPTIONS"].includes(input.method || "GET")) throw new Error("Mutating service adapters must not redirect. Reconcile uncertain effects using PREVIEW_ID.");
    const next = new URL(response.headers.location, target); if (next.origin !== first.origin) throw new Error("Cross-origin redirects are blocked."); if (redirects === 3) throw new Error("Too many target redirects."); target = next;
  }
  throw new Error("Target request did not complete.");
}

function publicConfig(record: LabRecord) {
  const state = decode(record); const value = serializeLabRecord(record); const { encryptedConfig: _config, encryptedVariables: _variables, ...visible } = state;
  if (record.kind === SERVICE_KINDS.message) { const { encryptedMessage: _message, ...metadata } = visible; return { ...value, data: metadata }; }
  const config = state.encryptedConfig ? unseal<Json>(record) : {};
  const clean = { ...config }; for (const key of ["headers", "totpSecret", "receiverSecret", "variables", "provision", "cleanup", "seed", "body", "document"]) delete clean[key];
  if (record.kind === SERVICE_KINDS.inbox) clean.hasTotp = Boolean(config.totpSecret);
  if (Array.isArray(config.interactions)) clean.interactions = config.interactions.map((value) => { const action = object(value); return action.type === "fill" ? { type: action.type, selector: action.selector, hasValue: true } : action; });
  if (record.kind === SERVICE_KINDS.preview) for (const key of ["provision", "cleanup", "seed"]) { const adapter = config[key] as Json | undefined; if (adapter) clean[key] = { url: adapter.url, method: adapter.method }; }
  return { ...value, data: { ...clean, ...visible } };
}
export async function servicesOverview(workspaceId: string) {
  const entries = await Promise.all(Object.entries({ inboxes: SERVICE_KINDS.inbox, previews: SERVICE_KINDS.preview, contracts: SERVICE_KINDS.contract, contractChecks: SERVICE_KINDS.contractCheck, loadTests: SERVICE_KINDS.load, loadRuns: SERVICE_KINDS.loadRun, components: SERVICE_KINDS.components, componentRuns: SERVICE_KINDS.componentRun }).map(async ([key, kind]) => [key, (await listLabRecords(workspaceId, kind, { take: 40 })).map(publicConfig)])); return Object.fromEntries(entries);
}
export async function serviceJob(workspaceId: string, id: string) { const record = await prisma.labRecord.findFirst({ where: { id, workspaceId, kind: { in: [...jobKinds] } } }); if (!record) throw new HTTPException(404, { message: "Service job not found." }); return publicConfig(record); }
async function event(record: LabRecord, kind: string, data: unknown, authorId?: string) { await appendLabEvent({ workspaceId: record.workspaceId, recordId: record.id, kind, data, authorId }); }
async function mutate(record: LabRecord, state: State, status = record.status, expiresAt = record.expiresAt) { return updateLabRecord(record.workspaceId, record.kind, record.id, record.version, { data: state, status, expiresAt }); }
async function validateRun(workspaceId: string, runId?: string) { if (!runId) return null; const run = await prisma.run.findFirst({ where: { id: runId, workspaceId }, select: { id: true, createdAt: true } }); if (!run) throw new HTTPException(404, { message: "Run not found in this workspace." }); return run; }

export async function createServiceInbox(workspaceId: string, actorId: string, raw: unknown) {
  const config = inboxSchema.parse(raw); await validateRun(workspaceId, config.runId); const receiverSecret = randomBytes(32).toString("hex");
  const record = await createLabRecord({ workspaceId, kind: SERVICE_KINDS.inbox, name: config.name, status: "open", createdById: actorId, expiresAt: new Date(Date.now() + config.ttlMinutes * 60000), data: { encryptedConfig: seal({ ...config, receiverSecret }), runId: config.runId || null, providerStatus: "adapter_required", channels: ["email", "sms", "webhook"] } });
  return { inbox: publicConfig(record), receiverSecret, receiverPath: `/api/testing-services/receive/${record.id}` };
}
export async function rotateServiceInbox(workspaceId: string, id: string) { const current = await getLabRecord(workspaceId, SERVICE_KINDS.inbox, id); const receiverSecret = randomBytes(32).toString("hex"); const config = unseal<InboxConfig & { receiverSecret: string }>(current); const changed = await mutate(current, { ...decode(current), encryptedConfig: seal({ ...config, receiverSecret }) }); return { inbox: publicConfig(changed), receiverSecret }; }
export async function closeServiceInbox(workspaceId: string, id: string) { const current = await getLabRecord(workspaceId, SERVICE_KINDS.inbox, id); return publicConfig(await mutate(current, decode(current), "closed", new Date())); }
async function storeMessage(inbox: LabRecord, deliveryId: string, raw: unknown) {
  if (inbox.status !== "open" || inbox.expiresAt && inbox.expiresAt <= new Date()) throw new HTTPException(410, { message: "Inbox is closed or expired." });
  const message = messageSchema.parse(raw); boundedJson(message, 64 * 1024); const digest = createHash("sha256").update(JSON.stringify(message)).digest("hex"); const id = `msg_${createHash("sha256").update(`${inbox.id}:${deliveryId}`).digest("hex")}`;
  const existing = await prisma.labRecord.findUnique({ where: { id } }); if (existing) { if (decode(existing).payloadHash !== digest) throw new HTTPException(409, { message: "Delivery identifier was already used with different content." }); return { id, duplicate: true }; }
  try { await prisma.labRecord.create({ data: { id, workspaceId: inbox.workspaceId, parentId: inbox.id, kind: SERVICE_KINDS.message, name: `Received ${message.channel}`, status: "received", expiresAt: inbox.expiresAt, data: JSON.stringify({ inboxId: inbox.id, runId: decode(inbox).runId, channel: message.channel, receivedAt: new Date().toISOString(), deliveryId, payloadHash: digest, encryptedMessage: seal(message) }) } }); }
  catch (error) { if ((error as { code?: string }).code === "P2002") { const raced = await prisma.labRecord.findUniqueOrThrow({ where: { id } }); if (decode(raced).payloadHash !== digest) throw new HTTPException(409, { message: "Delivery identifier conflicts with an earlier delivery." }); return { id, duplicate: true }; } throw error; }
  return { id, duplicate: false };
}
export async function receiveServiceMessage(id: string, timestamp: string, deliveryId: string, signature: string, body: string) {
  if (Buffer.byteLength(body) > 64 * 1024 || !/^\d{10,13}$/.test(timestamp) || !/^[\w.-]{1,150}$/.test(deliveryId) || !/^[a-f0-9]{64}$/i.test(signature)) throw new HTTPException(400, { message: "Invalid receiver envelope." });
  const millis = timestamp.length === 10 ? Number(timestamp) * 1000 : Number(timestamp); if (Math.abs(Date.now() - millis) > 300000) throw new HTTPException(401, { message: "Receiver timestamp is outside its five-minute window." });
  const inbox = await prisma.labRecord.findFirst({ where: { id, kind: SERVICE_KINDS.inbox } }); if (!inbox) throw new HTTPException(404, { message: "Inbox not found." });
  const secret = unseal<InboxConfig & { receiverSecret: string }>(inbox).receiverSecret; const expected = createHmac("sha256", secret).update(`${timestamp}.${deliveryId}.${body}`).digest(); const supplied = Buffer.from(signature, "hex"); if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) throw new HTTPException(401, { message: "Receiver signature is invalid." });
  let message: unknown; try { message = JSON.parse(body); } catch { throw new HTTPException(400, { message: "Receiver body must be JSON." }); } return storeMessage(inbox, deliveryId, message);
}
export async function deliverLocalServiceMessage(workspaceId: string, id: string, message: unknown) { return storeMessage(await getLabRecord(workspaceId, SERVICE_KINDS.inbox, id), `local-${randomUUID()}`, message); }
export async function serviceMessages(workspaceId: string, id: string) { await getLabRecord(workspaceId, SERVICE_KINDS.inbox, id); return (await listLabRecords(workspaceId, SERVICE_KINDS.message, { parentId: id, take: 100 })).map(publicConfig); }
export async function waitForInboxMessage(workspaceId: string, inboxId: string, raw: InboxWaitInput, signal?: AbortSignal): Promise<InboxWaitResult> {
  const input = waitSchema.parse(raw); const run = await validateRun(workspaceId, input.runId); const inbox = await getLabRecord(workspaceId, SERVICE_KINDS.inbox, inboxId); const boundRun = decode(inbox).runId; if (boundRun && boundRun !== input.runId) throw new HTTPException(403, { message: "This inbox is bound to a different run." }); const deadline = Date.now() + input.timeoutMs;
  do {
    signal?.throwIfAborted(); const current = await getLabRecord(workspaceId, SERVICE_KINDS.inbox, inboxId); if (current.status !== "open" || current.expiresAt && current.expiresAt <= new Date()) throw new HTTPException(410, { message: "Inbox is closed or expired." });
    const messages = await listLabRecords(workspaceId, SERVICE_KINDS.message, { parentId: inboxId, take: 100 });
    for (const row of messages) { if (run && row.createdAt < run.createdAt) continue; const state = decode(row); if (input.channel && state.channel !== input.channel) continue; const message = JSON.parse(decryptSecret(state.encryptedMessage as string)) as Message; const text = [message.subject, message.text, message.payload === undefined ? "" : JSON.stringify(message.payload)].filter(Boolean).join("\n"); if (input.contains && !text.includes(input.contains)) continue;
      let value: string | undefined; if (input.extract?.kind === "otp") value = text.match(/(?:^|\D)(\d{6})(?!\d)/)?.[1]; else if (input.extract?.kind === "url") value = text.match(/https?:\/\/[^\s<>"']+/)?.[0]; else if (input.extract?.kind === "json") { const extracted = jsonPathValue(message.payload, input.extract.path || "$"); if (extracted !== undefined) value = typeof extracted === "string" ? extracted : JSON.stringify(extracted); }
      if (input.extract && value === undefined) continue; return { messageId: row.id, channel: message.channel, receivedAt: state.receivedAt as string, ...(value === undefined ? {} : { value }), secretValues: value ? [value] : [] };
    }
    if (Date.now() >= deadline) break; await pause(Math.min(200, deadline - Date.now()), signal);
  } while (Date.now() <= deadline);
  throw new HTTPException(408, { message: "No matching test message arrived before the wait expired." });
}
export async function generateInboxTotp(workspaceId: string, inboxId: string, input: { at?: number; runId?: string } = {}) {
  const inbox = await getLabRecord(workspaceId, SERVICE_KINDS.inbox, inboxId); if (decode(inbox).runId && decode(inbox).runId !== input.runId) throw new HTTPException(403, { message: "This inbox is bound to a different run." }); if (inbox.status !== "open" || inbox.expiresAt && inbox.expiresAt <= new Date()) throw new HTTPException(410, { message: "Inbox is closed or expired." }); const secret = unseal<InboxConfig>(inbox).totpSecret; if (!secret) throw new HTTPException(400, { message: "This inbox has no configured TOTP seed." });
  const at = input.at ?? Date.now(); if (!Number.isSafeInteger(at) || at < 0) throw new HTTPException(400, { message: "Invalid TOTP time." }); let bits = ""; for (const char of secret.toUpperCase()) bits += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char).toString(2).padStart(5, "0"); const bytes = Buffer.from(bits.match(/.{8}/g)?.map((byte) => parseInt(byte, 2)) || []); const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000))); const digest = createHmac("sha1", bytes).update(counter).digest(); const offset = digest[digest.length - 1] & 15; const code = ((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).toString().padStart(6, "0"); return { value: code, expiresAt: new Date((Math.floor(at / 30000) + 1) * 30000).toISOString(), secretValues: [secret, code] };
}

function configSecrets(value: unknown, key = ""): string[] {
  if (!value || typeof value !== "object") return [];
  const result: string[] = [];
  if (object(value).type === "fill" && typeof object(value).value === "string") result.push(object(value).value as string);
  for (const [name, child] of Object.entries(value)) {
    if (typeof child === "string" && (/password|secret|token|authorization|cookie|credential|api.?key/i.test(name) || key === "headers" || key === "variables")) result.push(child, child.replace(/^Bearer\s+/i, ""));
    else if (child && typeof child === "object") result.push(...configSecrets(child, name));
  }
  return [...new Set(result)].filter(Boolean);
}
async function startJob(parent: LabRecord, kind: string, actorId: string, config: unknown, execute: (job: LabRecord, signal: AbortSignal) => Promise<{ status: string; result: unknown }>, executionBudgetMs = 150000) {
  boundedJson(config, 512 * 1024);
  const operationId = randomUUID();
  const job = await prisma.$transaction(async (tx) => {
    const active = await tx.labRecord.count({ where: { workspaceId: parent.workspaceId, kind: { in: [...jobKinds] }, status: "running", expiresAt: { gt: new Date() } } });
    if (active >= 2) throw new HTTPException(409, { message: "Two service jobs are already active in this workspace. Wait or cancel one first." });
    return tx.labRecord.create({ data: { workspaceId: parent.workspaceId, kind, parentId: parent.id, name: `${parent.name} · ${new Date().toISOString()}`, status: "running", createdById: actorId, expiresAt: new Date(Date.now() + 45000), data: JSON.stringify({ encryptedConfig: seal(config), operationId, startedAt: new Date().toISOString() }) } });
  });
  const controller = new AbortController(); controllers.set(job.id, controller);
  const executionDeadline = setTimeout(() => controller.abort(new Error("Service job exceeded its execution budget.")), executionBudgetMs); executionDeadline.unref();
  let heartbeatWork = Promise.resolve();
  const heartbeat = setInterval(() => { heartbeatWork = heartbeatWork.then(async () => { const changed = await prisma.labRecord.updateMany({ where: { id: job.id, workspaceId: parent.workspaceId, kind, status: "running", expiresAt: { gt: new Date() } }, data: { expiresAt: new Date(Date.now() + 45000), version: { increment: 1 } } }); if (!changed.count) controller.abort(new Error("Service job lease was lost.")); }).catch(() => controller.abort(new Error("Service job lease could not be renewed."))); }, 10000); heartbeat.unref();
  const monitor = setInterval(() => { void prisma.labRecord.findFirst({ where: { id: job.id, workspaceId: parent.workspaceId } }).then((row) => { if (!row || row.status !== "running" || decode(row).operationId !== operationId || decode(row).cancelRequested === true) controller.abort(new Error("Service job cancelled or its claim was lost.")); }).catch(() => controller.abort(new Error("Service job ownership could not be verified."))); }, 1000);
  monitor.unref();
  void (async () => {
    let outcome: { status: string; result: unknown };
    try { outcome = await execute(job, controller.signal); }
    catch (error) { outcome = { status: controller.signal.aborted ? String(controller.signal.reason).includes("execution budget") ? "timed_out" : "cancelled" : "failed", result: { error: safeError(error, configSecrets(config)) } }; }
    finally { clearInterval(monitor); clearInterval(heartbeat); clearTimeout(executionDeadline); await heartbeatWork; controllers.delete(job.id); }
    const current = await prisma.labRecord.findFirst({ where: { id: job.id, workspaceId: parent.workspaceId, status: "running" } });
    if (!current || decode(current).operationId !== operationId) return;
    const finished = await mutate(current, { ...decode(current), result: outcome.result, finishedAt: new Date().toISOString() }, outcome.status, null);
    await event(finished, "service.finished", { status: outcome.status, result: outcome.result }, actorId);
  })().catch((error) => { console.error("[testing-services] Unable to persist job completion:", safeError(error, configSecrets(config))); });
  return publicConfig(job);
}
export async function cancelServiceJob(workspaceId: string, id: string) {
  const record = await prisma.labRecord.findFirst({ where: { id, workspaceId, kind: { in: [...jobKinds] } } }); if (!record) throw new HTTPException(404, { message: "Service job not found." }); if (record.status !== "running") return publicConfig(record);
  const changed = await mutate(record, { ...decode(record), cancelRequested: true }); controllers.get(id)?.abort(new Error("Service job cancelled by a workspace operator.")); return publicConfig(changed);
}

export async function createPreviewEnvironment(workspaceId: string, actorId: string, raw: unknown) {
  const config = previewSchema.parse(raw); boundedJson(config); for (const adapter of [config.provision, config.cleanup, config.seed].filter(Boolean)) { validateServiceUrlShape(adapter!.url); validateApiStep({ action: "api", api: { method: adapter!.method, url: adapter!.url, headers: adapter!.headers, body: adapter!.body } }); }
  if (/^https?:\/\//i.test(config.readinessPath)) throw new HTTPException(400, { message: "Readiness path must be relative to the provisioned environment." });
  return publicConfig(await createLabRecord({ workspaceId, kind: SERVICE_KINDS.preview, name: config.name, status: "configured", createdById: actorId, data: { encryptedConfig: seal(config), journal: [] } }));
}
async function previewAdapter(config: z.infer<typeof adapterSchema>, variables: Record<string, string>, phase: string, signal?: AbortSignal) {
  const headers = Object.fromEntries(Object.entries(config.headers).map(([key, value]) => [key, template(value, variables)]));
  return testingServiceRequest({ url: template(config.url, variables), method: config.method, headers: { "Content-Type": "application/json", "Idempotency-Key": `${variables.PREVIEW_ID}:${phase}`, ...headers }, ...(config.method === "DELETE" && !config.body ? {} : { body: template(config.body, variables) }), timeoutMs: 8000, signal });
}
function successful(status: number) { return status >= 200 && status < 300; }
export async function provisionPreviewEnvironment(workspaceId: string, actorId: string, id: string) {
  let record = await getLabRecord(workspaceId, SERVICE_KINDS.preview, id); if (record.status !== "configured") throw new HTTPException(409, { message: "Only a configured environment can be provisioned. Create a new instance after cleanup." });
  const config = unseal<PreviewConfig>(record); const operationId = randomUUID(); record = await mutate(record, { ...decode(record), operationId, journal: [{ phase: "provision", state: "started", at: new Date().toISOString() }] }, "provisioning", new Date(Date.now() + 120000));
  const starting = record;
  void (async () => {
    const variables: Record<string, string> = { ...config.variables, PREVIEW_ID: record.id }; const secrets = configSecrets(config);
    try {
      const provisioned = await previewAdapter(config.provision, variables, "provision"); if (!successful(provisioned.status)) throw new Error(`Provision adapter returned HTTP ${provisioned.status}.`);
      let result: { url?: unknown; resourceId?: unknown; variables?: unknown }; try { result = JSON.parse(provisioned.body.toString("utf8")); } catch { throw new Error("Provision adapter must return JSON with a public HTTP(S) url."); }
      if (typeof result.url !== "string" || result.url.length > 4096) throw new Error("Provision adapter omitted a supported environment url."); const url = new URL(result.url); if (url.search || url.hash || url.username || url.password || !["http:", "https:"].includes(url.protocol)) throw new Error("Environment URL must be HTTP(S) without credentials, query parameters or a fragment.");
      if (result.resourceId !== undefined && (typeof result.resourceId !== "string" || !result.resourceId || result.resourceId.length > 500)) throw new Error("Provision resourceId must be a nonempty string up to500 characters.");
      variables.PREVIEW_URL = url.toString(); variables.RESOURCE_ID = typeof result.resourceId === "string" ? result.resourceId : record.id;
      if (result.variables) { const returned = stringsSchema.parse(result.variables); if (["PREVIEW_ID", "PREVIEW_URL", "RESOURCE_ID"].some((key) => Object.hasOwn(returned, key))) throw new Error("Provision variables cannot override reserved environment identifiers."); Object.assign(variables, returned); secrets.push(...Object.values(returned)); }
      record = await mutate(record, { ...decode(record), previewUrl: url.toString(), resourceId: variables.RESOURCE_ID, encryptedVariables: seal(variables), journal: [...(decode(record).journal || []), { phase: "provision", state: "succeeded", at: new Date().toISOString() }, { phase: "readiness", state: "started", at: new Date().toISOString() }] }, "provisioning");
      let ready = false; const readiness = new URL(config.readinessPath, url); if (readiness.origin !== url.origin) throw new Error("Readiness must stay on the provisioned environment origin.");
      for (let attempt = 0; attempt < 5; attempt++) { try { const response = await testingServiceRequest({ url: readiness.toString(), timeoutMs: 2000 }); if (successful(response.status)) { ready = true; break; } } catch { /* A new environment may still be starting. */ } await pause(250); }
      if (!ready) throw new Error("The provisioned environment did not become ready.");
      record = await mutate(record, { ...decode(record), journal: [...(decode(record).journal || []), { phase: "readiness", state: "succeeded", at: new Date().toISOString() }] }, "provisioning");
      if (config.seed) {
        record = await mutate(record, { ...decode(record), journal: [...(decode(record).journal || []), { phase: "seed", state: "started", at: new Date().toISOString() }] });
        const seeded = await previewAdapter(config.seed, variables, "seed"); if (!successful(seeded.status)) throw new Error(`Seed adapter returned HTTP ${seeded.status}.`);
        record = await mutate(record, { ...decode(record), journal: [...(decode(record).journal || []), { phase: "seed", state: "succeeded", at: new Date().toISOString() }] });
      }
      record = await mutate(record, { ...decode(record), operationId: undefined, readyAt: new Date().toISOString() }, "ready", new Date(Date.now() + config.ttlMinutes * 60000)); await event(record, "preview.ready", { previewUrl: decode(record).previewUrl }, actorId);
    } catch (error) {
      const latest = await getLabRecord(workspaceId, SERVICE_KINDS.preview, starting.id); if (decode(latest).operationId !== operationId) return;
      await mutate(latest, { ...decode(latest), error: safeError(error, secrets), journal: [...(decode(latest).journal || []), { phase: "provisioning", state: "failed", at: new Date().toISOString(), detail: safeError(error, secrets) }] }, "cleanup_pending", new Date());
    }
  })().catch((error) => console.error("[testing-services] Preview persistence failed:", safeError(error, configSecrets(config))));
  return publicConfig(record);
}
export async function cleanupPreviewEnvironment(workspaceId: string, id: string, explicit = false) {
  let record = await getLabRecord(workspaceId, SERVICE_KINDS.preview, id); if (record.status === "cleaned") return publicConfig(record); if (!["ready", "cleanup_pending", "cleanup_failed"].includes(record.status)) throw new HTTPException(409, { message: "This environment is not ready for cleanup." });
  const state = decode(record); if (!explicit && (state.attempts || 0) >= 5) return publicConfig(record);
  const config = unseal<PreviewConfig>(record); const variables = state.encryptedVariables ? JSON.parse(decryptSecret(state.encryptedVariables)) as Record<string, string> : { ...config.variables, PREVIEW_ID: record.id, RESOURCE_ID: record.id, PREVIEW_URL: "" }; const attempt = (state.attempts || 0) + 1;
  record = await mutate(record, { ...state, operationId: randomUUID(), attempts: attempt, journal: [...(state.journal || []), { phase: "cleanup", state: "started", at: new Date().toISOString() }] }, "cleaning", new Date(Date.now() + 30000));
  try { const response = await previewAdapter(config.cleanup, variables, "cleanup"); if (!successful(response.status) && response.status !== 404 && response.status !== 410) throw new Error(`Cleanup adapter returned HTTP ${response.status}.`); record = await mutate(record, { ...decode(record), error: undefined, operationId: undefined, journal: [...(decode(record).journal || []), { phase: "cleanup", state: "succeeded", at: new Date().toISOString() }] }, "cleaned", null); await event(record, "preview.cleaned", { attempts: attempt }); }
  catch (error) { record = await mutate(record, { ...decode(record), error: safeError(error, [...configSecrets(config), ...Object.values(variables)]), journal: [...(decode(record).journal || []), { phase: "cleanup", state: "failed", at: new Date().toISOString() }] }, "cleanup_failed", new Date(Date.now() + Math.min(300000, 1000 * 2 ** attempt))); }
  return publicConfig(record);
}

function object(value: unknown): Json { return value && typeof value === "object" && !Array.isArray(value) ? value as Json : {}; }
const methods = ["get", "post", "put", "patch", "delete", "head", "options"] as const;
function operations(document: Json) { const result: Array<{ key: string; path: string; method: string; operation: Json; pathItem: Json }> = []; for (const [path, item] of Object.entries(object(document.paths))) for (const method of methods) { const operation = object(object(item)[method]); if (Object.keys(operation).length) result.push({ key: `${method.toUpperCase()} ${path}`, path, method: method.toUpperCase(), operation, pathItem: object(item) }); } return result; }
function validateContract(document: Json) { boundedJson(document, 256 * 1024); if (!(typeof document.openapi === "string" && document.openapi.startsWith("3."))) throw new HTTPException(400, { message: "Use an OpenAPI 3.x JSON document." }); if (!operations(document).length || operations(document).length > 100) throw new HTTPException(400, { message: "Contracts need between 1 and 100 HTTP operations." }); const raw = JSON.stringify(document); if (/"\$ref"\s*:\s*"(?!#\/)/.test(raw)) throw new HTTPException(400, { message: "External contract references are not supported." }); }
function resolveRef(value: unknown, document: Json, depth = 0): Json { const node = object(value); if (depth > 15) throw new Error("Contract references are recursive or too deep."); if (typeof node.$ref === "string") { const referenced = jsonPathValue(document, node.$ref.slice(1)); if (referenced === undefined) throw new Error("Contract contains a missing local reference."); return resolveRef(referenced, document, depth + 1); } return node; }
function responseSchema(response: unknown, document: Json): Json { const resolved = resolveRef(response, document); return resolveRef(object(object(resolved.content)["application/json"]).schema || resolved.schema, document); }
export function diffServiceContracts(before: Json, after: Json): ContractDiff {
  validateContract(before); validateContract(after); const changes: ContractChange[] = []; const add = (severity: ContractChange["severity"], path: string, message: string) => changes.push({ severity, path, message });
  const compareSchema = (aRaw: unknown, bRaw: unknown, path: string, response: boolean, depth = 0) => {
    if (depth > 12) { add("review", path, "Deep schema changes require review."); return; } const a = resolveRef(aRaw, before), b = resolveRef(bRaw, after);
    if (a.type !== b.type && a.type !== undefined) add("breaking", path, "Schema type changed.");
    if (JSON.stringify(a.oneOf || a.anyOf || a.allOf) !== JSON.stringify(b.oneOf || b.anyOf || b.allOf)) add("review", path, "Composed schema changed; compatibility is not proven.");
    const requiredA = new Set(Array.isArray(a.required) ? a.required as string[] : []), requiredB = new Set(Array.isArray(b.required) ? b.required as string[] : []);
    for (const name of response ? requiredA : requiredB) if (!(response ? requiredB : requiredA).has(name)) add("breaking", `${path}.${name}`, response ? "Required response field became optional." : "New required request field.");
    for (const [name, child] of Object.entries(object(a.properties))) { if (!Object.hasOwn(object(b.properties), name)) add("breaking", `${path}.${name}`, "Schema property was removed."); else compareSchema(child, object(b.properties)[name], `${path}.${name}`, response, depth + 1); }
    if (Array.isArray(a.enum) && Array.isArray(b.enum)) { const oldEnum = a.enum, newEnum = b.enum; const lost = oldEnum.some((value) => !newEnum.includes(value)); const added = newEnum.some((value) => !oldEnum.includes(value)); if (response ? added : lost) add("breaking", path, response ? "Response enum gained a value consumers may not accept." : "Accepted request enum values were removed."); }
    else if (response && Array.isArray(a.enum) && !Array.isArray(b.enum) || !response && !Array.isArray(a.enum) && Array.isArray(b.enum)) add("breaking", path, response ? "Response enum constraints were removed." : "Request values were restricted to an enum.");
    if (a.items && b.items) compareSchema(a.items, b.items, `${path}[]`, response, depth + 1);
    for (const key of ["minimum", "maximum", "minLength", "maxLength", "pattern", "additionalProperties", "format"]) if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) add("review", path, `Constraint ${key} changed; compatibility needs review.`);
  };
  const afterOps = new Map(operations(after).map((operation) => [operation.key, operation]));
  for (const old of operations(before)) {
    const next = afterOps.get(old.key); if (!next) { add("breaking", old.key, "HTTP operation was removed."); continue; }
    const oldParams = [...(Array.isArray(old.pathItem.parameters) ? old.pathItem.parameters : []), ...(Array.isArray(old.operation.parameters) ? old.operation.parameters : [])].map((value) => resolveRef(value, before));
    const nextParams = [...(Array.isArray(next.pathItem.parameters) ? next.pathItem.parameters : []), ...(Array.isArray(next.operation.parameters) ? next.operation.parameters : [])].map((value) => resolveRef(value, after));
    for (const parameter of nextParams) { const previous = oldParams.find((value) => value.name === parameter.name && value.in === parameter.in); if (parameter.required && !previous?.required) add("breaking", `${old.key} ${parameter.name}`, "New required request parameter."); if (previous) compareSchema(previous.schema || previous, parameter.schema || parameter, `${old.key} ${parameter.name}`, false); }
    const oldBody = resolveRef(old.operation.requestBody, before), newBody = resolveRef(next.operation.requestBody, after); if (newBody.required && !oldBody.required) add("breaking", old.key, "Request body became required."); compareSchema(object(object(oldBody.content)["application/json"]).schema, object(object(newBody.content)["application/json"]).schema, `${old.key} request`, false);
    for (const [status, response] of Object.entries(object(old.operation.responses))) { const changed = object(next.operation.responses)[status]; if (!changed) add("breaking", `${old.key} ${status}`, "Declared response status was removed."); else compareSchema(responseSchema(response, before), responseSchema(changed, after), `${old.key} response ${status}`, true); }
    if (JSON.stringify(old.operation.security || before.security) !== JSON.stringify(next.operation.security || after.security)) add("review", old.key, "Authentication requirements changed.");
  }
  const beforeKeys = new Set(operations(before).map((entry) => entry.key)); for (const entry of operations(after)) if (!beforeKeys.has(entry.key)) add("compatible", entry.key, "HTTP operation was added.");
  const breaking = changes.filter((change) => change.severity === "breaking").length, review = changes.filter((change) => change.severity === "review").length; return { status: breaking ? "failed" : review ? "review_required" : "passed", changes: changes.slice(0, 500), breaking, review };
}
export async function createServiceContract(workspaceId: string, actorId: string, raw: unknown) {
  const config = contractSchema.parse(raw); validateContract(config.document);
  const id = `contract_${createHash("sha256").update(`${workspaceId}:${config.service}:${config.consumer}:${config.versionLabel}`).digest("hex")}`;
  const familyId = `cfamily_${createHash("sha256").update(`${workspaceId}:${config.service}:${config.consumer}`).digest("hex")}`;
  try { return publicConfig(await prisma.$transaction(async (tx) => {
    let family = await tx.labRecord.findFirst({ where: { id: familyId, workspaceId, kind: SERVICE_KINDS.contractFamily } });
    if (!family) family = await tx.labRecord.create({ data: { id: familyId, workspaceId, kind: SERVICE_KINDS.contractFamily, name: `${config.service.slice(0, 75)} / ${config.consumer.slice(0, 75)}`, status: "active", createdById: actorId, data: "{}" } });
    const previousVersionId = decode(family).latestVersionId;
    const row = await tx.labRecord.create({ data: { id, workspaceId, kind: SERVICE_KINDS.contract, name: config.name, parentId: familyId, createdById: actorId, status: "versioned", data: JSON.stringify({ encryptedConfig: seal(config), service: config.service, consumer: config.consumer, versionLabel: config.versionLabel, previousVersionId, operationCount: operations(config.document).length, hash: createHash("sha256").update(JSON.stringify(config.document)).digest("hex") }) } });
    await tx.labRecord.update({ where: { id: familyId }, data: { data: JSON.stringify({ service: config.service, consumer: config.consumer, latestVersionId: row.id }), version: { increment: 1 } } }); return row;
  })); }
  catch (error) { if ((error as { code?: string }).code === "P2002") throw new HTTPException(409, { message: "This immutable contract version already exists." }); throw error; }
}
export async function compareServiceContracts(workspaceId: string, id: string, baselineId: string) { if (id === baselineId) throw new HTTPException(400, { message: "Choose a different baseline version." }); const current = unseal<ContractConfig>(await getLabRecord(workspaceId, SERVICE_KINDS.contract, id)); const previous = unseal<ContractConfig>(await getLabRecord(workspaceId, SERVICE_KINDS.contract, baselineId)); if (current.service !== previous.service || current.consumer !== previous.consumer) throw new HTTPException(400, { message: "Compare versions of the same service and consumer." }); return diffServiceContracts(previous.document, current.document); }

function resolveSchemaTree(raw: unknown, document: Json, depth = 0): unknown {
  if (depth > 14) throw new Error("Contract schema is recursive or too complex.");
  if (Array.isArray(raw)) return raw.map((value) => resolveSchemaTree(value, document, depth + 1));
  if (!raw || typeof raw !== "object") return raw;
  const value = resolveRef(raw, document); return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolveSchemaTree(child, document, depth + 1)]));
}
export async function verifyServiceContract(workspaceId: string, actorId: string, id: string, raw: unknown) {
  const input = verifyContractSchema.parse(raw); validateServiceUrlShape(input.providerBaseUrl); const parent = await getLabRecord(workspaceId, SERVICE_KINDS.contract, id); const config = unseal<ContractConfig>(parent); const baselineId = input.baselineId || decode(parent).previousVersionId as string | undefined; const compatibility = baselineId ? await compareServiceContracts(workspaceId, id, baselineId) : null;
  return startJob(parent, SERVICE_KINDS.contractCheck, actorId, input, async (_job, signal) => {
    const results: Array<{ operation: string; status: string; httpStatus?: number; assertions?: unknown; error?: string }> = []; const secrets = configSecrets(input); const start = Date.now();
    for (const entry of operations(config.document).slice(0, 30)) {
      signal.throwIfAborted(); if (Date.now() - start > 60000) { results.push({ operation: entry.key, status: "failed", error: "Verification exceeded its one-minute operation budget." }); break; }
      if (!["GET", "HEAD", "OPTIONS"].includes(entry.method) && !input.allowWrites) { results.push({ operation: entry.key, status: "failed", error: "Write operation was not authorized for this verification." }); continue; }
      try {
        const parameters = [...(Array.isArray(entry.pathItem.parameters) ? entry.pathItem.parameters : []), ...(Array.isArray(entry.operation.parameters) ? entry.operation.parameters : [])].map((value) => resolveRef(value, config.document)); let path = entry.path;
        const query = new URLSearchParams(); const headers = { ...input.headers };
        for (const parameter of parameters) { const name = String(parameter.name); const schema = resolveRef(parameter.schema || parameter, config.document); const value = input.variables[name] ?? parameter.example ?? schema.example ?? schema.default; if (value === undefined && parameter.required) throw new Error(`Supply variable ${name} for this required parameter.`); if (value === undefined) continue; if (parameter.in === "path") path = path.replaceAll(`{${name}}`, encodeURIComponent(String(value))); if (parameter.in === "query") query.set(name, String(value)); if (parameter.in === "header") headers[name] = String(value); }
        if (/\{[^}]+\}/.test(path)) throw new Error("Contract path parameters were not resolved."); const base = new URL(input.providerBaseUrl); const url = new URL(path.replace(/^\//, ""), base.toString().endsWith("/") ? base : `${base}/`); if (url.origin !== base.origin) throw new Error("Contract operation changed the provider origin."); url.search = query.toString();
        const responses = object(entry.operation.responses); const statuses = Object.keys(responses).filter((status) => /^2\d\d$/.test(status)).map(Number); const expected = statuses.length ? statuses : [200]; const schema = responseSchema(responses[String(expected[0])], config.document); const bodyNode = resolveRef(entry.operation.requestBody, config.document); const media = object(object(bodyNode.content)["application/json"]); const bodyExample = media.example ?? Object.values(object(media.examples)).map((value) => object(value).value)[0];
        if (bodyNode.required && bodyExample === undefined) throw new Error("Required request bodies need an example before verification.");
        const api: ApiRequestDefinition = { method: entry.method as ApiRequestDefinition["method"], url: url.toString(), headers, ...(bodyExample === undefined ? {} : { body: template(JSON.stringify(bodyExample), input.variables) }), timeoutMs: 2000, assertions: { status: expected, ...(Object.keys(schema).length ? { schema: resolveSchemaTree(schema, config.document) as Json } : {}) } };
        validateApiStep({ action: "api", api });
        const response = await testingServiceRequest({ url: api.url, method: api.method, headers: { ...(api.body === undefined ? {} : { "Content-Type": "application/json" }), ...api.headers }, body: api.body, timeoutMs: 2000, signal });
        const assertions = [{ label: "HTTP status", passed: expected.includes(response.status) }];
        const actualSchema = responseSchema(responses[String(response.status)] || responses.default, config.document);
        if (Object.keys(actualSchema).length) {
          const resolved = resolveSchemaTree(actualSchema, config.document) as Json; validateApiStep({ action: "api", api: { method: "GET", url: api.url, assertions: { schema: resolved } } });
          const ajv = new Ajv({ strict: true, allErrors: false, validateFormats: false, loopRequired: 50, loopEnum: 50 }); const validate = ajv.compile(resolved); let json: unknown; try { json = JSON.parse(response.body.toString("utf8")); } catch { throw new Error("Provider response is not the declared JSON document."); } assertions.push({ label: `Response schema for HTTP ${response.status}`, passed: validate(json) === true });
        }
        results.push({ operation: entry.key, status: assertions.every((assertion) => assertion.passed) ? "passed" : "failed", httpStatus: response.status, assertions, ...(assertions.some((assertion) => !assertion.passed) ? { error: "Provider response violated the contract." } : {}) });
      } catch (error) { results.push({ operation: entry.key, status: "failed", error: safeError(error, secrets) }); }
    }
    if (operations(config.document).length > 30) results.push({ operation: "remaining operations", status: "failed", error: "This contract exceeds the 30-operation verification limit. Split it into smaller consumer contracts." });
    const reasons = [compatibility && compatibility.status !== "passed" ? `Contract compatibility is ${compatibility.status}.` : "", ...results.filter((result) => result.status !== "passed").map((result) => `${result.operation}: ${result.error}`)].filter(Boolean); const passed = !reasons.length && results.length > 0;
    return { status: passed ? "passed" : "failed", result: { gate: { status: passed ? "passed" : "failed", passed, reasons }, contractId: parent.id, versionLabel: config.versionLabel, consumer: config.consumer, service: config.service, compatibility, operations: results } };
  });
}
function loadRequest(config: LoadConfig): ApiRequestDefinition { return { method: config.method, url: config.url, headers: config.headers, body: config.body, timeoutMs: config.timeoutMs }; }
export async function createLoadTest(workspaceId: string, actorId: string, raw: unknown) { const config = loadSchema.parse(raw); validateServiceUrlShape(config.url); validateApiStep({ action: "api", api: loadRequest(config) }); return publicConfig(await createLabRecord({ workspaceId, kind: SERVICE_KINDS.load, name: config.name, status: "configured", createdById: actorId, data: { encryptedConfig: seal(config) } })); }
const percentile = (sorted: number[], quantile: number) => sorted[Math.max(0, Math.ceil(sorted.length * quantile) - 1)] || 0;
export async function runLoadTest(workspaceId: string, actorId: string, id: string) {
  const parent = await getLabRecord(workspaceId, SERVICE_KINDS.load, id); const config = unseal<LoadConfig>(parent);
  return startJob(parent, SERVICE_KINDS.loadRun, actorId, config, async (_job, signal) => {
    const started = performance.now(); const deadline = started + config.durationSeconds * 1000; let allocated = 0, nextStart = started; const samples: Array<{ duration: number; status: number; ok: boolean; elapsed: number }> = []; const errors: string[] = []; const secrets = configSecrets(config);
    await Promise.all(Array.from({ length: config.concurrency }, async (_, worker) => {
      while (performance.now() < deadline && allocated < config.maxRequests && !signal.aborted) {
        const fraction = (performance.now() - started) / (config.durationSeconds * 1000); const active = config.profile === "soak" ? config.concurrency : config.profile === "spike" ? fraction >= .25 && fraction < .75 ? config.concurrency : 1 : Math.max(1, Math.ceil(config.concurrency * Math.min(1, fraction * 4)));
        if (worker >= active) { await pause(50, signal); continue; }
        allocated++; const scheduled = nextStart; nextStart += 1000 / config.ratePerSecond; if (scheduled >= deadline) break; await pause(Math.max(0, scheduled - performance.now()), signal); if (performance.now() >= deadline) break;
        const before = performance.now(); let ok = true, status = 0;
        try { const response = await testingServiceRequest({ url: config.url, method: config.method, headers: { ...(config.body === undefined ? {} : { "Content-Type": "application/json" }), ...config.headers }, body: config.body, timeoutMs: config.timeoutMs, signal }); status = response.status; ok = successful(status); if (!ok && errors.length < 10) errors.push(`HTTP ${status}`); } catch (error) { ok = false; if (errors.length < 10) errors.push(safeError(error, secrets)); }
        samples.push({ duration: Math.round((performance.now() - before) * 100) / 100, status, ok, elapsed: before - started });
      }
    }));
    signal.throwIfAborted(); const latencies = samples.map((sample) => sample.duration).sort((a, b) => a - b); const failed = samples.filter((sample) => !sample.ok).length, errorRate = samples.length ? failed / samples.length : 1, elapsed = performance.now() - started;
    const bucketSeconds = Math.max(1, Math.ceil(config.durationSeconds / 120)); const statusCounts: Record<string, number> = {}; const seconds = Array.from({ length: Math.ceil(config.durationSeconds / bucketSeconds) }, (_, index) => ({ second: index * bucketSeconds, completed: 0, failed: 0 })); for (const sample of samples) { statusCounts[String(sample.status)] = (statusCounts[String(sample.status)] || 0) + 1; const bucket = seconds[Math.min(seconds.length - 1, Math.floor(sample.elapsed / (1000 * bucketSeconds)))]; bucket.completed++; if (!sample.ok) bucket.failed++; }
    const report: LoadReport = { completed: samples.length, passed: samples.length - failed, failed, errorRate, durationMs: Math.round(elapsed), requestsPerSecond: Math.round(samples.length / (elapsed / 1000) * 100) / 100, latency: { min: latencies[0] || 0, p50: percentile(latencies, .5), p90: percentile(latencies, .9), p95: percentile(latencies, .95), p99: percentile(latencies, .99), max: latencies[latencies.length - 1] || 0 }, statusCounts, errors, seconds, budgets: [{ name: "p95 latency (ms)", actual: percentile(latencies, .95), maximum: config.p95Ms, passed: samples.length > 0 && percentile(latencies, .95) <= config.p95Ms }, { name: "error rate", actual: errorRate, maximum: config.maxErrorRate, passed: samples.length > 0 && errorRate <= config.maxErrorRate }] };
    return { status: report.budgets.every((budget) => budget.passed) ? "passed" : "failed", result: report };
  }, config.durationSeconds * 1000 + config.timeoutMs + 10000);
}

const componentBaselineId = (workspaceId: string, projectId: string, storyId: string, config: ComponentConfig) => `cbase_${createHash("sha256").update(`${workspaceId}:${projectId}:${storyId}:${config.width}x${config.height}`).digest("hex")}`;
async function componentArtifact(job: LabRecord, projectId: string, storyId: string, index: number, png: Buffer, category: "component-screenshot" | "component-diff") {
  const image = await writeStepScreenshot(job.workspaceId, `${category}-${job.id}`, index, png);
  const artifact = await prisma.artifact.create({ data: { workspaceId: job.workspaceId, provider: image.provider, key: image.key, category, mimeType: "image/png", byteSize: image.byteSize, checksum: image.checksum, expiresAt: new Date(Date.now() + 7 * 86400000), metadata: JSON.stringify({ serviceJobId: job.id, projectId, storyId, reference: image.relPath }) } }).catch(async error => { await deleteStoredImage(image.relPath).catch(() => {}); throw error; });
  return { artifactId: artifact.id, reference: image.relPath, url: `/api/testing-services/jobs/${job.id}/artifacts/${artifact.id}` };
}
export async function approveComponentBaseline(workspaceId: string, actorId: string, jobId: string, storyId: string, expectedBaselineVersion: number) {
  const job = await getLabRecord(workspaceId, SERVICE_KINDS.componentRun, jobId); if (!["pending_review", "failed", "passed"].includes(job.status)) throw new HTTPException(409, { message: "Wait for component execution to finish before reviewing its baseline." }); const config = unseal<ComponentConfig>(job); const result = object(decode(job).result); const stories = (result.stories || []) as Json[]; const story = stories.find((value) => value.storyId === storyId);
  if (!story || story.functionalPassed !== true || !["pending_review", "changed"].includes(String(story.visualStatus)) || typeof story.artifactId !== "string" || !Number.isSafeInteger(expectedBaselineVersion) || expectedBaselineVersion < 0) throw new HTTPException(400, { message: "Only a completed functional/accessibility pass with a reviewable screenshot can be approved." });
  const baselineId = componentBaselineId(workspaceId, job.parentId!, storyId, config);
  await prisma.$transaction(async (tx) => {
    const artifact = await tx.artifact.findFirst({ where: { id: story.artifactId as string, workspaceId, category: "component-screenshot" } }); if (!artifact || object(JSON.parse(artifact.metadata)).serviceJobId !== job.id || artifact.expiresAt && artifact.expiresAt <= new Date()) throw new HTTPException(404, { message: "Review screenshot is unavailable or expired." });
    const baseline = await tx.labRecord.findFirst({ where: { id: baselineId, workspaceId, kind: SERVICE_KINDS.componentBaseline } }); if ((baseline?.version || 0) !== expectedBaselineVersion) throw new HTTPException(409, { message: "This component baseline changed. Run the stories again before approving a replacement." });
    const value = { projectId: job.parentId, storyId, width: config.width, height: config.height, artifactId: artifact.id, reference: object(JSON.parse(artifact.metadata)).reference, approvedById: actorId, approvedAt: new Date().toISOString(), sourceJobId: job.id };
    if (baseline) await tx.labRecord.update({ where: { id: baseline.id }, data: { data: JSON.stringify(value), version: { increment: 1 } } }); else await tx.labRecord.create({ data: { id: baselineId, workspaceId, kind: SERVICE_KINDS.componentBaseline, parentId: job.parentId, name: `${storyId} · ${config.width}×${config.height}`, status: "approved", createdById: actorId, data: JSON.stringify(value) } });
    await tx.artifact.update({ where: { id: artifact.id }, data: { expiresAt: null } });
    await tx.labEvent.create({ data: { workspaceId, recordId: baselineId, kind: "component.baseline.approved", authorId: actorId, data: JSON.stringify({ ...value, previous: baseline ? decode(baseline) : null }) } });
    const changedStories = stories.map((entry) => entry.storyId === storyId ? { ...entry, visualStatus: "approved", status: "passed", baselineVersion: expectedBaselineVersion + 1 } : entry); const nextStatus = changedStories.some((entry) => entry.status === "failed") ? "failed" : changedStories.some((entry) => entry.status === "pending_review") ? "pending_review" : "passed";
    const updated = await tx.labRecord.updateMany({ where: { id: job.id, workspaceId, version: job.version }, data: { data: JSON.stringify({ ...decode(job), result: { ...result, stories: changedStories } }), status: nextStatus, version: { increment: 1 } } }); if (!updated.count) throw new HTTPException(409, { message: "This component result changed. Refresh and review again." });
  });
  return serviceJob(workspaceId, jobId);
}
export async function createComponentProject(workspaceId: string, actorId: string, raw: unknown) { const config = componentSchema.parse(raw); const base = new URL(config.baseUrl); if (base.search || base.hash || base.username || base.password || !["http:", "https:"].includes(base.protocol)) throw new HTTPException(400, { message: "Storybook base URL must be HTTP(S) without query parameters or credentials." }); for (const origin of config.assetOrigins) if (new URL(origin).origin !== origin.replace(/\/$/, "")) throw new HTTPException(400, { message: "Asset allowlist entries must be exact origins." }); return publicConfig(await createLabRecord({ workspaceId, kind: SERVICE_KINDS.components, name: config.name, status: "configured", createdById: actorId, data: { encryptedConfig: seal(config), stories: [] } })); }
export async function discoverComponentStories(workspaceId: string, id: string) {
  let record = await getLabRecord(workspaceId, SERVICE_KINDS.components, id); const config = unseal<ComponentConfig>(record); const response = await testingServiceRequest({ url: new URL("index.json", config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`).toString() }); if (!successful(response.status)) throw new HTTPException(502, { message: `Storybook index returned HTTP ${response.status}.` });
  let index: Json; try { index = JSON.parse(response.body.toString("utf8")); } catch { throw new HTTPException(400, { message: "Storybook index.json must contain JSON." }); }
  const stories: StoryEntry[] = Object.values(object(index.entries || index.stories)).map(object).filter((entry) => !entry.type || entry.type === "story").filter((entry) => typeof entry.id === "string" && /^[\w-]{1,250}$/.test(entry.id) && typeof entry.title === "string" && typeof entry.name === "string").slice(0, 500).map((entry) => ({ id: entry.id as string, title: String(entry.title).slice(0, 250), name: String(entry.name).slice(0, 150), tags: Array.isArray(entry.tags) ? entry.tags.filter((tag): tag is string => typeof tag === "string").slice(0, 20) : [] }));
  if (!stories.length) throw new HTTPException(400, { message: "No stories were found in this Storybook index." }); record = await mutate(record, { ...decode(record), stories, discoveredAt: new Date().toISOString(), indexVersion: index.v }, "discovered"); return publicConfig(record);
}
export async function runComponentStories(workspaceId: string, actorId: string, id: string, storyIds: string[]) {
  const parent = await getLabRecord(workspaceId, SERVICE_KINDS.components, id); const config = unseal<ComponentConfig>(parent); const stories = (decode(parent).stories || []) as StoryEntry[];
  if (!Array.isArray(storyIds) || !storyIds.length || storyIds.length > 10 || new Set(storyIds).size !== storyIds.length || storyIds.some((storyId) => !stories.some((story) => story.id === storyId))) throw new HTTPException(400, { message: "Select between one and ten discovered stories." });
  return startJob(parent, SERVICE_KINDS.componentRun, actorId, { ...config, storyIds }, async (job, signal) => {
    const { chromium } = await import("playwright"); const browser = await chromium.launch({ headless: true, args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] }); const results: Array<Json> = []; const origins = new Set([new URL(config.baseUrl).origin, ...config.assetOrigins.map((origin) => new URL(origin).origin)]); const secrets = configSecrets(config); let assetBytes = 0;
    const aborted = () => { void browser.close().catch(() => undefined); }; signal.addEventListener("abort", aborted, { once: true });
    try {
      for (const [index, storyId] of storyIds.entries()) {
        signal.throwIfAborted(); const context = await browser.newContext({ viewport: { width: config.width, height: config.height }, serviceWorkers: "block", acceptDownloads: false }); const page = await context.newPage(); const failures: string[] = []; const blocked: string[] = []; const start = Date.now(); let assetCount = 0;
        await context.routeWebSocket("**/*", (socket) => socket.close());
        await context.route("**/*", async (route) => {
          try { const request = route.request(); const url = new URL(request.url()); if (!origins.has(url.origin) || !["GET", "HEAD"].includes(request.method())) { blocked.push(`${request.method()} ${url.origin}${url.pathname}`); await route.abort(); return; } if (++assetCount > 200 || assetBytes > 32 * 1024 * 1024) throw new Error("Component asset budget exceeded."); const response = await testingServiceRequest({ url: request.url(), method: request.method(), maxBytes: 4 * 1024 * 1024, timeoutMs: 5000, signal }); assetBytes += response.body.length; await route.fulfill({ status: response.status, body: response.body, headers: { "Content-Type": response.headers["content-type"] || "application/octet-stream", "Access-Control-Allow-Origin": new URL(config.baseUrl).origin } }); }
          catch (error) { failures.push(safeError(error, secrets)); await route.abort().catch(() => undefined); }
        });
        page.on("pageerror", (error) => failures.push(safeError(error, secrets))); page.on("console", (message) => { if (message.type() === "error") failures.push(redactApiEvidence(message.text(), secrets).slice(0, 500)); });
        try {
          const url = new URL("iframe.html", config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`); url.searchParams.set("id", storyId); url.searchParams.set("viewMode", "story"); await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: 8000 });
          await page.waitForFunction(() => { const root = document.querySelector("#storybook-root, #root"); return !!root && (root.children.length > 0 || Boolean(root.textContent?.trim())); }, undefined, { timeout: 4000 });
          const actions: Json[] = [];
          for (const action of config.interactions) { const actionStart = Date.now(); try { const locator = page.locator(action.selector).first(); if (action.type === "click") await locator.click({ timeout: 2000 }); else if (action.type === "fill") await locator.fill(action.value, { timeout: 2000 }); else await locator.setChecked(action.checked, { timeout: 2000 }); actions.push({ type: action.type, selector: action.selector, status: "passed", durationMs: Date.now() - actionStart }); } catch (error) { failures.push(safeError(error, secrets)); actions.push({ type: action.type, selector: action.selector, status: "failed", durationMs: Date.now() - actionStart }); break; } }
          for (const check of config.checks) { try { const locator = page.locator(check.selector).first(); await locator.waitFor({ state: "visible", timeout: 2000 }); if (check.text !== undefined && !(await locator.innerText()).includes(check.text)) throw new Error(`Text assertion failed for ${check.selector}.`); } catch (error) { failures.push(safeError(error, secrets)); } }
          let accessibility: Json = { required: config.accessibility, status: "not_requested" };
          if (config.accessibility) { try { const { default: AxeBuilder } = await import("@axe-core/playwright"); const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze(); accessibility = { required: true, status: audit.violations.length ? "failed" : "passed", violations: audit.violations.slice(0, 20).map((violation) => ({ id: violation.id, impact: violation.impact, description: violation.description, nodes: violation.nodes.slice(0, 5).map((node) => node.target) })) }; if (audit.violations.length) failures.push(`${audit.violations.length} accessibility violations.`); } catch (error) { accessibility = { required: true, status: "failed", error: safeError(error, secrets) }; failures.push("Required component accessibility scan could not complete."); } }
          await page.evaluate((values) => { const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let node: Node | null, count = 0; while ((node = walker.nextNode()) && count++ < 10000) { if (["SCRIPT", "STYLE"].includes(node.parentElement?.tagName || "")) continue; for (const value of values) if (value) node.nodeValue = (node.nodeValue || "").split(value).join("[REDACTED]"); } }, secrets);
          await page.evaluate(() => document.fonts.ready); const png = await page.screenshot({ animations: "disabled", mask: [page.locator("input, textarea, [contenteditable=true]")] }); const image = await componentArtifact(job, parent.id, storyId, index, png, "component-screenshot");
          if (blocked.length) failures.push(`${blocked.length} non-allowlisted or non-read-only requests were blocked.`);
          const baseline = await prisma.labRecord.findFirst({ where: { id: componentBaselineId(workspaceId, parent.id, storyId, config), workspaceId, kind: SERVICE_KINDS.componentBaseline } }); let visual: Json = { visualStatus: "pending_review", baselineVersion: 0 };
          if (baseline) { try { const diff = diffPngs(png, await readStoredImage(String(decode(baseline).reference))); if (diff.kind !== "ok") throw new Error("Component baseline dimensions or image data are invalid."); visual = { visualStatus: diff.percentChanged <= config.visualThresholdPercent ? "matched" : "changed", baselineVersion: baseline.version, diffPercent: diff.percentChanged, diffPixels: diff.pixelsChanged }; if (diff.percentChanged > config.visualThresholdPercent) { const imageDiff = await componentArtifact(job, parent.id, storyId, index, diff.diffPng, "component-diff"); visual.diffUrl = imageDiff.url; } } catch (error) { visual = { visualStatus: "unavailable", baselineVersion: baseline.version }; failures.push(safeError(error, secrets)); } }
          const functionalPassed = failures.length === 0; const status = !functionalPassed || visual.visualStatus === "changed" ? "failed" : visual.visualStatus === "pending_review" ? "pending_review" : "passed";
          results.push({ storyId, status, functionalPassed, durationMs: Date.now() - start, errors: [...new Set(failures)].slice(0, 20), blocked: blocked.slice(0, 20), actions, accessibility, ...visual, artifactId: image.artifactId, screenshotUrl: image.url });
        } catch (error) { results.push({ storyId, status: "failed", functionalPassed: false, durationMs: Date.now() - start, errors: [...new Set([...failures, safeError(error, secrets)])].slice(0, 20), blocked: blocked.slice(0, 20) }); }
        finally { await context.close(); }
      }
    } finally { signal.removeEventListener("abort", aborted); await browser.close(); }
    return { status: results.some((result) => result.status === "failed") ? "failed" : results.some((result) => result.status === "pending_review") ? "pending_review" : results.length ? "passed" : "failed", result: { stories: results, tested: results.length, assetBytes, note: "Configured interactions, assertions, accessibility and explicit visual baselines are checked. Storybook play-function completion is not inferred." } };
  });
}
export async function serviceArtifact(workspaceId: string, jobId: string, artifactId: string) { await serviceJob(workspaceId, jobId); const artifact = await prisma.artifact.findFirst({ where: { id: artifactId, workspaceId, category: { in: ["component-screenshot", "component-diff"] } } }); if (!artifact || object(JSON.parse(artifact.metadata)).serviceJobId !== jobId) throw new HTTPException(404, { message: "Component artifact not found." }); if (artifact.expiresAt && artifact.expiresAt <= new Date()) throw new HTTPException(410, { message: "Component artifact expired." }); const reference = object(JSON.parse(artifact.metadata)).reference; if (typeof reference !== "string") throw new HTTPException(404, { message: "Component artifact is unavailable." }); return readStoredImage(reference); }

/** Called by the shared health tick. Recovery never replays test/provision actions. */
export async function recoverTestingServices() {
  try {
    const now = new Date(); const staleJobs = await prisma.labRecord.findMany({ where: { kind: { in: [...jobKinds] }, status: "running", expiresAt: { lte: now } }, take: 20 });
    for (const job of staleJobs) { try { await mutate(job, { ...decode(job), result: { error: "Execution ownership expired before completion. Its outcome is unknown; start a new verification explicitly." }, finishedAt: now.toISOString() }, "interrupted", null); } catch { /* A current owner may have completed concurrently. */ } }
    const previews = await prisma.labRecord.findMany({ where: { kind: SERVICE_KINDS.preview, status: { in: ["ready", "provisioning", "cleaning", "cleanup_pending", "cleanup_failed"] }, expiresAt: { lte: now } }, orderBy: { expiresAt: "asc" }, take: 2 });
    for (let preview of previews) {
      try { if (["provisioning", "cleaning"].includes(preview.status)) preview = await mutate(preview, { ...decode(preview), error: "Adapter completion was not recorded before ownership expired. Cleanup must reconcile by PREVIEW_ID; provisioning is never replayed." }, "cleanup_pending", now); await cleanupPreviewEnvironment(preview.workspaceId, preview.id); }
      catch { /* Keep the durable row for a later tick; another owner may hold it. */ }
    }
    await prisma.labRecord.deleteMany({ where: { kind: SERVICE_KINDS.message, expiresAt: { lte: now } } });
  } catch (error) { console.error("[testing-services] Recovery deferred:", safeError(error)); }
}

export async function serviceEvents(workspaceId: string, id: string) { const record = await prisma.labRecord.findFirst({ where: { id, workspaceId, kind: { in: Object.values(SERVICE_KINDS) } } }); if (!record) throw new HTTPException(404, { message: "Service record not found." }); return (await prisma.labEvent.findMany({ where: { recordId: id, workspaceId }, orderBy: { createdAt: "desc" }, take: 30 })).map((entry) => ({ ...entry, data: JSON.parse(entry.data) })); }
