import type { Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { prisma } from "./db";
import { isHosted } from "./deployment";
import { hostedRunnerLocationId } from "./hosted-runners";

function limit(name: string, fallback: number, maximum: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(raw) || Number(raw) > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}`);
  }
  return Number(raw);
}

function limits() {
  return {
    maxConcurrent: limit("TESTIMPRINT_HOSTED_MAX_CONCURRENT_RUNS", 1, 32),
    maxPending: limit("TESTIMPRINT_HOSTED_MAX_PENDING_RUNS", 25, 1000),
    maxRunMs: limit("TESTIMPRINT_HOSTED_MAX_RUN_SECONDS", 600, 3600) * 1000,
    monthlyLimitMs: limit("TESTIMPRINT_HOSTED_MONTHLY_RUN_MINUTES", 120, 1_500_000) * 60_000,
  };
}

export function validateHostedQuotas(): void {
  if (isHosted()) limits();
}

// Assign the whole run to its UTC claim month. An unfinished reservation
// becomes spent at its deadline, including when the agent disappears or
// the customer deletes the flow. No background task is needed for expiry.
export function hostedRunUsage(workspaceId: string, now = new Date()) {
  return prisma.$transaction(tx => readUsage(tx, workspaceId, now));
}

async function readUsage(tx: Prisma.TransactionClient, workspaceId: string, now: Date) {
  const year = now.getUTCFullYear(), month = now.getUTCMonth();
  const period = { gte: new Date(Date.UTC(year, month, 1)), lt: new Date(Date.UTC(year, month + 1, 1)) };
  const active = { workspaceId, finishedAt: null, deadlineAt: { gt: now } };
  const total = await tx.hostedRunUsage.aggregate({
    where: { workspaceId, startedAt: period }, _sum: { durationMs: true },
  });
  const reserved = await tx.hostedRunUsage.aggregate({
    where: { ...active, startedAt: period }, _sum: { durationMs: true },
  });
  const reservedMs = reserved._sum.durationMs ?? 0;
  return {
    ...limits(), month: now.toISOString().slice(0, 7), reservedMs,
    usedMs: (total._sum.durationMs ?? 0) - reservedMs,
    active: await tx.hostedRunUsage.count({ where: active }),
  };
}

/** Called before inserting a managed job or an entire matrix in the same transaction. */
export async function checkHostedRunQuota(workspaceId: string, count: number, tx: Prisma.TransactionClient): Promise<void> {
  if (!isHosted()) return;
  const privateLocationId = hostedRunnerLocationId(workspaceId);
  if (!privateLocationId) throw new HTTPException(403, { message: "No managed runner is configured for this workspace." });
  const usage = await readUsage(tx, workspaceId, new Date());
  if (usage.usedMs + usage.reservedMs >= usage.monthlyLimitMs) {
    throw new HTTPException(429, { message: "Monthly managed runner allowance is spent or reserved by active runs." });
  }
  const pending = await tx.run.count({ where: { workspaceId, privateLocationId, executionMode: "private", status: "pending" } });
  if (pending + count > usage.maxPending) {
    throw new HTTPException(429, { message: "Managed runner queue limit reached. Wait for queued runs to start or submit a smaller batch." });
  }
}

// Throwing rolls back the pending → running transition, leaving the job in
// the queue. The caller has already acquired SQLite's write lock on Run.
export class HostedCapacityBusy extends Error {}

export async function reserveHostedRun(tx: Prisma.TransactionClient, workspaceId: string, runId: string, now: Date) {
  const usage = await readUsage(tx, workspaceId, now);
  const durationMs = Math.min(usage.maxRunMs, usage.monthlyLimitMs - usage.usedMs - usage.reservedMs);
  if (usage.active >= usage.maxConcurrent || durationMs <= 0) throw new HostedCapacityBusy();
  const deadlineAt = new Date(now.getTime() + durationMs);
  await tx.hostedRunUsage.create({ data: { workspaceId, runId, startedAt: now, deadlineAt, durationMs } });
  return deadlineAt;
}

/** Keep evidence writes and heartbeats from extending a managed job's deadline. */
export async function boundedConnectorLease(tx: Prisma.TransactionClient, workspaceId: string, runId: string, expiry: Date) {
  if (!isHosted()) return expiry;
  const usage = await tx.hostedRunUsage.findUnique({ where: { runId, workspaceId }, select: { deadlineAt: true } });
  return usage && usage.deadlineAt < expiry ? usage.deadlineAt : expiry;
}

/** Called only inside the transaction accepting the winning completion. */
export async function finishHostedRun(tx: Prisma.TransactionClient, workspaceId: string, runId: string, finishedAt: Date, rejected = false) {
  const usage = await tx.hostedRunUsage.findUnique({ where: { runId, workspaceId } });
  if (!usage || usage.finishedAt) return;
  const durationMs = rejected ? 0 : Math.min(usage.durationMs, Math.max(1, finishedAt.getTime() - usage.startedAt.getTime()));
  await tx.hostedRunUsage.updateMany({
    where: { runId, workspaceId, finishedAt: null },
    data: { finishedAt, durationMs },
  });
}
