import { runOutsideMaintenance, updateMaintenanceActive } from "./update-maintenance";
import { memberAccess } from "./authorization";
import { prisma } from "./db";
import {
  launchSuiteRuns,
  SuiteRunLaunchError,
} from "./suite-runner";
import { postWebhookJson } from "./webhook";
import { emitScheduleFired } from "./events/hooks";
import { safeJson } from "./quality-intelligence";
import { isHosted } from "./deployment";
import { isManagedRunner } from "./hosted-runners";

let tickInFlight = false;
let timer: NodeJS.Timeout | null = null;

const DEFAULT_TICK_MS = 5_000;
const MAX_DUE_PER_TICK = 20;

function computeNextRunAt(base: Date, intervalMinutes: number): Date {
  return new Date(base.getTime() + intervalMinutes * 60_000);
}

export function processDueSchedules() {
  return runOutsideMaintenance(dispatchDueSchedules);
}

async function dispatchDueSchedules(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;

  try {
    const now = new Date();
    const due = await prisma.suiteSchedule.findMany({
      where: {
        active: true,
        nextRunAt: { lte: now },
      },
      include: {
        suite: {
          select: { id: true, name: true },
        },
      },
      orderBy: { nextRunAt: "asc" },
      take: MAX_DUE_PER_TICK,
    });

    for (const schedule of due) {
      if (await updateMaintenanceActive()) break;
      const member = await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: schedule.workspaceId, userId: schedule.userId } },
        select: { role: true, permissionOverrides: true },
      });
      const permissions = member ? memberAccess(member).permissions : [];
      const where = {
        id: schedule.id, active: true, updatedAt: schedule.updatedAt, nextRunAt: { lte: now },
      };
      // Keep schedules pinned to the runner the author selected. A removed
      // assignment must never silently turn into unmetered private execution.
      const executionConfig = safeJson<Record<string, unknown>>(schedule.executionConfig, {});
      const invalidRunner = isHosted() && (
        !schedule.privateLocationId || Boolean(schedule.webhookUrl) ||
        executionConfig.managedRunner !== isManagedRunner(schedule.workspaceId, schedule.privateLocationId)
      );
      // Pause only the version we inspected. A permitted teammate can edit and restart it.
      if (invalidRunner || !permissions.includes("schedules:manage") || !permissions.includes("runs:execute")) {
        await prisma.suiteSchedule.updateMany({ where, data: { active: false } });
        continue;
      }
      const claimed = await prisma.suiteSchedule.updateMany({
        where,
        data: {
          lastRunAt: now,
          nextRunAt: computeNextRunAt(now, schedule.intervalMinutes),
        },
      });
      if (claimed.count === 0) continue;

      try {
        const launched = await launchSuiteRuns({
          suiteId: schedule.suiteId,
          userId: schedule.userId,
          workspaceId: schedule.workspaceId,
          targetUrl: schedule.targetUrl,
          environment: schedule.environment,
          browser: schedule.browser,
          triggerSource: "schedule",
          executionMode: schedule.privateLocationId ? "private" : "cloud",
          privateLocationId: schedule.privateLocationId,
          suiteScheduleId: schedule.id,
          alertWebhookUrl: schedule.webhookUrl,
          environmentId: schedule.environmentId,
          executionConfig,
        });

        emitScheduleFired(schedule.id, launched.runs.map((r) => r.id));

        if (schedule.webhookUrl) {
          await postWebhookJson(schedule.webhookUrl, {
            event: "suite.run.started",
            suiteId: schedule.suiteId,
            suiteName: schedule.suite.name,
            scheduleId: schedule.id,
            runCount: launched.runs.length,
            runs: launched.runs,
            targetUrl: schedule.targetUrl,
            environment: schedule.environment,
            browser: schedule.browser,
            triggerSource: "schedule",
            executionMode: schedule.privateLocationId ? "private" : "cloud",
            privateLocationId: schedule.privateLocationId,
            timestamp: new Date().toISOString(),
          });
        }
      } catch (err) {
        console.error("[suite-scheduler] failed to launch scheduled suite run", err);
        if (schedule.webhookUrl) {
          await postWebhookJson(schedule.webhookUrl, {
            event: "suite.run.dispatch_failed",
            suiteId: schedule.suiteId,
            suiteName: schedule.suite.name,
            scheduleId: schedule.id,
            message:
              err instanceof SuiteRunLaunchError ? err.message : "Unexpected scheduler error",
            timestamp: new Date().toISOString(),
          });
        }
      }
    }
  } finally {
    tickInFlight = false;
  }
}

export function startSuiteScheduler(): void {
  if (process.env.SUITE_SCHEDULER_DISABLED === "1") {
    console.log("[suite-scheduler] disabled via SUITE_SCHEDULER_DISABLED=1");
    return;
  }
  if (timer) return;

  const tickMs = Math.max(
    5_000,
    Number.parseInt(process.env.SUITE_SCHEDULER_TICK_MS || `${DEFAULT_TICK_MS}`, 10) ||
      DEFAULT_TICK_MS,
  );

  timer = setInterval(() => {
    void processDueSchedules();
  }, tickMs);
  timer.unref();
  void processDueSchedules();
  console.log(`[suite-scheduler] started (tick ${tickMs}ms)`);
}

export function stopSuiteScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
