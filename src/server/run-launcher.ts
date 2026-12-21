import { runOutsideMaintenance, updateMaintenanceActive } from "./update-maintenance";
import { attachFailure } from "./failure-clusters";
import type { ChildProcess } from "node:child_process";
import { spawnFleetWorker, fleetCapacity } from "./platform-fleet";
import { prisma } from "./db";
import { isHosted } from "./deployment";
import { requestRunDataCleanup } from "./managed-data";
import { releaseMobileRunLease } from "./device-lab";
import { MAX_DISPATCH_ATTEMPTS, claimNextRun, expireRunClaim, recoverExpiredRunClaims, runWorkerConcurrency, clearRunClaimData, type RunClaim } from "./run-queue";

const POLL_MS = 300;
let pollTimer: NodeJS.Timeout | null = null;
let pollInFlight: Promise<void> | null = null;
let accepting = false;
const children = new Map<ChildProcess, RunClaim>();

async function spawnWorker(claim: RunClaim): Promise<void> {
  let child: ChildProcess;
  try { child = await spawnFleetWorker(claim); }
  catch {
    await prisma.$transaction(async (tx) => {
      const run = await tx.run.findFirst({ where: { id: claim.runId, workerClaimToken: claim.token, qualityFinalizedAt: null } });
      if (!run) return;
      const managed = await tx.runDataLease.findUnique({ where: { runId: run.id } });
      if (managed) await requestRunDataCleanup(tx, run.id, managed.token);
      if (run.deviceSessionToken) await releaseMobileRunLease(tx, run.id, run.deviceSessionToken);
      await tx.run.update({ where: { id: run.id }, data: { status: "error", finishedAt: new Date(), qualityFinalizedAt: new Date(), ...clearRunClaimData, metrics: JSON.stringify({ executionError: "Configured runner adapter is unavailable." }) } });
      await attachFailure(tx, run.id);
    });
    const { emitRunCompleted } = await import("./events/hooks"); await emitRunCompleted(claim.runId);
    return;
  }
  children.set(child, claim);
  let settled = false;
  const complete = () => {
    if (settled) return;
    settled = true;
    children.delete(child);
    void expireRunClaim(claim.runId, claim.token)
      .catch((error) => console.error("[run-queue] could not release exited worker:", error))
      .finally(() => { if (accepting) void pollQueue(); });
  };
  child.once("exit", complete);
  child.once("error", (error) => { console.error("[run-queue] worker failed to start:", error); complete(); });
}

// The Run row is the durable enqueue operation. This wakes the consumer;
// a restart or Redis outage cannot lose the pending job.
export function launchRunWorker(_runId: string): void {
  if (accepting) void pollQueue();
}

function pollQueue(): Promise<void> {
  if (pollInFlight) return pollInFlight;
  pollInFlight = runOutsideMaintenance(async () => {
    if (!accepting) return;
    await recoverExpiredRunClaims(prisma, new Date(), async (runId) => {
      const { emitRunCompleted } = await import("./events/hooks");
      await emitRunCompleted(runId);
    });
    // An empty SQLite UPDATE still takes a writer lock. Recover expired
    // leases first, then bound this poll to its snapshot of unclaimed work.
    // The atomic claim remains authoritative if other workers race us.
    const pending = await prisma.run.count({
      where: {
        executionMode: "cloud", status: "pending", qualityFinalizedAt: null,
        workerClaimToken: null, dispatchAttempts: { lt: MAX_DISPATCH_ATTEMPTS },
      },
    });
    if (!pending) return;
    const capacity = await fleetCapacity(pending) ?? runWorkerConcurrency();
    for (let i = 0; i < pending && accepting && children.size < capacity && !(await updateMaintenanceActive()); i++) {
      const claim = await claimNextRun();
      if (!claim) break;
      if (!accepting) { await expireRunClaim(claim.runId, claim.token); break; }
      await spawnWorker(claim);
    }
  }).catch((error) => {
    console.error("[run-queue] polling failed; pending work remains in the database:", error);
  }).finally(() => { pollInFlight = null; });
  return pollInFlight;
}

export function isRunQueueWorkerEnabled(): boolean {
  return accepting;
}

export function startRunQueueWorker(): Promise<void> | undefined {
  if (isHosted() || process.env.RUN_QUEUE_WORKER_DISABLED === "1" || pollTimer) return;
  accepting = true;
  pollTimer = setInterval(() => void pollQueue(), POLL_MS);
  pollTimer.unref();
  console.log(`[run-queue] database worker started (concurrency ${runWorkerConcurrency()})`);
  return pollQueue();
}

export async function stopRunQueueWorker(): Promise<void> {
  accepting = false;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  await pollInFlight;
  const configuredDrain = Number.parseInt(process.env.RUN_WORKER_DRAIN_MS || "20000", 10);
  const drainMs = Math.min(Math.max(Number.isFinite(configuredDrain) ? configuredDrain : 20_000, 0), 60_000);
  const deadline = Date.now() + drainMs;
  while (children.size && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await Promise.all([...children].map(async ([child, claim]) => {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { child.kill("SIGKILL"); }, 2_000);
      child.once("exit", () => { clearTimeout(timer); resolve(); });
      if (!child.kill("SIGTERM")) { clearTimeout(timer); resolve(); }
    });
    await expireRunClaim(claim.runId, claim.token);
  }));
}

export async function runQueueHealth() {
  const now = new Date();
  const [pending, active, expired] = await Promise.all([
    prisma.run.aggregate({
      where: { executionMode: "cloud", status: "pending", workerClaimToken: null, qualityFinalizedAt: null },
      _count: true, _min: { createdAt: true },
    }),
    prisma.run.count({ where: { workerClaimToken: { not: null }, workerLeaseExpiresAt: { gt: now }, qualityFinalizedAt: null } }),
    prisma.run.count({ where: { workerClaimToken: { not: null }, workerLeaseExpiresAt: { lte: now }, qualityFinalizedAt: null } }),
  ]);
  const oldest = pending._min.createdAt;
  return {
    configured: true, depth: pending._count, active, expired,
    oldestSeconds: oldest ? Math.max(0, Math.floor((now.getTime() - oldest.getTime()) / 1000)) : 0,
  };
}
