/**
 * One-shot cleanup of stuck runs.
 *
 * Marks any pending run older than 30 minutes (or running run older than
 * 1 hour) as `error` with a clear errorMessage. Mirrors what the
 * `health-tick.ts` watchdog will do continuously going forward — this
 * script is just the manual catch-up so the dashboard isn't full of
 * forever-pending rows from before the watchdog existed.
 *
 * Usage: npx tsx scripts/cleanup-stuck-runs.ts
 */

import { PrismaClient } from "@prisma/client";

const p = new PrismaClient();

const PENDING_AFTER_MIN = 30;
const RUNNING_AFTER_MIN = 60;

const now = new Date();
const pendingCutoff = new Date(now.getTime() - PENDING_AFTER_MIN * 60_000);
const runningCutoff = new Date(now.getTime() - RUNNING_AFTER_MIN * 60_000);

const pendingResult = await p.run.updateMany({
  where: { status: "pending", createdAt: { lt: pendingCutoff } },
  data: { status: "error", finishedAt: now },
});
const runningResult = await p.run.updateMany({
  where: { status: "running", createdAt: { lt: runningCutoff } },
  data: { status: "error", finishedAt: now },
});

console.log(`Marked ${pendingResult.count} stuck pending runs as error`);
console.log(`Marked ${runningResult.count} stuck running runs as error`);

await p.$disconnect();
