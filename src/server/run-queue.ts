import { attachFailure, completeRunErrors } from "./failure-clusters";
import { HTTPException } from "hono/http-exception";
import { MobileTargetChangedError, acquireMobileRunLease, renewMobileRunLease, expireMobileLeases } from "./device-lab";
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "./db";
import { ManagedDataBusyError, prepareRunData, refreshRunDataLease, requestRunDataCleanup } from "./managed-data";

export const CLAIM_LEASE_MS = 45_000;
export const MAX_DISPATCH_ATTEMPTS = 3;
export const clearRunClaimData = {
  workerClaimToken: null,
  workerClaimedAt: null,
  workerHeartbeatAt: null,
  workerLeaseExpiresAt: null,
} as const;

export type RunClaim = { runId: string; token: string; dispatchAttempts: number; mobile?: boolean };

export function runWorkerConcurrency(): number {
  return Math.min(Math.max(Number.parseInt(process.env.RUN_FLEET_MAX_WORKERS || process.env.RUN_WORKER_CONCURRENCY || "2", 10) || 2, 1), 32);
}

export function runClaimWhere(runId: string, token: string): Prisma.RunWhereInput {
  return { id: runId, workerClaimToken: token, workerLeaseExpiresAt: { gt: new Date() }, qualityFinalizedAt: null };
}

/** Hold a database write lock while validating ownership and persisting output. */
export async function withRunClaimWrite<T>(
  runId: string,
  token: string,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
  client: PrismaClient = prisma,
): Promise<T> {
  return client.$transaction(async (tx) => {
    const now = new Date();
    const owned = await tx.run.updateMany({
      where: runClaimWhere(runId, token),
      data: { workerHeartbeatAt: now, workerLeaseExpiresAt: new Date(now.getTime() + CLAIM_LEASE_MS) },
    });
    if (owned.count !== 1) throw new Error(`Run ${runId} worker lease was lost.`);
    return write(tx);
  });
}

// SQLite permits one writer. Concurrent interactive transactions on a small
// Prisma thread pool can block the writer that needs to finish. Queue only
// claim transactions in this process. The SQL enforces capacity across processes.
let claimTail: Promise<void> = Promise.resolve();

export function claimTransaction<T>(
  client: PrismaClient,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const result = claimTail.then(() => client.$transaction(work));
  // Return the original error to this caller, then let the next attempt proceed.
  claimTail = result.then(() => undefined, () => undefined);
  return result;
}

/** One SQLite statement reserves both the job and a global worker slot. */
export async function claimNextRun(
  client: PrismaClient = prisma,
  runId?: string,
): Promise<RunClaim | null> {
  const skipped: string[] = [];
  for (let attempt = 0; attempt < 25; attempt++) {
  const requestedRun = runId ? Prisma.sql`AND "id" = ${runId}` : Prisma.empty;
  const skippedRuns = skipped.length ? Prisma.sql`AND "id" NOT IN (${Prisma.join(skipped)})` : Prisma.empty;
  let candidateId: string | undefined, invalidManagedData = false;
  try { return await claimTransaction(client, async (tx) => {
  const now = new Date(), token = randomUUID(), expiresAt = new Date(now.getTime() + CLAIM_LEASE_MS);
  const rows = await tx.$queryRaw<Array<{ id: string; dispatchAttempts: number; mobileTarget: string | null; mobileDeviceId: string | null }>>(Prisma.sql`
    UPDATE "Run"
    SET "workerClaimToken" = ${token}, "workerClaimedAt" = ${now},
        "workerHeartbeatAt" = ${now}, "workerLeaseExpiresAt" = ${expiresAt},
        "dispatchAttempts" = "dispatchAttempts" + 1
    WHERE "id" = (
      SELECT "id" FROM "Run"
      WHERE "executionMode" = 'cloud' AND "status" = 'pending'
        AND "workerClaimToken" IS NULL AND "qualityFinalizedAt" IS NULL
        AND "dispatchAttempts" < ${MAX_DISPATCH_ATTEMPTS} ${requestedRun} ${skippedRuns}
        AND (SELECT COUNT(*) FROM "Run" AS tenantActive
          WHERE tenantActive."workspaceId" = "Run"."workspaceId" AND tenantActive."executionMode" = 'cloud'
            AND tenantActive."workerClaimToken" IS NOT NULL AND tenantActive."workerLeaseExpiresAt" > ${now}
            AND tenantActive."qualityFinalizedAt" IS NULL) < COALESCE((
          SELECT CAST(json_extract(policy."data", '$.maxWorkers') AS INTEGER) FROM "LabRecord" AS policy
          WHERE policy."workspaceId" = "Run"."workspaceId" AND policy."kind" = 'ops-fleet' AND policy."status" = 'active'
          ORDER BY policy."createdAt" DESC LIMIT 1
        ), ${runWorkerConcurrency()})
        AND ("mobileDeviceId" IS NULL OR EXISTS (
          SELECT 1 FROM "MobileDevice" AS d WHERE d."id" = "Run"."mobileDeviceId"
            AND d."workspaceId" = "Run"."workspaceId" AND d."enabled" = 1
            AND d."status" IN ('available', 'busy')
            AND (d."kind" = 'cloud' OR d."lastSeenAt" > ${new Date(now.getTime() - 120_000)})
            AND d."leaseToken" IS NULL
        ))
      ORDER BY
        (SELECT COUNT(*) FROM "Run" AS active WHERE active."workspaceId" = "Run"."workspaceId" AND active."executionMode" = 'cloud' AND active."workerClaimToken" IS NOT NULL AND active."workerLeaseExpiresAt" > ${now} AND active."qualityFinalizedAt" IS NULL),
        CASE WHEN "createdAt" < ${new Date(now.getTime() - 300_000)} THEN 0 ELSE 1 END,
        COALESCE((SELECT AVG(history."duration") FROM "Run" AS history WHERE history."flowId" = "Run"."flowId" AND history."duration" IS NOT NULL AND history."qualityFinalizedAt" IS NOT NULL), 60000), "createdAt", "id" LIMIT 1
    ) AND (
      SELECT COUNT(*) FROM "Run"
      WHERE "executionMode" = 'cloud' AND "workerClaimToken" IS NOT NULL AND "workerLeaseExpiresAt" > ${now}
        AND "qualityFinalizedAt" IS NULL
    ) < ${runWorkerConcurrency()}
    RETURNING "id", "dispatchAttempts", "mobileTarget", "mobileDeviceId"
  `);
  const row = rows[0];
  if (!row) return null;
  candidateId = row.id;
  if (row.mobileTarget && row.mobileDeviceId) await acquireMobileRunLease(tx, row.id);
  try { await prepareRunData(tx, row.id); } catch (error) { invalidManagedData = !(error instanceof ManagedDataBusyError); throw error; }
  return { runId: row.id, token, dispatchAttempts: row.dispatchAttempts, ...(row.mobileTarget ? { mobile: true } : {}) };
  }); } catch (error) {
    if ((error instanceof MobileTargetChangedError || invalidManagedData) && candidateId) {
      const message = error instanceof HTTPException ? error.message : "Managed test data configuration is invalid.";
      const changed = await completeRunErrors(client, { where: { id: candidateId, status: "pending", workerClaimToken: null }, data: { status: "error", finishedAt: new Date(), qualityFinalizedAt: new Date(), metrics: JSON.stringify({ executionError: message }) } });
      if (changed.count) { const { emitRunCompleted } = await import("./events/hooks"); await emitRunCompleted(candidateId).catch(() => console.error("[run-queue] Mobile target change notification failed.")); }
      if (runId) return null;
      skipped.push(candidateId); continue;
    }
    if (error instanceof HTTPException && error.status === 409) { if (!candidateId || runId) return null; skipped.push(candidateId); continue; }
    throw error;
  }
  }
  return null;
}

export function claimSpecificRun(runId: string): Promise<RunClaim | null> {
  return claimNextRun(prisma, runId);
}

export async function beginClaimedRun(runId: string, token: string): Promise<boolean> {
  const result = await prisma.run.updateMany({
    where: { ...runClaimWhere(runId, token), status: "pending" },
    data: { status: "running" },
  });
  return result.count === 1;
}

export async function refreshRunLease(runId: string, token: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const result = await tx.run.updateMany({ where: runClaimWhere(runId, token), data: { workerHeartbeatAt: now, workerLeaseExpiresAt: new Date(now.getTime() + CLAIM_LEASE_MS) } });
    if (!result.count) return false;
    const run = await tx.run.findUnique({ where: { id: runId }, select: { mobileTarget: true, deviceSessionToken: true } });
    const managed = await tx.runDataLease.findUnique({ where: { runId } });
    if (managed?.status === "active" && !await refreshRunDataLease(tx, runId, managed.token)) return false;
    if (run?.mobileTarget) return !!run.deviceSessionToken && await renewMobileRunLease(tx, runId, run.deviceSessionToken);
    return true;
  });
}

/** Recover only expired claims; ordinary queued work can wait without timing out. */
export async function recoverExpiredRunClaims(
  client: PrismaClient = prisma,
  now = new Date(),
  onFinalized?: (runId: string) => Promise<void>,
  workspaceId?: string,
): Promise<number> {
  const expired = await client.run.findMany({
    where: { ...(workspaceId ? { workspaceId } : {}), executionMode: "cloud", workerClaimToken: { not: null }, workerLeaseExpiresAt: { lte: now }, qualityFinalizedAt: null },
    select: { id: true, workerClaimToken: true, dispatchAttempts: true, status: true, mobileTarget: true, browserCloudTarget: true, deviceSessionToken: true, dataLease: { select: { token: true } } },
    take: 100,
  });
  let recovered = 0;
  const finalized: string[] = [];
  for (const run of expired) {
    // A finalizer can create retries and cluster counts; replaying its partial
    // effects is unsafe, so an interrupted finalization fails closed.
    const terminal = !["pending", "running"].includes(run.status);
    const exhausted = run.dispatchAttempts >= MAX_DISPATCH_ATTEMPTS || !!run.mobileTarget || !!run.browserCloudTarget || !!run.dataLease;
    const changed = await client.$transaction(async (tx) => {
      const result = await tx.run.updateMany({
        where: { id: run.id, workerClaimToken: run.workerClaimToken, workerLeaseExpiresAt: { lte: now }, qualityFinalizedAt: null },
        data: terminal || exhausted
          ? {
              ...clearRunClaimData,
              status: "error",
              finishedAt: now,
              qualityFinalizedAt: now,
              metrics: JSON.stringify({ executionError: terminal ? "Worker lease expired during quality finalization" : "Worker repeatedly stopped before completing execution" }),
            }
          : { ...clearRunClaimData, status: "pending", finishedAt: null, duration: null, metrics: "{}", accessibility: "{}", failureSignature: null, failureClusterId: null, visualReviewStatus: "not_required" },
      });
      if (result.count && (terminal || exhausted)) await attachFailure(tx, run.id);
      if (result.count && !terminal && !exhausted) {
        await tx.stepResult.deleteMany({ where: { runId: run.id } });
        await tx.healSuggestion.deleteMany({ where: { runId: run.id } });
        await tx.testCaseResult.deleteMany({ where: { runId: run.id } });
        await tx.runAnalysis.deleteMany({ where: { runId: run.id } });
      }
      if (result.count && run.mobileTarget && run.deviceSessionToken) {
        await tx.deviceSession.updateMany({ where: { runId: run.id, token: run.deviceSessionToken, status: "active" }, data: { expiresAt: now } });
        await tx.mobileDevice.updateMany({ where: { leaseRunId: run.id, leaseToken: run.deviceSessionToken }, data: { leaseExpiresAt: now } });
      }
      if (result.count && run.dataLease) await requestRunDataCleanup(tx, run.id, run.dataLease.token);
      return result.count;
    });
    recovered += changed;
    if (changed && (terminal || exhausted)) finalized.push(run.id);
  }
  if (expired.some((run) => run.mobileTarget)) await expireMobileLeases(client, now, workspaceId);
  // Deliver after database recovery and concurrently so a backlog of expired
  // workers cannot serially stall the queue on remote integration timeouts.
  if (onFinalized) await Promise.all(finalized.map((runId) => onFinalized(runId)
    .catch((error) => console.error(`[run-queue] recovery notification failed for ${runId}:`, error))));
  return recovered;
}

/** A child which exits before acknowledging completion remains recoverable. */
export async function expireRunClaim(runId: string, token: string): Promise<void> {
  const where = { id: runId, workerClaimToken: token, qualityFinalizedAt: null };
  // A normal exit has already released the claim. Avoid taking the writer
  // while the next job is dispatched. A late exit must still match the token.
  if (!await prisma.run.findFirst({ where, select: { id: true } })) return;
  await prisma.run.updateMany({ where, data: { workerLeaseExpiresAt: new Date(0) } });
}
