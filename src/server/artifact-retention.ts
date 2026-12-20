import { runOutsideMaintenance } from "./update-maintenance";
import { createArtifactStore } from "./artifact-storage";
import { prisma } from "./db";

const localRoot = process.env.SCREENSHOT_DIR || `${process.cwd()}/var/screenshots`;
const store = createArtifactStore({
  namespace: "screenshots",
  localRoot,
  localReference: "relative",
});

let timer: NodeJS.Timeout | null = null;
let running = false;

export async function cleanupExpiredArtifacts(now = new Date()): Promise<number> {
  return await runOutsideMaintenance(() => cleanup(now)) ?? 0;
}

async function cleanup(now: Date): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const expired = await prisma.artifact.findMany({
      where: { expiresAt: { lte: now } },
      orderBy: { expiresAt: "asc" },
      take: 250,
    });
    let removed = 0;
    for (const artifact of expired) {
      const reference = artifact.provider === "s3"
        ? `s3://${process.env.S3_BUCKET}/${artifact.key}`
        : artifact.key;
      try {
        await store.delete(reference);
        await prisma.artifact.delete({ where: { id: artifact.id } });
        removed += 1;
      } catch (error) {
        console.warn(`[retention] could not remove artifact ${artifact.id}:`, error);
      }
    }
    return removed;
  } finally {
    running = false;
  }
}

export function startArtifactRetention(): void {
  if (process.env.ARTIFACT_RETENTION_DISABLED === "1" || timer) return;
  const intervalMs = Math.max(
    Number.parseInt(process.env.ARTIFACT_RETENTION_INTERVAL_MS || "3600000", 10) || 3_600_000,
    60_000,
  );
  timer = setInterval(() => void cleanupExpiredArtifacts(), intervalMs);
  timer.unref();
  void cleanupExpiredArtifacts();
  console.log(`[retention] artifact cleanup started (every ${Math.round(intervalMs / 60_000)}m)`);
}

export function stopArtifactRetention(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
