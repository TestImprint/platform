import type { LabRecord } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { securityTargetConfigHash } from "../lib/security-network-scan";
import { approvedHash, targetRevision } from "./security-target-approval";
import { memberAccess } from "./authorization";
import { prisma } from "./db";
import { isHosted } from "./deployment";
import { appendLabEvent, createLabRecord, getLabRecord, updateLabRecord } from "./lab-records";
import { createQualityLabJob } from "./quality-lab";
import { runOutsideMaintenance } from "./update-maintenance";

const KIND = "security-scan-schedule";
const PAGE_SIZE = 200;
const MAX_DUE_PER_TICK = 20;
const TICK_MS = 30_000;
const targetId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const intervalHours = z.number().int().min(24).max(720);
const name = z.string().trim().min(1).max(150);
const stateSchema = z.object({
  targetId, intervalHours, authorized: z.literal(true), targetConfigHash: z.string().min(1),
  approvedById: z.string().min(1).optional(),
  dispatchId: z.string().uuid().optional(),
  lastJobId: z.string().optional(), lastAttemptAt: z.string().optional(), pauseReason: z.string().optional(),
}).strict();
export const createSecurityScanScheduleSchema = z.object({
  targetId, intervalHours, authorized: z.literal(true), name: name.optional(), targetConfigHash: targetRevision,
}).strict();
export const updateSecurityScanScheduleSchema = z.object({
  version: z.number().int().positive(), status: z.enum(["active", "paused"]).optional(),
  intervalHours: intervalHours.optional(), targetId: targetId.optional(),
  authorized: z.literal(true).optional(), name: name.optional(), targetConfigHash: targetRevision,
}).strict().refine(value => Object.keys(value).some(key => key !== "version"), "Provide a schedule change.");

type ScheduleState = z.infer<typeof stateSchema>;
let timer: NodeJS.Timeout | undefined;
let tickInFlight = false;

function selfHostedOnly() {
  if (isHosted()) throw new HTTPException(404, { message: "Native scan schedules are unavailable in hosted deployments." });
}

function nextRun(now: Date, hours: number) {
  return new Date(now.getTime() + hours * 3_600_000);
}

function publicSchedule(record: LabRecord, actorId: string) {
  const state = decode(record);
  return {
    id: record.id, name: record.name, status: record.status, version: record.version,
    canResume: record.createdById === actorId,
    createdAt: record.createdAt, updatedAt: record.updatedAt, nextRunAt: record.expiresAt,
    targetId: state?.targetId, intervalHours: state?.intervalHours,
    lastJobId: state?.lastJobId, lastAttemptAt: state?.lastAttemptAt, pauseReason: state?.pauseReason,
  };
}

function decode(record: LabRecord): ScheduleState | null {
  try { return stateSchema.parse(JSON.parse(record.data)); } catch { return null; }
}

export async function listSecurityScanSchedules(workspaceId: string, actorId: string, cursor?: string) {
  selfHostedOnly();
  if (cursor !== undefined && !/^[a-zA-Z0-9_-]{1,128}$/.test(cursor)) {
    throw new HTTPException(400, { message: "Invalid schedule cursor." });
  }
  const after = cursor ? await getLabRecord(workspaceId, KIND, cursor) : null;
  const records = await prisma.labRecord.findMany({
    where: { workspaceId, kind: KIND, ...(after && { OR: [
      { createdAt: { lt: after.createdAt } },
      { createdAt: after.createdAt, id: { lt: after.id } },
    ] }) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: PAGE_SIZE + 1,
  });
  return {
    records: records.slice(0, PAGE_SIZE).map(record => publicSchedule(record, actorId)),
    ...(records.length > PAGE_SIZE && { nextCursor: records[PAGE_SIZE - 1].id }),
  };
}

export async function createSecurityScanSchedule(workspaceId: string, actorId: string, raw: unknown) {
  selfHostedOnly();
  const input = createSecurityScanScheduleSchema.parse(raw);
  const hash = approvedHash(workspaceId, input.targetId, input.targetConfigHash);
  const record = await createLabRecord({
    workspaceId, createdById: actorId, kind: KIND,
    name: input.name ?? `Network scan ${input.targetId}`, status: "active",
    expiresAt: nextRun(new Date(), input.intervalHours),
    data: { targetId: input.targetId, intervalHours: input.intervalHours, authorized: true, targetConfigHash: hash, approvedById: actorId },
  });
  await appendLabEvent({ workspaceId, recordId: record.id, authorId: actorId,
    kind: "schedule.created", data: { targetId: input.targetId, intervalHours: input.intervalHours } });
  return publicSchedule(record, actorId);
}

export async function updateSecurityScanSchedule(workspaceId: string, actorId: string, id: string, raw: unknown) {
  selfHostedOnly();
  const input = updateSecurityScanScheduleSchema.parse(raw);
  const record = await getLabRecord(workspaceId, KIND, id);
  const current = decode(record);
  if (!current) throw new HTTPException(409, { message: "Schedule configuration is invalid. Create a new schedule." });
  if (input.version !== record.version) throw new HTTPException(409, { message: "This record changed. Refresh it before trying again." });
  if ((input.authorized || input.status === "active" || input.targetId !== undefined || input.intervalHours !== undefined)
      && actorId !== record.createdById) {
    throw new HTTPException(403, { message: "Only the schedule creator can change or renew scan authorization." });
  }
  if (input.targetConfigHash !== undefined && !input.authorized) {
    throw new HTTPException(400, { message: "Confirm the target when providing a target revision." });
  }
  if ((input.targetId && input.targetId !== current.targetId || input.status === "active") && !input.authorized) {
    throw new HTTPException(400, { message: "Explicit authorization is required to select or resume a network scan target." });
  }
  const newTargetId = input.targetId ?? current.targetId;
  const newStatus = input.status ?? record.status;
  let hash = current.targetConfigHash;
  if (newStatus === "active" || input.targetId || input.authorized) {
    const configuredHash = approvedHash(workspaceId, newTargetId, input.targetConfigHash);
    if (configuredHash !== hash && !input.authorized) {
      throw new HTTPException(409, { message: "Target configuration changed. Authorize this schedule again." });
    }
    hash = configuredHash;
  }
  const newInterval = input.intervalHours ?? current.intervalHours;
  const reschedule = newStatus === "active" && (
    record.status !== "active" || input.intervalHours !== undefined || input.targetId !== undefined ||
    input.authorized === true || !record.expiresAt
  );
  const updated = await updateLabRecord(workspaceId, KIND, id, input.version, {
    ...(input.name && { name: input.name }), status: newStatus,
    expiresAt: newStatus === "active" ? reschedule ? nextRun(new Date(), newInterval) : record.expiresAt : null,
    data: { ...current, targetId: newTargetId, intervalHours: newInterval, targetConfigHash: hash,
      ...(input.authorized && { approvedById: actorId }),
      ...((reschedule || newStatus !== "active") && { dispatchId: undefined }),
      ...((newStatus !== record.status || input.authorized) && { pauseReason: undefined }) },
  });
  await appendLabEvent({ workspaceId, recordId: id, authorId: actorId,
    kind: newStatus === "paused" ? "schedule.paused" : "schedule.updated",
    data: { targetId: newTargetId, intervalHours: newInterval, status: newStatus } });
  return publicSchedule(updated, actorId);
}

async function pauseIfCurrent(record: LabRecord, now: Date, reason: string) {
  const state = decode(record);
  const changed = await prisma.labRecord.updateMany({
    where: { id: record.id, workspaceId: record.workspaceId, kind: KIND, status: "active",
      version: record.version, expiresAt: { lte: now } },
    data: { status: "paused", expiresAt: null, version: { increment: 1 },
      ...(state && { data: JSON.stringify({ ...state, pauseReason: reason }) }) },
  });
  if (changed.count) {
    try {
      await appendLabEvent({ workspaceId: record.workspaceId, recordId: record.id,
        kind: "schedule.paused", data: { reason } });
    } catch {
      // The paused state is authoritative even if its audit event fails.
    }
  }
  return changed.count > 0;
}

async function dispatchDue(now: Date) {
  if (tickInFlight || isHosted()) return { claimed: 0, enqueued: 0, paused: 0 };
  tickInFlight = true;
  const result = { claimed: 0, enqueued: 0, paused: 0 };
  try {
    const due = await prisma.labRecord.findMany({
      where: { kind: KIND, status: "active", expiresAt: { lte: now } },
      orderBy: { expiresAt: "asc" }, take: MAX_DUE_PER_TICK,
    });
    for (const schedule of due) {
      const state = decode(schedule);
      const member = schedule.createdById && await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: schedule.workspaceId, userId: schedule.createdById } },
        select: { role: true, permissionOverrides: true },
      });
      const permissions = member ? memberAccess(member).permissions : [];
      let validTarget = false;
      try {
        // Schedules created before authorizer binding must be confirmed again.
        validTarget = Boolean(state && state.approvedById === schedule.createdById
          && securityTargetConfigHash(schedule.workspaceId, state.targetId) === state.targetConfigHash);
      } catch {
        // A broken or removed approval pauses only this schedule.
      }
      if (!state || !schedule.createdById || !permissions.includes("quality:manage") || !permissions.includes("runs:execute") || !validTarget) {
        if (await pauseIfCurrent(schedule, now, !validTarget ? "Target approval or configuration changed." : "Schedule owner lost required permissions.")) result.paused++;
        continue;
      }
      const occurrenceId = randomUUID();
      const changed = await prisma.labRecord.updateMany({
        where: { id: schedule.id, workspaceId: schedule.workspaceId, kind: KIND,
          status: "active", version: schedule.version, expiresAt: { lte: now } },
        data: { version: { increment: 1 }, expiresAt: nextRun(now, state.intervalHours),
          data: JSON.stringify({ ...state, dispatchId: occurrenceId,
            lastAttemptAt: now.toISOString(), pauseReason: undefined }) },
      });
      if (!changed.count) continue;
      result.claimed++;
      let job;
      try {
        job = await createQualityLabJob(schedule.workspaceId, schedule.createdById, {
          name: `Scheduled ${schedule.name}`.slice(0, 150), kind: "network-scan",
          input: { targetId: state.targetId, authorized: true, _scheduleId: schedule.id,
            _dispatchId: occurrenceId },
        });
      } catch {
        const failed = await prisma.labRecord.updateMany({
          where: { id: schedule.id, workspaceId: schedule.workspaceId, kind: KIND,
            status: "active", version: schedule.version + 1 },
          data: { status: "paused", expiresAt: null, version: { increment: 1 },
            data: JSON.stringify({ ...state, lastAttemptAt: now.toISOString(), pauseReason: "Job dispatch failed." }) },
        });
        if (failed.count) result.paused++;
        continue;
      }
      result.enqueued++;
      // Preserve a concurrent pause or edit while recording the queued job link.
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          const current = await prisma.labRecord.findFirst({
            where: { id: schedule.id, workspaceId: schedule.workspaceId, kind: KIND },
          });
          if (!current) break;
          const latestState = decode(current);
          if (!latestState) break;
          const linked = await prisma.labRecord.updateMany({
            where: { id: current.id, workspaceId: current.workspaceId, kind: KIND, version: current.version },
            data: { version: { increment: 1 }, data: JSON.stringify({ ...latestState,
              lastAttemptAt: now.toISOString(), lastJobId: job.id }) },
          });
          if (linked.count) break;
        }
        await appendLabEvent({ workspaceId: schedule.workspaceId, recordId: schedule.id,
          kind: "schedule.enqueued", data: { jobId: job.id } });
      } catch {
        // The job remains queued; the next due claim is still in the future.
      }
    }
    return result;
  } finally {
    tickInFlight = false;
  }
}

export function tickSecurityScanSchedules(now = new Date()) {
  return runOutsideMaintenance(() => dispatchDue(now));
}

export function startSecurityScanScheduler() {
  if (timer || isHosted() || process.env.SECURITY_SCAN_SCHEDULER_DISABLED === "1") return;
  timer = setInterval(() => { void tickSecurityScanSchedules().catch(() => {}); }, TICK_MS);
  timer.unref();
  void tickSecurityScanSchedules().catch(() => {});
}

export function stopSecurityScanScheduler() {
  if (timer) clearInterval(timer);
  timer = undefined;
}
