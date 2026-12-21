import "dotenv/config";
import { isHosted } from "./deployment";
import { validateHostedRunners } from "./hosted-runners";
import { validateHostedQuotas } from "./hosted-quotas";
import type { Server } from "node:http";
import { initializeTelemetry, shutdownTelemetry } from "./telemetry";

initializeTelemetry();

const [
  { serve },
  { app },
  { validateServerConfig },
  { startSuiteScheduler, stopSuiteScheduler },
  { startHealthWatchdog, stopHealthWatchdog },
  { attachCloudRecorder },
  { attachElementPicker },
  { startRunQueueWorker, stopRunQueueWorker },
  { startArtifactRetention, stopArtifactRetention },
  { closeRedis },
  { disconnectDatabase },
  { startQualityLabWorker, stopQualityLabWorker },
  { startDataStreamWorker, stopDataStreamWorker },
  { startSecurityScanScheduler, stopSecurityScanScheduler },
] = await Promise.all([
  import("@hono/node-server"),
  import("./app"),
  import("./config"),
  import("./suite-scheduler"),
  import("./health-tick"),
  import("./cloudRecorder"),
  import("./element-picker"),
  import("./run-launcher"),
  import("./artifact-retention"),
  import("./redis"),
  import("./db"),
  import("./quality-lab"),
  import("./data-streams"),
  import("./security-scan-schedules"),
]);

validateServerConfig();
validateHostedRunners();
validateHostedQuotas();

const port = parseInt(process.env.PORT || "3001");

const server = serve({ fetch: app.fetch, port }, () => {
  console.log(`Server running on http://localhost:${port}`);
});

// The hosted API never starts a browser or a local job worker. Browser
// sessions belong on a dedicated connector outside the API's trust boundary.
if (!isHosted()) {
  // Allow a large offline package to stream through the appliance proxy.
  // Keep the normal header timeout and every route's independent size limit.
  if (process.env.TESTIMPRINT_UPDATE_DIR) (server as Server).requestTimeout = 2 * 60 * 60 * 1000;
  attachCloudRecorder(server as Server);
  attachElementPicker(server as Server);
}

// A restored copy can already contain overdue work. Decide before starting
// any timers, including workers that poll immediately on startup.
if (!isHosted() && process.env.TESTIMPRINT_RESTORE_MODE === "1") {
  console.log("[server] Restore rehearsal mode active. Background workers and schedulers are disabled.");
} else {
  if (!isHosted()) {
    startRunQueueWorker();
    startQualityLabWorker();
    startSecurityScanScheduler();
    startDataStreamWorker();
  }
  startSuiteScheduler();
  startHealthWatchdog();
  startArtifactRetention();
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received; shutting down`);
  stopSuiteScheduler();
  stopSecurityScanScheduler();
  stopHealthWatchdog();
  await stopRunQueueWorker();
  stopArtifactRetention();
  await Promise.allSettled([stopQualityLabWorker(), stopDataStreamWorker()]);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await Promise.allSettled([disconnectDatabase(), closeRedis(), shutdownTelemetry()]);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void shutdown(signal).finally(() => process.exit(0));
  });
}
