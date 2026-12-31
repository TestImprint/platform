import type { Prisma } from "@prisma/client";
import { setTimeout as delay } from "node:timers/promises";
import { HTTPException } from "hono/http-exception";
import { prisma, reportWriter } from "./db";

// A small upload can expand into many copies of saved definitions.
export function reserveSnapshotBytes(used: number, ...snapshots: string[]): number {
  for (const snapshot of snapshots) used += Buffer.byteLength(snapshot);
  if (used > 128 * 1024 * 1024) {
    throw new HTTPException(413, { message: "Saved snapshots exceed 128 MiB. Split this report into smaller batches with distinct report IDs." });
  }
  return used;
}

const importBusy = () => new HTTPException(503, { message: "Database busy. Retry this report with the same ID when the running jobs or imports finish." });
const waiting = new Set<() => void>();
let writing = false;
let yieldUntil = 0;

async function acquireWriter() {
  if (!writing) { writing = true; return; }
  await new Promise<void>((resolve, reject) => {
    const resume = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { waiting.delete(resume); reject(importBusy()); }, 15_000);
    waiting.add(resume);
  });
}

// SQLite does not guarantee FIFO among connections waiting for the writer.
// Drain the API queue and give a waiting worker's busy handler one retry
// interval between consecutive imports when there are live leases.
export async function reportTransaction<T>(write: (tx: Prisma.TransactionClient) => Promise<T>) {
  await acquireWriter();
  try {
    const remaining = yieldUntil - performance.now();
    if (remaining > 0) await delay(remaining);
    await prisma.$queryRaw`SELECT 1`;
    return await persistReport(write);
  } finally {
    const next = waiting.values().next().value;
    if (next) { waiting.delete(next); next(); }
    else writing = false;
  }
}

async function persistReport<T>(write: (tx: Prisma.TransactionClient) => Promise<T>) {
  const client = reportWriter();
  // Set this on the dedicated connection BEFORE BEGIN. Spilling dirty pages
  // mid-import can take an exclusive lock and prevent even read-only queries.
  await client.$executeRaw`PRAGMA cache_spill=OFF`;
  const first = await client.$transaction(async tx => {
    // BEGIN IMMEDIATE has reserved the writer. No worker can pick up a new
    // lease between this check and the commit. All workspaces share the lock.
    const now = new Date();
    const leased = await tx.labRecord.findFirst({
      // Data stream jobs keep the expiry inside their data.
      where: { status: { in: ["running", "cancelling"] }, OR: [{ expiresAt: { gt: now } }, { kind: "data-stream.job" }] },
      select: { id: true },
    }) ?? await tx.run.findFirst({
      where: { workerLeaseExpiresAt: { gt: now }, qualityFinalizedAt: null }, select: { id: true },
    }) ?? await tx.deviceSession.findFirst({
      where: { status: "active", expiresAt: { gt: now } }, select: { id: true },
    }) ?? await tx.runDataLease.findFirst({
      // Cleanup must record its outcome even after the run and device leases end.
      where: { status: "cleaning", cleanupClaimExpiresAt: { gt: now } }, select: { id: true },
    });
    if (!leased) return { result: await write(tx) };
    // Prisma sets the timeout before BEGIN. Release the reservation without
    // writing, then use a shorter atomic transaction when leases exist.
    const [busy] = await tx.$queryRaw<{ timeout: bigint }[]>`PRAGMA busy_timeout`;
    return { timeout: Math.min(10_000, Math.floor(Number(busy.timeout) * 0.75)) };
  }, { timeout: 120_000, maxWait: 15_000 });
  if (first.timeout === undefined) return first.result;
  if (!first.timeout) throw importBusy();
  try {
    return await client.$transaction(write, { timeout: first.timeout, maxWait: 15_000 });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "P2028") throw importBusy();
    throw error;
  } finally {
    yieldUntil = performance.now() + 125;
  }
}
