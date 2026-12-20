import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";
import { isHosted } from "./deployment";
import type { AppEnv } from "./middleware";

export async function updateFileExists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

// Always check the host-owned marker at admission time. An appliance may
// restart with the marker still set while the host checks readiness.
export async function updateMaintenanceActive() {
  const root = process.env.TESTIMPRINT_UPDATE_DIR;
  if (!root || isHosted()) return false;
  return updateFileExists(join(root, "status/maintenance")).catch(() => true);
}

// Register admitted work until it settles, including requests that started
// before the host set the marker and have not yet enqueued a database job.
let admitted = 0;
async function track<T>(work: () => Promise<T>) {
  admitted++;
  try { return await work(); } finally { admitted--; }
}

export async function runOutsideMaintenance<T>(work: () => Promise<T>) {
  if (!process.env.TESTIMPRINT_UPDATE_DIR || isHosted()) return work();
  // Include the asynchronous marker lookup in the admission count so a
  // concurrent readiness probe cannot report paused between lookup and work.
  return track(async () => {
    if (await updateMaintenanceActive()) return;
    return work();
  });
}

export function admittedUpdateWork() {
  return admitted;
}

export const guardUpdateMaintenance: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!process.env.TESTIMPRINT_UPDATE_DIR || isHosted() || ["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return next();
  return track(async () => {
    if (await updateMaintenanceActive()) {
      c.header("Retry-After", "30");
      return c.json({ error: "Appliance maintenance in progress. Try again shortly." }, 503);
    }
    return next();
  });
};
