import { memberAccess } from "./authorization";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, copyFile, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import { prisma } from "./db";
import { createLabRecord, getLabRecord, updateLabRecord, serializeLabRecord } from "./lab-records";
import { drainIntegrationOutbox } from "./platform-outbox";
import { getQualityVerdict } from "./quality-verdict";
import { launchSuiteRuns } from "./suite-runner";
import { encryptionStatus } from "./secret-crypto";
const exec = promisify(execFile);
export const backupPolicySchema = z.object({ name: z.string().min(1).max(200), intervalMinutes: z.number().int().min(15).max(10080).default(1440), enabled: z.boolean().default(false), drillEveryBackup: z.boolean().default(true) }).strict();
export const syntheticSchema = z.object({ name: z.string().trim().min(1).max(200), suiteId: z.string().min(1), targetUrl: z.string().url().max(2000), environmentId: z.string().min(1).optional(), intervalMinutes: z.number().int().min(5).max(1440).default(15), availabilityPercent: z.number().min(90).max(100).default(99.9), maxDurationMs: z.number().int().min(100).max(3600000).default(60000), windowHours: z.number().int().min(1).max(720).default(24), regions: z.array(z.object({ name: z.string().trim().min(1).max(80), locationId: z.string().min(1) }).strict()).min(1).max(20), enabled: z.boolean().default(false) }).strict();
export type SyntheticConfig = z.infer<typeof syntheticSchema>;
const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
async function sqlite(file: string, sql: string) { return (await exec(process.env.TESTIMPRINT_SQLITE_BIN || "sqlite3", ["-json", file, sql], { timeout: 120000, maxBuffer: 16 * 1024 * 1024 })).stdout.trim(); }
function sourceDatabase() { const raw = process.env.DATABASE_URL || ""; if (!raw.startsWith("file:")) throw new HTTPException(503, { message: "Online backup adapter currently supports SQLite only." }); return path.resolve(raw.slice(5).split("?")[0].startsWith("/") ? raw.slice(5).split("?")[0] : path.join("prisma", raw.slice(5).split("?")[0])); }
async function backupRoot() { const root = process.env.TESTIMPRINT_BACKUP_DIR; if (!root || !path.isAbsolute(root)) throw new HTTPException(503, { message: "Set an absolute operator-owned TESTIMPRINT_BACKUP_DIR to enable backups." }); await mkdir(root, { recursive: true, mode: 0o700 }); return root; }
async function databaseCounts(file: string) { const tables = JSON.parse(await sqlite(file, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) as Array<{ name: string }>; const counts: Record<string, number> = {}; for (const { name } of tables) { if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error("Unsupported table identifier."); const result = JSON.parse(await sqlite(file, `SELECT COUNT(*) AS count FROM "${name}"`)) as Array<{ count: number }>; counts[name] = result[0].count; } return counts; }
async function verifyDatabase(file: string) { const integrity = await sqlite(file, "PRAGMA integrity_check"); if (!integrity.includes('"integrity_check":"ok"')) throw new Error("SQLite integrity check failed."); const foreignKeys = await sqlite(file, "PRAGMA foreign_key_check"); if (foreignKeys && foreignKeys !== "[]") throw new Error("Foreign key verification failed."); return databaseCounts(file); }
export async function createOnlineBackup(workspaceId: string, userId: string, drill = true) {
  const root = await backupRoot(), fileName = `backup-${randomUUID()}.sqlite`, file = path.join(root, fileName);
  try {
    await sqlite(sourceDatabase(), `VACUUM INTO ${quote(file)}`);
    const counts = await verifyDatabase(file), bytes = await readFile(file), checksum = createHash("sha256").update(bytes).digest("hex");
    const record = await createLabRecord({ workspaceId, createdById: userId, kind: "ops-backup", name: "Verified database backup", status: "verified", data: { fileName, checksum, bytes: bytes.length, tableCount: Object.keys(counts).length, counts, createdAt: new Date().toISOString(), scope: "server-database" } });
    if (drill) { try { await drillBackup(workspaceId, userId, record.id); } catch { return prisma.labRecord.findUniqueOrThrow({ where: { id: record.id } }); } }
    return prisma.labRecord.findUniqueOrThrow({ where: { id: record.id } });
  } catch { await rm(file, { force: true }); throw new HTTPException(503, { message: "Backup or integrity verification failed. No restore was applied to the live database." }); }
}
export async function drillBackup(workspaceId: string, userId: string, id: string) {
  const record = await getLabRecord(workspaceId, "ops-backup", id), data = JSON.parse(record.data) as { fileName: string; checksum: string; counts: Record<string, number> };
  if (!/^backup-[a-f0-9-]+\.sqlite$/.test(data.fileName)) throw new Error("Invalid backup reference.");
  const root = await backupRoot(), source = path.join(root, data.fileName), scratch = path.join(root, `drill-${randomUUID()}.sqlite`);
  try {
    if (createHash("sha256").update(await readFile(source)).digest("hex") !== data.checksum) throw new Error("Backup checksum mismatch.");
    await copyFile(source, scratch); const counts = await verifyDatabase(scratch);
    if (JSON.stringify(counts) !== JSON.stringify(data.counts)) throw new Error("Restore row counts differ.");
    await sqlite(scratch, "BEGIN; CREATE TABLE __testimprint_drill (id TEXT); INSERT INTO __testimprint_drill VALUES ('restore-write-probe'); ROLLBACK;");
    await prisma.labEvent.create({ data: { workspaceId, recordId: id, kind: "restore-drill", authorId: userId, data: JSON.stringify({ status: "passed", checksum: data.checksum, tableCount: Object.keys(counts).length, verifiedAt: new Date().toISOString(), liveDatabaseChanged: false }) } });
    await updateLabRecord(workspaceId, record.kind, id, record.version, { status: "drilled", data: { ...data, lastDrillAt: new Date().toISOString(), lastDrillStatus: "passed" } });
    return { status: "passed", tableCount: Object.keys(counts).length, liveDatabaseChanged: false };
  } catch { await prisma.labEvent.create({ data: { workspaceId, recordId: id, kind: "restore-drill", authorId: userId, data: JSON.stringify({ status: "failed", liveDatabaseChanged: false }) } }); await updateLabRecord(workspaceId, record.kind, id, record.version, { status: "drill-failed", data: { ...data, lastDrillAt: new Date().toISOString(), lastDrillStatus: "failed" } }).catch(() => {}); throw new HTTPException(503, { message: "Restore drill failed. The live database was not changed." }); }
  finally { await rm(scratch, { force: true }); }
}
export function publicOpsRecord(record: Parameters<typeof serializeLabRecord>[0]) { const result = serializeLabRecord(record); if (record.kind === "ops-backup") { const { counts: _counts, fileName: _fileName, ...safe } = result.data; void _counts; void _fileName; result.data = safe; } return result; }
export async function validateSynthetic(workspaceId: string, config: SyntheticConfig) {
  const target = new URL(config.targetUrl); if (target.username || target.password || !["http:", "https:"].includes(target.protocol) || /token|password|secret|key/i.test(target.search)) throw new HTTPException(400, { message: "Use an HTTP(S) journey URL without credentials or secret query parameters." });
  if (!await prisma.suite.findFirst({ where: { id: config.suiteId, workspaceId } })) throw new HTTPException(404, { message: "Suite not found." });
  if (config.environmentId && !await prisma.environment.findFirst({ where: { id: config.environmentId, workspaceId } })) throw new HTTPException(404, { message: "Environment not found." });
  if (new Set(config.regions.map((region) => region.locationId)).size !== config.regions.length || await prisma.privateLocation.count({ where: { workspaceId, id: { in: config.regions.map((region) => region.locationId) }, active: true } }) !== config.regions.length) throw new HTTPException(400, { message: "Choose distinct active connectors in this workspace for regions." });
}
export async function runSynthetic(workspaceId: string, userId: string, id: string, version: number) {
  const record = await getLabRecord(workspaceId, "ops-synthetic", id), config = syntheticSchema.parse(JSON.parse(record.data)); await validateSynthetic(workspaceId, config);
  const maintenance = await prisma.labRecord.findFirst({ where: { workspaceId, kind: "ops-maintenance", parentId: id, status: "active", expiresAt: { gt: new Date() } } });
  if (maintenance) throw new HTTPException(409, { message: "This journey is in a maintenance window." });
  if (record.status === "dispatching") throw new HTTPException(409, { message: "This journey is already dispatching." });
  const next = new Date(Date.now() + config.intervalMinutes * 60_000);
  const reserved = await updateLabRecord(workspaceId, record.kind, id, version, { status: "dispatching", expiresAt: next });
  const samples = [];
  try {
    for (const region of config.regions) {
      const location = await prisma.privateLocation.findFirst({ where: { id: region.locationId, workspaceId, active: true, status: "online", lastSeenAt: { gt: new Date(Date.now() - 90000) } } });
      if (!location) { samples.push(await createLabRecord({ workspaceId, createdById: userId, parentId: id, kind: "ops-synthetic-sample", name: region.name, status: "unavailable", data: { region: region.name, runIds: [], reason: "Regional connector is offline.", observedAt: new Date().toISOString() } })); continue; }
      const result = await launchSuiteRuns({ workspaceId, userId, suiteId: config.suiteId, targetUrl: config.targetUrl, environment: "synthetic", browser: "chromium", triggerSource: "schedule", executionMode: "private", privateLocationId: location.id, environmentId: config.environmentId, executionConfig: { browsers: ["chromium"], maxRuns: 100 }, selectionMetadata: { syntheticId: id, region: region.name } });
      samples.push(await createLabRecord({ workspaceId, createdById: userId, parentId: id, kind: "ops-synthetic-sample", name: region.name, status: "pending", data: { region: region.name, runIds: result.runs.map((run) => run.id), batchId: result.batchId, observedAt: new Date().toISOString() } }));
    }
    await updateLabRecord(workspaceId, record.kind, id, reserved.version, { status: config.enabled ? "active" : "paused" });
    return { samples: samples.map(publicOpsRecord) };
  } catch { await updateLabRecord(workspaceId, record.kind, id, reserved.version, { status: "error" }); throw new HTTPException(503, { message: "Journey dispatch did not complete. Check regional connector availability; recorded samples remain visible." }); }
}
export async function syntheticSlo(workspaceId: string, id: string) {
  const record = await getLabRecord(workspaceId, "ops-synthetic", id), config = syntheticSchema.parse(JSON.parse(record.data));
  const where = { workspaceId, parentId: id, kind: "ops-synthetic-sample", createdAt: { gte: new Date(Date.now() - config.windowHours * 3600000) }, status: { in: ["passed", "failed", "unavailable"] } };
  const [counts, evidence] = await Promise.all([prisma.labRecord.groupBy({ by: ["status"], where, _count: { id: true } }), prisma.labRecord.findMany({ where, orderBy: { createdAt: "desc" }, take: 100 })]);
  const samples = counts.reduce((sum, row) => sum + row._count.id, 0), success = counts.find((row) => row.status === "passed")?._count.id || 0, availability = samples ? success / samples * 100 : null;
  const errorBudget = 100 - config.availabilityPercent, observedFailure = availability === null ? null : 100 - availability;
  return { samples, passed: success, availabilityPercent: availability, targetPercent: config.availabilityPercent, windowHours: config.windowHours, burnRate: observedFailure === null ? null : errorBudget === 0 ? observedFailure ? null : 0 : observedFailure / errorBudget, breached: availability !== null && availability < config.availabilityPercent, evidence: evidence.map(publicOpsRecord) };
}
async function reconcileSynthetics() {
  const rows = await prisma.labRecord.findMany({ where: { kind: "ops-synthetic-sample", status: "pending" }, take: 100 });
  for (const row of rows) {
    const data = JSON.parse(row.data) as { runIds: string[] }, parent = await getLabRecord(row.workspaceId, "ops-synthetic", row.parentId!); const config = syntheticSchema.parse(JSON.parse(parent.data));
    const results = await Promise.all(data.runIds.map((id) => getQualityVerdict(row.workspaceId, id)));
    if (results.some((verdict) => !verdict || verdict.status === "pending")) continue;
    const runs = await prisma.run.findMany({ where: { id: { in: data.runIds }, workspaceId: row.workspaceId }, select: { id: true, duration: true, qualityFinalizedAt: true } });
    if (runs.some((run) => !run.qualityFinalizedAt)) continue;
    const passed = data.runIds.length > 0 && results.every((verdict) => verdict?.status === "passed") && runs.every((run) => run.duration !== null && run.duration <= config.maxDurationMs);
    await updateLabRecord(row.workspaceId, row.kind, row.id, row.version, { status: passed ? "passed" : "failed", data: { ...data, verdicts: results, durations: runs.map((run) => ({ runId: run.id, durationMs: run.duration })), evaluatedAt: new Date().toISOString() } });
  }
  const policies = await prisma.labRecord.findMany({ where: { kind: "ops-synthetic" }, take: 100 });
  for (const policy of policies) {
    const slo = await syntheticSlo(policy.workspaceId, policy.id), open = await prisma.labRecord.findFirst({ where: { workspaceId: policy.workspaceId, parentId: policy.id, kind: "ops-incident", status: "open" } });
    if (slo.breached && !open) await prisma.$transaction(async (tx) => {
      // Serialize incident creation across API replicas with the policy CAS.
      if (!(await tx.labRecord.updateMany({ where: { id: policy.id, workspaceId: policy.workspaceId, version: policy.version }, data: { version: { increment: 1 } } })).count) return;
      if (await tx.labRecord.findFirst({ where: { workspaceId: policy.workspaceId, parentId: policy.id, kind: "ops-incident", status: "open" } })) return;
      await tx.labRecord.create({ data: { workspaceId: policy.workspaceId, parentId: policy.id, kind: "ops-incident", name: `SLO breach: ${policy.name}`.slice(0, 200), status: "open", data: JSON.stringify({ availabilityPercent: slo.availabilityPercent, targetPercent: slo.targetPercent, sampleIds: slo.evidence.map((sample) => sample.id) }) } });
    });
    if (!slo.breached && open && slo.samples) await updateLabRecord(open.workspaceId, open.kind, open.id, open.version, { status: "recovered" });
  }
}
let ticking = false;
export async function tickPlatformOps() {
  if (ticking) return; ticking = true;
  try {
    await drainIntegrationOutbox(); await reconcileSynthetics();
    // A crash can leave a side effect uncertain: report it rather than replaying
    // a Git push or journey dispatch with no durable acknowledgement.
    const stale = await prisma.labRecord.findMany({ where: { kind: { in: ["ops-git", "ops-synthetic"] }, status: { in: ["syncing", "dispatching"] }, updatedAt: { lt: new Date(Date.now() - 180000) } }, take: 100 });
    for (const row of stale) { try { await updateLabRecord(row.workspaceId, row.kind, row.id, row.version, { status: "error" }); await prisma.labEvent.create({ data: { workspaceId: row.workspaceId, recordId: row.id, kind: "operation-interrupted", data: JSON.stringify({ message: "Worker stopped before acknowledgement. Inspect the external state before explicitly retrying." }) } }); } catch { /* A live owner won the CAS. */ } }
    const due = await prisma.labRecord.findMany({ where: { kind: { in: ["ops-synthetic", "ops-backup-policy"] }, status: "active", OR: [{ expiresAt: null }, { expiresAt: { lte: new Date() } }] }, take: 20 });
    for (const record of due) {
      try {
        const member = record.createdById && await prisma.workspaceMember.findUnique({
          where: { workspaceId_userId: { workspaceId: record.workspaceId, userId: record.createdById } },
          select: { role: true, permissionOverrides: true },
        });
        const permissions = member ? memberAccess(member).permissions : [];
        if (!permissions.includes("operations:manage") || (record.kind === "ops-synthetic" && !permissions.includes("runs:execute"))) {
          await updateLabRecord(record.workspaceId, record.kind, record.id, record.version, { status: "paused" });
          continue;
        }
        if (record.kind === "ops-synthetic") {
          const maintenance = await prisma.labRecord.findFirst({ where: { workspaceId: record.workspaceId, parentId: record.id, kind: "ops-maintenance", status: "active", expiresAt: { gt: new Date() } }, orderBy: { expiresAt: "desc" } });
          if (maintenance) { await updateLabRecord(record.workspaceId, record.kind, record.id, record.version, { expiresAt: maintenance.expiresAt }); continue; }
          await runSynthetic(record.workspaceId, record.createdById!, record.id, record.version);
        }
        else { const config = backupPolicySchema.parse(JSON.parse(record.data)); const owned = await updateLabRecord(record.workspaceId, record.kind, record.id, record.version, { expiresAt: new Date(Date.now() + config.intervalMinutes * 60000) }); await createOnlineBackup(record.workspaceId, record.createdById!, config.drillEveryBackup); await prisma.labEvent.create({ data: { workspaceId: record.workspaceId, recordId: record.id, kind: "backup-scheduled", data: JSON.stringify({ version: owned.version, status: "verified" }) } }); }
      } catch { await prisma.labEvent.create({ data: { workspaceId: record.workspaceId, recordId: record.id, kind: "scheduled-operation-failed", data: JSON.stringify({ status: "failed", adapter: record.kind, at: new Date().toISOString() }) } }).catch(() => {}); }
    }
  } finally { ticking = false; }
}
export async function platformOpsCapabilities() {
  let git = false, container = false; try { await exec(process.env.TESTIMPRINT_GIT_BIN || "git", ["--version"], { timeout: 3000 }); git = true; } catch { /* unavailable */ }
  try { if (process.env.TESTIMPRINT_RUNNER_IMAGE && process.env.TESTIMPRINT_RUNNER_DATABASE_DIR) { await exec(process.env.TESTIMPRINT_CONTAINER_BIN || "docker", ["version", "--format", "{{.Server.Version}}"], { timeout: 3000 }); container = true; } } catch { /* unavailable */ }
  let backup = false; try { if (process.env.TESTIMPRINT_BACKUP_DIR) { await exec(process.env.TESTIMPRINT_SQLITE_BIN || "sqlite3", ["--version"], { timeout: 3000 }); backup = true; } } catch { /* unavailable */ }
  return { git: { available: git, adapter: "local-git", remoteAdapters: Object.keys(process.env).filter((key) => key.startsWith("TESTIMPRINT_GIT_REMOTE_")).map((key) => key.slice("TESTIMPRINT_GIT_REMOTE_".length)) }, outbox: { available: true, maxAttempts: 8, delivery: "at-least-once; stable Idempotency-Key" }, fleet: { process: true, container, persistence: "SQLite single-host shared directory; private connectors may be remote" }, secrets: { ...encryptionStatus(), vaultConfigured: !!process.env.TESTIMPRINT_VAULT_ADDR && !!process.env.TESTIMPRINT_VAULT_TOKEN }, backups: { available: backup, adapter: "sqlite-vacuum-into" }, synthetics: { available: true, adapter: "registered-regional-private-connectors" } };
}
