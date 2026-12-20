import type { MiddlewareHandler } from "hono";
import { prisma } from "./db";
import type { AppEnv } from "./middleware";
import { redisHealth } from "./redis";
import { runQueueHealth } from "./run-launcher";
import { isHosted } from "./deployment";
import { admittedUpdateWork, updateMaintenanceActive } from "./update-maintenance";

const startedAt = Date.now();
let requestCount = 0;
let errorCount = 0;
let durationMsTotal = 0;

export const collectHttpMetrics: MiddlewareHandler<AppEnv> = async (c, next) => {
  const started = performance.now();
  try {
    await next();
  } finally {
    requestCount += 1;
    durationMsTotal += performance.now() - started;
    if (c.res.status >= 500) errorCount += 1;
  }
};

async function maintenanceHealth() {
  if (!process.env.TESTIMPRINT_UPDATE_DIR || isHosted()) return undefined;
  const paused = await updateMaintenanceActive();
  try {
    // A request may finish while handing work to a durable job. Sample
    // admissions before and after the queries so that handoff cannot look idle.
    const before = admittedUpdateWork();
    const [runs, jobs, devices] = await Promise.all([
      prisma.run.count({ where: { status: { in: ["pending", "running"] }, qualityFinalizedAt: null } }),
      prisma.labRecord.count({ where: {
        kind: { in: ["quality-lab-job", "data-stream.job", "browser-cloud.session",
          "service-contract-check", "service-load-run", "service-component-run"] },
        status: { in: ["running", "cancelling"] },
      } }),
      prisma.deviceSession.count({ where: { status: "active", expiresAt: { gt: new Date() } } }),
    ]);
    return { paused, active: Math.max(before, admittedUpdateWork()) + runs + jobs + devices };
  } catch {
    return { paused, active: null };
  }
}

export async function readiness() {
  let database = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    database = true;
  } catch {
    database = false;
  }
  const [redis, queue, maintenance] = await Promise.all([
    redisHealth(),
    runQueueHealth().catch(() => ({ configured: true, depth: null, active: null, expired: null, oldestSeconds: null })),
    maintenanceHealth(),
  ]);
  return {
    ready: database && redis.ready && (queue.depth !== null || !queue.configured),
    checks: { database, redis, queue, ...(maintenance ? { maintenance } : {}) },
  };
}

export async function prometheusMetrics(): Promise<string> {
  const queue = await runQueueHealth().catch(() => null);
  const uptime = (Date.now() - startedAt) / 1000;
  return [
    "# HELP testimprint_queue_readable Whether the durable execution queue could be inspected.",
    "# TYPE testimprint_queue_readable gauge",
    `testimprint_queue_readable ${queue ? 1 : 0}`,
    ...(queue ? [
      "# TYPE testimprint_queue_pending gauge",
      `testimprint_queue_pending ${queue.depth}`,
      "# TYPE testimprint_queue_oldest_seconds gauge",
      `testimprint_queue_oldest_seconds ${queue.oldestSeconds}`,
      "# TYPE testimprint_worker_active_leases gauge",
      `testimprint_worker_active_leases ${queue.active}`,
      "# TYPE testimprint_worker_expired_leases gauge",
      `testimprint_worker_expired_leases ${queue.expired}`,
    ] : []),
    "# HELP testimprint_uptime_seconds Process uptime in seconds.",
    "# TYPE testimprint_uptime_seconds gauge",
    `testimprint_uptime_seconds ${uptime.toFixed(3)}`,
    "# HELP testimprint_http_requests_total HTTP requests completed.",
    "# TYPE testimprint_http_requests_total counter",
    `testimprint_http_requests_total ${requestCount}`,
    "# HELP testimprint_http_errors_total HTTP 5xx responses.",
    "# TYPE testimprint_http_errors_total counter",
    `testimprint_http_errors_total ${errorCount}`,
    "# HELP testimprint_http_request_duration_ms_total Aggregate request duration.",
    "# TYPE testimprint_http_request_duration_ms_total counter",
    `testimprint_http_request_duration_ms_total ${durationMsTotal.toFixed(3)}`,
    "",
  ].join("\n");
}
