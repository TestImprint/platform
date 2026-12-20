import { runOutsideMaintenance } from "./update-maintenance";
import { completeRunErrors } from "./failure-clusters";
import { expireMobileLeases } from "./device-lab";
import { isHosted } from "./deployment";
import { tickPlatformOps } from "./platform-ops";
import { sendDueReports } from "./studio/reporting";
import { recoverBrowserCloudSessions } from "./browser-cloud";
/**
 * Periodic health watchdog.
 *
 * Runs every 60s and:
 *  1. Marks private connectors as `offline` when their lastSeenAt is older
 *     than CONNECTOR_STALE_MS. Without this, a crashed connector keeps
 *     reporting "online" in the dashboard while quietly failing to claim
 *     anything.
 *  2. Recovers expired cloud-worker leases, while queued cloud work stays
 *     pending until capacity is available.
 *  3. Errors out old private runs and legacy unclaimed running work.
 *
 * Singleton — `startHealthWatchdog()` is idempotent so callers don't need
 * to coordinate. Disabled via HEALTH_TICK_DISABLED=1 (mostly for tests).
 */

import { prisma } from "./db";
import { recoverExpiredRunClaims } from "./run-queue";
import { recoverGitHubDispatches } from "./github-app";
import { syncDefectLinks } from "./defects";
import { recoverRunDataLeases } from "./managed-data";
import { drainManagedDataCleanup } from "./managed-data-cleanup";
import { clearRunClaimData } from "./run-queue";
import { reconcileStudioSessions } from "./device-studio";
import { recoverTestingServices } from "./testing-services";
import { expireInvestigationRecords } from "./investigation-lab";

const TICK_MS = 60_000;

// A connector heartbeats every ~30s, so 90s without one means it crashed.
const CONNECTOR_STALE_MS = 90_000;

// A run that's been pending longer than this likely has no claimer
// (no cloud runner spawned, or no private connector available).
const PENDING_TIMEOUT_MS = 30 * 60_000;

// A run that's been running longer than this had its runner die mid-flow.
// Most flows finish in <2 min, so 1h is generous and avoids killing slow
// but legitimate runs.
const RUNNING_TIMEOUT_MS = 60 * 60_000;

let timer: NodeJS.Timeout | null = null;
let tickInFlight = false;

async function tick(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;

  try {
    const now = new Date();
    if (isHosted()) {
      await prisma.hostedAuthChallenge.deleteMany({ where: { expiresAt: { lte: now } } });
    } else {
      await recoverExpiredRunClaims(prisma, now, async (runId) => {
        const { emitRunCompleted } = await import("./events/hooks");
        await emitRunCompleted(runId);
      });
      await expireMobileLeases(prisma, now);
      await recoverBrowserCloudSessions();
      await reconcileStudioSessions();
      await recoverTestingServices();
      await expireInvestigationRecords(now);
      void runOutsideMaintenance(() => tickPlatformOps()).catch(() => console.error("[health-tick] Platform operations reconciliation failed."));
      void runOutsideMaintenance(() => sendDueReports()).catch(() => console.error("[health-tick] Scheduled report delivery failed."));
    }
    await prisma.labRecord.deleteMany({ where: { kind: { in: ["run-telemetry", "application-traces"] }, expiresAt: { lte: now } } });
    const lostPrivate = await prisma.run.findMany({ where: { executionMode: "private", mobileTarget: null, workerClaimToken: { not: null }, workerLeaseExpiresAt: { lte: now }, qualityFinalizedAt: null }, select: { id: true, workerClaimToken: true } });
    for (const run of lostPrivate) {
      const changed = await completeRunErrors(prisma, { where: { id: run.id, workerClaimToken: run.workerClaimToken, workerLeaseExpiresAt: { lte: now }, qualityFinalizedAt: null }, data: { status: "error", qualityFinalizedAt: now, finishedAt: now, ...clearRunClaimData, metrics: JSON.stringify({ executionError: "Private connector execution lease expired." }) } });
      if (changed.count) { const { emitRunCompleted } = await import("./events/hooks"); await emitRunCompleted(run.id); }
    }
    if (!isHosted()) {
      await recoverRunDataLeases(prisma, now);
      void runOutsideMaintenance(() => drainManagedDataCleanup()).catch(() => console.error("[health-tick] Managed data cleanup will retry after recovery."));
      await recoverGitHubDispatches();
      void runOutsideMaintenance(() => syncDefectLinks());
    }

    // 1) Stale connectors → offline
    const connectorCutoff = new Date(now.getTime() - CONNECTOR_STALE_MS);
    const downed = await prisma.privateLocation.updateMany({
      where: {
        status: "online",
        OR: [
          { lastSeenAt: null },
          { lastSeenAt: { lt: connectorCutoff } },
        ],
      },
      data: { status: "offline" },
    });
    if (downed.count > 0) {
      console.log(`[health-tick] marked ${downed.count} connectors offline (no heartbeat in ${CONNECTOR_STALE_MS / 1000}s)`);
    }

    // 2) Stuck pending runs → error
    const pendingCutoff = new Date(now.getTime() - PENDING_TIMEOUT_MS);
    const stuckPending = await completeRunErrors(prisma, {
      where: { executionMode: "private", status: "pending", createdAt: { lt: pendingCutoff } },
      data: { status: "error", finishedAt: now, qualityFinalizedAt: now },
    });
    if (stuckPending.count > 0) {
      console.log(`[health-tick] errored ${stuckPending.count} stuck-pending runs (>${PENDING_TIMEOUT_MS / 60_000}m)`);
    }

    // 3) Stuck running runs → error
    const runningCutoff = new Date(now.getTime() - RUNNING_TIMEOUT_MS);
    const stuckRunning = await completeRunErrors(prisma, {
      where: { status: "running", workerClaimToken: null, createdAt: { lt: runningCutoff } },
      data: { status: "error", finishedAt: now, qualityFinalizedAt: now },
    });
    if (stuckRunning.count > 0) {
      console.log(`[health-tick] errored ${stuckRunning.count} stuck-running runs (>${RUNNING_TIMEOUT_MS / 60_000}m)`);
    }
  } catch (err) {
    console.error("[health-tick] error:", err instanceof Error ? err.message : err);
  } finally {
    tickInFlight = false;
  }
}

export function startHealthWatchdog(): void {
  if (process.env.HEALTH_TICK_DISABLED === "1") {
    console.log("[health-tick] disabled via HEALTH_TICK_DISABLED=1");
    return;
  }
  if (timer) return;
  timer = setInterval(() => {
    void runOutsideMaintenance(tick);
  }, TICK_MS);
  timer.unref();
  // Run once at boot so a server restart immediately reconciles state
  // rather than waiting up to 60s.
  void runOutsideMaintenance(tick);
  console.log(`[health-tick] started (tick ${TICK_MS}ms)`);
}

export function stopHealthWatchdog(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
