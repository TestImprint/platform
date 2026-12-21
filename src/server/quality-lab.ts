import { runOutsideMaintenance } from "./update-maintenance";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { LabRecord } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { prisma } from "./db";
import { appendLabEvent, createLabRecord, getLabRecord, serializeLabRecord, updateLabRecord } from "./lab-records";
import { decryptSecret, encryptSecret } from "./secret-crypto";
import { coverageSchema, fuzzSchema, gate, jobSchema, localizationSchema, mutationAdapterSchema, mutationFixtureSchema, mutationImportSchema, networkScanSchema, object, pairwiseSchema, upgradeSchema, zapActiveSchema, zapImportSchema, zapSchema, type QualityJobKind } from "../lib/quality-lab/types";
import { generatePairwise } from "../lib/quality-lab/pairwise";
import { parseMutationReport, parseSourceCoverage, parseZapReport } from "../lib/quality-lab/reports";
import { executeFuzz, validateFuzzPlan, type FuzzPlan } from "../lib/quality-lab/fuzz";
import { executeLocalization, executeMutationAdapter, executeMutationFixture, executeUpgrade, executeZap, executeZapActive, qualityEngineCapabilities, qualityEngineConfigHash, mutationProjectAllowed, zapActiveAllowedOrigins, zapAllowedOrigins } from "../lib/quality-lab/runtime";
import { executeSecurityNetworkScan, getApprovedSecurityTargets, securityTargetConfigHash, type SecurityNetworkScanResult } from "../lib/security-network-scan";
import { finalizeSecurityNetworkScanJob } from "./security-scan-report";
import { memberAccess } from "./authorization";
import { isHosted } from "./deployment";

const PREFIX = "quality-lab-", JOB = PREFIX + "job", LEASE_MS = 45000;
type State = { jobKind: QualityJobKind; encryptedInput: string; encryptedReproductions?: string; inputHash: string; operationId?: string; result?: unknown; reportId?: string; error?: string; startedAt?: string; finishedAt?: string; cleanupRequired?: boolean; journal?: unknown[] };
const controllers = new Map<string, AbortController>(); let timer: NodeJS.Timeout | undefined, pumping = false, accepting = false;
const decode = (record: LabRecord) => JSON.parse(record.data) as State;
function publicRecord(record: LabRecord) { const { encryptedInput: _input, encryptedReproductions: _reproductions, operationId: _operation, ...data } = decode(record); return { ...serializeLabRecord(record), data }; }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function publicError(error: unknown) { return error instanceof HTTPException ? error.message : "Execution did not complete. Review the frozen configuration and engine setup; no passing outcome was recorded."; }
async function event(record: LabRecord, kind: string, data: unknown, authorId?: string) { await appendLabEvent({ workspaceId: record.workspaceId, recordId: record.id, kind, data, authorId }); }
function bounded(value: unknown, limit = 6 * 1024 * 1024) { if (Buffer.byteLength(JSON.stringify(value) || "") > limit) throw new HTTPException(400, { message: "Quality data exceeds its size limit." }); }
function sanitize(value: unknown, secrets: string[], key = "", depth = 0, rawData = false): unknown { rawData ||= ["original", "minimized"].includes(key); if (depth > 35) return "[truncated]"; if (typeof value === "string") { if (!rawData && ["status", "state", "kind", "schemaVersion", "format", "engine", "phase", "at", "startedAt", "finishedAt", "direction", "actualDirection", "expectedDirection"].includes(key)) return value; let text = value; for (const secret of [...new Set(secrets)].filter(Boolean).sort((a, b) => b.length - a.length)) text = text.split(secret).join("[REDACTED]"); return text; } if (Array.isArray(value)) return value.map(v => sanitize(v, secrets, key, depth + 1, rawData)); if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, child]) => [name, /password|token|credential|authorization|cookie|secret|api.?key/i.test(name) ? "[REDACTED]" : sanitize(child, secrets, name, depth + 1, rawData)])); return value; }
function secretsFor(value: unknown): string[] { const input = object(value); const values: string[] = (Array.isArray(input.secretValues) ? input.secretValues.filter((v): v is string => typeof v === "string") : []).concat(Object.entries(object(input.headers)).filter(([key, v]) => /authorization|cookie|password|token|credential|secret|api.?key/i.test(key) && typeof v === "string").map(([, v]) => String(v))); for (const entry of Object.values(object(input.variables))) if (typeof entry === "string") values.push(entry); for (const version of [...(Array.isArray(input.versions) ? input.versions : []), input.rollback]) values.push(...Object.values(object(object(object(version).apply).headers)).filter((v): v is string => typeof v === "string")); return values.flatMap(v => [v, ...(/^Bearer\s+/i.test(v) ? [v.replace(/^Bearer\s+/i, "")] : [])]); }

async function verifyNetworkScanApproval(workspaceId: string, actorId: string | null, input: Record<string, unknown>) {
  const member = actorId && await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: actorId } },
    select: { role: true, permissionOverrides: true },
  });
  const permissions = member ? memberAccess(member).permissions : [];
  if (!permissions.includes("quality:manage") || !permissions.includes("runs:execute")) {
    throw new HTTPException(403, { message: "Network scan creator no longer has permission to execute this scan." });
  }
  if (typeof input._scheduleId === "string") {
    const schedule = await prisma.labRecord.findFirst({
      where: { id: input._scheduleId, workspaceId, kind: "security-scan-schedule", status: "active" },
      select: { data: true, createdById: true },
    });
    let state: Record<string, unknown> = {};
    try { state = object(JSON.parse(schedule?.data ?? "{}")); } catch { /* Invalid schedule. */ }
    if (!schedule || schedule.createdById !== actorId || state.approvedById !== actorId || state.authorized !== true ||
        state.targetId !== input.targetId || state.targetConfigHash !== input._targetConfigHash ||
        state.dispatchId !== input._dispatchId) {
      throw new HTTPException(409, { message: "Scheduled scan approval changed before execution." });
    }
  }
}

function requireActiveZapTarget(workspaceId: string, targetUrl: string) {
  if (isHosted()) throw new HTTPException(404, { message: "Active ZAP scans are unavailable in hosted deployments." });
  const url = new URL(targetUrl);
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password || !["http:", "https:"].includes(url.protocol)) {
    throw new HTTPException(400, { message: "Active ZAP scans cover the whole approved origin; use its credential-free HTTP(S) root URL." });
  }
  if (!zapActiveAllowedOrigins(workspaceId).includes(url.origin)) {
    throw new HTTPException(404, { message: "Active ZAP target is not configured for this workspace." });
  }
  if (!qualityEngineCapabilities(workspaceId).zapActive.configured) {
    throw new HTTPException(409, { message: "The active ZAP engine is not configured by an administrator." });
  }
}

async function verifyActiveZapApproval(workspaceId: string, actorId: string | null, input: Record<string, unknown>) {
  const selected = zapActiveSchema.parse({ targetUrl: input.targetUrl, maximumRisk: input.maximumRisk,
    authorized: input.authorized, activeAuthorized: input.activeAuthorized });
  requireActiveZapTarget(workspaceId, selected.targetUrl);
  if (input._workspaceId !== workspaceId || typeof input._engineConfigHash !== "string" ||
      input._engineConfigHash !== qualityEngineConfigHash("zap-active", input)) {
    throw new HTTPException(409, { message: "Active ZAP configuration changed after dispatch; create a fresh job." });
  }
  const member = actorId && await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: actorId } },
    select: { role: true, permissionOverrides: true },
  });
  const permissions = member ? memberAccess(member).permissions : [];
  if (!permissions.includes("quality:manage") || !permissions.includes("runs:execute")) {
    throw new HTTPException(403, { message: "Active ZAP scan creator no longer has permission to execute this scan." });
  }
}

export async function qualityLabOverview(workspaceId: string) { await expireQualityLabJobs(new Date(), workspaceId); const records = await prisma.labRecord.findMany({ where: { workspaceId, kind: { startsWith: PREFIX } }, orderBy: { createdAt: "desc" }, take: 100 }); return { records: records.map(publicRecord), capabilities: qualityEngineCapabilities(workspaceId) }; }
export async function createPairwiseMatrix(workspaceId: string, actorId: string, raw: unknown) { const input = pairwiseSchema.parse(raw); const result = generatePairwise(input); const record = await createLabRecord({ workspaceId, createdById: actorId, kind: PREFIX + "pairwise", name: input.name, status: "completed", data: { input, inputHash: hash(input), result } }); await event(record, "matrix.generated", { rows: result.rows.length, pairs: result.feasiblePairs }, actorId); return publicRecord(record); }
export async function importSourceCoverage(workspaceId: string, actorId: string, raw: unknown) { const input = coverageSchema.parse(raw); bounded(input); const result = parseSourceCoverage(input.format, input.content);
  const caseIds = [...new Set(input.mappings.flatMap(mapping => mapping.testCaseIds))], requirementIds = [...new Set(input.mappings.flatMap(mapping => mapping.requirementIds))]; if (caseIds.length + requirementIds.length > 1000) throw new HTTPException(400, { message: "Coverage supports at most 1000 distinct mapped entities." });
  const [cases, requirements] = await Promise.all([prisma.testCase.findMany({ where: { workspaceId, id: { in: caseIds } }, select: { id: true, title: true, updatedAt: true } }), prisma.requirement.findMany({ where: { workspaceId, id: { in: requirementIds } }, select: { id: true, key: true, title: true, updatedAt: true } })]); if (cases.length !== caseIds.length || requirements.length !== requirementIds.length) throw new HTTPException(404, { message: "A mapped case or requirement was not found in this workspace." });
  for (const mapping of input.mappings) { if (mapping.startLine && mapping.endLine && mapping.endLine < mapping.startLine) throw new HTTPException(400, { message: "Coverage mapping line range is invalid." }); if (!result.files.some(file => file.path === mapping.file)) throw new HTTPException(400, { message: "A mapping references a file absent from the report." }); }
  const mappings = input.mappings.map(mapping => { const lines = result.files.find(file => file.path === mapping.file)!.lines.filter(line => (!mapping.startLine || line.line >= mapping.startLine) && (!mapping.endLine || line.line <= mapping.endLine)); return { ...mapping, testCaseSnapshots: cases.filter(row => mapping.testCaseIds.includes(row.id)), requirementSnapshots: requirements.filter(row => mapping.requirementIds.includes(row.id)), measuredLines: lines.length, coveredLines: lines.filter(line => line.hits > 0).length, linePercent: lines.length ? lines.filter(line => line.hits > 0).length / lines.length * 100 : null }; });
  const record = await createLabRecord({ workspaceId, createdById: actorId, kind: PREFIX + "coverage", name: input.name, status: "completed", data: { inputHash: hash(input.content), result: { ...result, mappings, gate: gate(result.linePercent >= input.minimumLinePercent, ...(result.linePercent < input.minimumLinePercent ? ["Source line coverage is below the required threshold."] : [])) } } }); await event(record, "coverage.imported", { format: input.format, lines: result.totalLines }, actorId); return publicRecord(record); }
export async function importMutations(workspaceId: string, actorId: string, raw: unknown) { const input = mutationImportSchema.parse(raw); const result = parseMutationReport(input.format, input.report, input.minimumScore); const record = await createLabRecord({ workspaceId, createdById: actorId, kind: PREFIX + "mutation", name: input.name, status: "completed", data: { inputHash: hash(input.report), result } }); await event(record, "mutations.imported", { format: input.format, mutants: result.mutants.length }, actorId); return publicRecord(record); }
export async function importSecurityScan(workspaceId: string, actorId: string, raw: unknown) { const input = zapImportSchema.parse(raw); const result = parseZapReport(input.report, input.maximumRisk); const record = await createLabRecord({ workspaceId, createdById: actorId, kind: PREFIX + "security", name: input.name, status: "completed", data: { inputHash: hash(input.report), result } }); await event(record, "security.imported", { alerts: result.alerts.length }, actorId); return publicRecord(record); }
export async function pestReporterSource() { return readFile(new URL("../lib/quality-lab/pest-reporter.php", import.meta.url), "utf8"); }

async function frozenFuzz(workspaceId: string, raw: unknown): Promise<FuzzPlan> {
  const input = fuzzSchema.parse(raw); if (!["GET"].includes(input.method) && !input.allowWrites) throw new HTTPException(400, { message: "Explicit write authorization is required for mutating API fuzzing." });
  const record = await getLabRecord(workspaceId, "service-contract", input.contractId); const state = object(JSON.parse(record.data)); const config = object(JSON.parse(decryptSecret(String(state.encryptedConfig)))); const document = object(config.document), pathItem = object(object(document.paths)[input.path]), operation = object(pathItem[input.method.toLowerCase()]); if (!Object.keys(operation).length) throw new HTTPException(400, { message: "The selected operation is absent from that contract version." });
  const substitute = (value: string) => value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key: string) => { if (!Object.hasOwn(input.variables, key)) throw new HTTPException(400, { message: "A required fuzz variable is missing." }); return input.variables[key]; });
  const route = input.path.replace(/\{([^}]+)\}/g, (_, key: string) => { if (!Object.hasOwn(input.variables, key)) throw new HTTPException(400, { message: "A path variable is missing." }); return encodeURIComponent(input.variables[key]); }); if (!route.startsWith("/") || route.startsWith("//")) throw new HTTPException(400, { message: "Contract paths must be origin-relative." });
  const base = new URL(input.targetUrl), url = new URL(route, base); if (url.origin !== base.origin || base.username || base.password) throw new HTTPException(400, { message: "Invalid fuzz target origin." });
  let schema: Record<string, unknown>, placement: FuzzPlan["placement"];
  if (input.method === "GET") { const parameters = [...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []), ...(Array.isArray(operation.parameters) ? operation.parameters : [])].map(object).filter(v => v.in === "query"); if (!parameters.length) throw new HTTPException(400, { message: "GET fuzzing needs explicit query parameters with schemas." }); schema = { type: "object", properties: Object.fromEntries(parameters.map(v => [String(v.name), object(v.schema)])), required: parameters.filter(v => v.required).map(v => String(v.name)), additionalProperties: false }; placement = "query"; }
  else { schema = object(object(object(object(operation.requestBody).content)["application/json"]).schema); placement = "body"; if (!Object.keys(schema).length) throw new HTTPException(400, { message: "This operation needs an explicit JSON request schema for fuzz generation." }); }
  const responseSchemas = Object.fromEntries(Object.entries(object(operation.responses)).flatMap(([status, response]) => { const schema = object(object(object(object(response).content)["application/json"]).schema); return Object.keys(schema).length ? [[status, schema]] : []; }));
  const plan: FuzzPlan = { schema, responseSchemas, documentHash: String(state.hash || hash(document)), method: input.method, url: url.toString(), headers: Object.fromEntries(Object.entries(input.headers).map(([key, value]) => [key, substitute(value)])), placement, seed: input.seed, cases: input.cases, shrinkSteps: input.shrinkSteps, secretValues: [...Object.values(input.variables), ...Object.entries(input.headers).filter(([key]) => /authorization|cookie|password|token|credential|secret|api.?key/i.test(key)).map(([,value]) => substitute(value))] }; validateFuzzPlan(plan); return plan;
}
export async function createQualityLabJob(workspaceId: string, actorId: string, raw: unknown) {
  const job = jobSchema.parse(raw);
  let input: unknown;
  switch (job.kind) {
    case "fuzz": input = await frozenFuzz(workspaceId, job.input); break;
    case "mutation-fixture": input = mutationFixtureSchema.parse(job.input); break;
    case "mutation-adapter": {
      const selected = mutationAdapterSchema.parse(job.input);
      if (!mutationProjectAllowed(workspaceId, selected.project)) throw new HTTPException(404, { message: "Mutation project is not configured for this workspace." });
      input = { ...selected, _workspaceId: workspaceId }; break;
    }
    case "localization": input = localizationSchema.parse(job.input); break;
    case "upgrade": {
      input = upgradeSchema.parse(job.input);
      const labels = (input as ReturnType<typeof upgradeSchema.parse>).versions.map(v => v.label);
      if (new Set(labels).size !== labels.length || labels.includes("rollback")) throw new HTTPException(400, { message: "Version labels must be distinct and cannot be rollback." });
      break;
    }
    case "zap": {
      const selected = zapSchema.parse(job.input);
      if (!zapAllowedOrigins(workspaceId).includes(new URL(selected.targetUrl).origin)) throw new HTTPException(404, { message: "ZAP target is not configured for this workspace." });
      if (!qualityEngineCapabilities(workspaceId).zap.configured) throw new HTTPException(409, { message: "A ZAP baseline command is not configured by an administrator." });
      input = { ...selected, _workspaceId: workspaceId }; break;
    }
    case "zap-active": {
      const selected = zapActiveSchema.parse(job.input);
      requireActiveZapTarget(workspaceId, selected.targetUrl);
      input = { ...selected, _workspaceId: workspaceId }; break;
    }
    case "network-scan": {
      const rawInput = object(job.input);
      if (Object.keys(rawInput).some(key => !["targetId", "authorized", "_scheduleId", "_dispatchId"].includes(key))) {
        throw new HTTPException(400, { message: "Invalid network scan request." });
      }
      const selected = networkScanSchema.parse({ targetId: rawInput.targetId, authorized: rawInput.authorized });
      const approved = getApprovedSecurityTargets(workspaceId).find(target => target.id === selected.targetId);
      const configHash = securityTargetConfigHash(workspaceId, selected.targetId);
      if (!approved || !configHash) throw new HTTPException(404, { message: "Network scan target is not configured for this workspace." });
      if (rawInput._scheduleId !== undefined &&
          (typeof rawInput._scheduleId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(rawInput._scheduleId))) {
        throw new HTTPException(400, { message: "Invalid scheduled scan reference." });
      }
      if (rawInput._dispatchId !== undefined &&
          (typeof rawInput._dispatchId !== "string" || !/^[a-f0-9-]{36}$/.test(rawInput._dispatchId))) {
        throw new HTTPException(400, { message: "Invalid scheduled scan occurrence." });
      }
      if (Boolean(rawInput._scheduleId) !== Boolean(rawInput._dispatchId)) {
        throw new HTTPException(400, { message: "Scheduled scan reference is incomplete." });
      }
      input = { ...selected, _workspaceId: workspaceId, _targetConfigHash: configHash,
        ...(rawInput._scheduleId ? { _scheduleId: rawInput._scheduleId,
          _dispatchId: rawInput._dispatchId } : {}) };
      await verifyNetworkScanApproval(workspaceId, actorId, object(input));
      break;
    }
  }
  if (["mutation-adapter", "zap", "zap-active"].includes(job.kind)) input = { ...object(input), _engineConfigHash: qualityEngineConfigHash(job.kind, input) };
  bounded(input); const encryptedInput = encryptSecret(JSON.stringify(input)), inputHash = hash(encryptedInput); const record = await createLabRecord({ workspaceId, createdById: actorId, kind: JOB, name: job.name, status: "queued", data: { jobKind: job.kind, encryptedInput, inputHash } }); await event(record, "job.queued", { kind: job.kind, inputHash }, actorId); if (accepting) void pump(); return publicRecord(record);
}
export async function reproduceQualityFailure(workspaceId: string, actorId: string, id: string, index: number) { const source = await getLabRecord(workspaceId, JOB, id), state = decode(source); if (state.jobKind !== "fuzz" || !state.encryptedReproductions || !Number.isInteger(index) || index < 0 || index > 9) throw new HTTPException(400, { message: "Choose a retained API counterexample." }); const cases = JSON.parse(decryptSecret(state.encryptedReproductions)) as Array<{value: unknown; valid: boolean}>; if (!cases[index]) throw new HTTPException(404, { message: "Counterexample not found." }); const input: FuzzPlan = { ...JSON.parse(decryptSecret(state.encryptedInput)), replay: cases[index], shrinkSteps: 0 }; const encryptedInput = encryptSecret(JSON.stringify(input)); const record = await createLabRecord({ workspaceId, createdById: actorId, kind: JOB, parentId: id, name: `Reproduce: ${source.name}`.slice(0,150), status: "queued", data: { jobKind: "fuzz", encryptedInput, inputHash: hash(encryptedInput) } }); await event(record, "counterexample.reproduced", { sourceJobId: id, failureIndex: index }, actorId); if (accepting) void pump(); return publicRecord(record); }
export async function qualityLabJob(workspaceId: string, id: string) { await expireQualityLabJobs(new Date(), workspaceId); return publicRecord(await getLabRecord(workspaceId, JOB, id)); }
export async function cancelQualityLabJob(workspaceId: string, actorId: string, id: string, version: number) { const record = await getLabRecord(workspaceId, JOB, id); if (!["queued", "running"].includes(record.status)) throw new HTTPException(409, { message: "Only queued/running jobs can be cancelled." }); const updated = await updateLabRecord(workspaceId, JOB, id, version, { status: record.status === "queued" ? "cancelled" : "cancelling" }); controllers.get(id)?.abort(new Error("Cancelled by user.")); await event(updated, "job.cancel_requested", {}, actorId); return publicRecord(updated); }
export async function expireQualityLabJobs(now = new Date(), workspaceId?: string) { const expired = await prisma.labRecord.findMany({ where: { kind: JOB, ...(workspaceId ? { workspaceId } : {}), status: { in: ["running", "cancelling"] }, expiresAt: { lte: now } }, take: 100 }); for (const record of expired) { const state = decode(record); await prisma.labRecord.updateMany({ where: { id: record.id, version: record.version, expiresAt: { lte: now } }, data: { version: { increment: 1 }, status: "interrupted", expiresAt: null, data: JSON.stringify({ ...state, finishedAt: now.toISOString(), cleanupRequired: ["upgrade", "zap", "zap-active", "mutation-adapter"].includes(state.jobKind), result: { gate: gate(false, "Execution lease expired; work was not replayed. Inspect external effects before another attempt.") } }) } }); controllers.get(record.id)?.abort(new Error("Execution lease expired.")); } }
export function runQualityLabJob(id: string) {
  return runOutsideMaintenance(() => executeJob(id));
}

async function executeJob(id: string) {
  const record = await prisma.$transaction(async tx => { const row = await tx.labRecord.findFirst({ where: { id, kind: JOB, status: "queued" } }); if (!row || await tx.labRecord.count({ where: { kind: JOB, status: { in: ["running", "cancelling"] }, expiresAt: { gt: new Date() } } }) >= 2 || await tx.labRecord.count({ where: { workspaceId: row.workspaceId, kind: JOB, status: { in: ["running", "cancelling"] }, expiresAt: { gt: new Date() } } })) return null; const state = { ...decode(row), operationId: randomUUID(), startedAt: new Date().toISOString() }; const changed = await tx.labRecord.updateMany({ where: { id, status: "queued", version: row.version }, data: { status: "running", version: { increment: 1 }, expiresAt: new Date(Date.now() + LEASE_MS), data: JSON.stringify(state) } }); return changed.count ? tx.labRecord.findUniqueOrThrow({ where: { id } }) : null; });
  if (!record) return; const state = decode(record), token = state.operationId!, controller = new AbortController(); controllers.set(id, controller); const input = JSON.parse(decryptSecret(state.encryptedInput)), secrets = secretsFor(input); let leaseOwned = true;
  const heartbeat = setInterval(() => { void prisma.labRecord.updateMany({ where: { id, kind: JOB, status: { in: ["running", "cancelling"] }, expiresAt: { gt: new Date() }, data: { contains: token } }, data: { expiresAt: new Date(Date.now() + LEASE_MS) } }).then(result => { if (!result.count) { leaseOwned = false; controller.abort(new Error("Execution ownership was lost.")); } else { void prisma.labRecord.findUnique({ where: { id }, select: { status: true } }).then(row => { if (row?.status === "cancelling") controller.abort(new Error("Cancelled by user.")); }); } }).catch(() => { leaseOwned = false; controller.abort(new Error("Heartbeat failed.")); }); }, 10000); heartbeat.unref();
  const timeout = setTimeout(() => controller.abort(new Error("Quality job time limit reached.")), 330000); let result: unknown, status = "completed";
  try {
  try { switch (state.jobKind) { case "fuzz": result = await executeFuzz(input, controller.signal, async () => { if (!await prisma.labRecord.findFirst({ where: { id, status: "running", expiresAt: { gt: new Date() }, data: { contains: token } }, select: { id: true } })) throw new Error("Execution ownership was lost before a fuzz request."); }); break; case "mutation-fixture": result = await executeMutationFixture(input); break; case "mutation-adapter": result = await executeMutationAdapter(input, controller.signal); break; case "localization": result = await executeLocalization(input, controller.signal); break; case "upgrade": result = await executeUpgrade(input, id, controller.signal, async journal => { const latest = await prisma.labRecord.findUniqueOrThrow({ where: { id } }); const changed = await prisma.labRecord.updateMany({ where: { id, version: latest.version, status: { in: ["running", "cancelling"] }, expiresAt: { gt: new Date() }, data: { contains: token } }, data: { version: { increment: 1 }, data: JSON.stringify({ ...decode(latest), journal }) } }); if (!changed.count) throw new Error("Upgrade execution ownership was lost before an adapter action."); }); break; case "zap": result = await executeZap(input, controller.signal); break; case "zap-active": await verifyActiveZapApproval(record.workspaceId, record.createdById, object(input)); result = await executeZapActive(input, controller.signal); break; case "network-scan": { const frozen = object(input); const selected = networkScanSchema.parse({ targetId: frozen.targetId, authorized: frozen.authorized }); if (frozen._workspaceId !== record.workspaceId || frozen._targetConfigHash !== securityTargetConfigHash(record.workspaceId, selected.targetId)) throw new Error("Network scan target configuration changed after dispatch; create a fresh job."); await verifyNetworkScanApproval(record.workspaceId, record.createdById, frozen); result = await executeSecurityNetworkScan(record.workspaceId, selected.targetId, controller.signal); break; } } }
  catch (error) { status = controller.signal.aborted ? "interrupted" : "error"; result = { gate: gate(false, publicError(error)), ...(error instanceof Error && /not configured|not start|unavailable/.test(error.message) ? { unavailable: true } : {}) }; }
  if (!leaseOwned) return; const latest = await prisma.labRecord.findUnique({ where: { id } }); if (!latest || !["running", "cancelling"].includes(latest.status) || decode(latest).operationId !== token || !latest.expiresAt || latest.expiresAt <= new Date()) return;
  if (latest.status === "cancelling") { status = "cancelled"; result = { ...object(result), gate: gate(false, "Execution was cancelled." ) }; }
  else if (state.jobKind === "zap-active" && controller.signal.aborted && status === "completed") { status = "interrupted"; result = { gate: gate(false, "Active scan execution was interrupted.") }; }
  let safe = sanitize(result, secrets); bounded(safe);
  let updated: LabRecord;
  if (state.jobKind === "network-scan" && status === "completed") {
    try {
      updated = await finalizeSecurityNetworkScanJob(record, latest, token,
        String(object(input)._targetConfigHash), result as SecurityNetworkScanResult, safe);
    } catch (error) {
      status = "error";
      safe = { gate: gate(false, publicError(error)) };
      updated = await updateLabRecord(record.workspaceId, JOB, id, latest.version, {
        status, expiresAt: null, data: { ...decode(latest), result: safe, finishedAt: new Date().toISOString() },
      });
    }
  } else {
    updated = await updateLabRecord(record.workspaceId, JOB, id, latest.version, { status, expiresAt: null, data: { ...decode(latest), ...(state.jobKind === "fuzz" && Array.isArray(object(result).failures) ? { encryptedReproductions: encryptSecret(JSON.stringify((object(result).failures as Array<Record<string, unknown>>).map(failure => ({ value: failure.minimized, valid: failure.valid })))) } : {}), ...(state.jobKind === "zap-active" && status !== "completed" ? { cleanupRequired: true } : {}), result: safe, finishedAt: new Date().toISOString() } });
  }
  await event(updated, "job.finished", { status, gate: object(safe).gate });
  } finally { clearInterval(heartbeat); clearTimeout(timeout); controllers.delete(id); }
}
function pump() {
  return runOutsideMaintenance(pumpJobs);
}

async function pumpJobs() { if (pumping || !accepting) return; pumping = true; try { await expireQualityLabJobs(); const queued = await prisma.labRecord.findMany({ where: { kind: JOB, status: "queued" }, orderBy: { createdAt: "asc" }, take: 20 }); for (const job of queued) { if (!accepting) break; if (!controllers.has(job.id)) void runQualityLabJob(job.id).catch(() => {}); } } finally { pumping = false; } }
export function startQualityLabWorker() { if (timer || process.env.QUALITY_LAB_WORKER_DISABLED === "1") return; accepting = true; timer = setInterval(() => void pump(), 2000); timer.unref(); void pump(); }
export async function stopQualityLabWorker() { accepting = false; if (timer) clearInterval(timer); timer = undefined; for (const controller of controllers.values()) controller.abort(new Error("Server is stopping.")); const deadline = Date.now() + 35000; while (controllers.size && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50)); }
