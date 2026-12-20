/**
 * Filesystem-backed storage for per-step screenshot PNGs.
 *
 * Mirrors `snapshot-storage.ts`: same single-host strategy, same future
 * S3/R2 swap point. Screenshots are stored uncompressed as PNGs because
 * pixelmatch needs raw RGBA buffers anyway and PNG is the natural format
 * for that — gzipping a PNG saves ~3% which isn't worth the CPU.
 *
 * Layout:
 *   {SCREENSHOT_DIR}/{workspaceId}/{runId}/step-{index}.png
 *   {SCREENSHOT_DIR}/{workspaceId}/diffs/{runId}/step-{index}.png
 */

import { rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, isAbsolute, relative, resolve } from "node:path";
import { createArtifactStore } from "./artifact-storage";
import { prisma } from "./db";

const SCREENSHOT_DIR =
  process.env.SCREENSHOT_DIR || join(process.cwd(), "var", "screenshots");
const screenshotStore = createArtifactStore({
  namespace: "screenshots",
  localRoot: SCREENSHOT_DIR,
  localReference: "relative",
});

function resolveStoredPath(...segments: string[]): string {
  const root = resolve(SCREENSHOT_DIR);
  const target = resolve(root, ...segments);
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("Screenshot path is outside the configured storage directory");
  }
  return target;
}

// Cap individual PNGs at 8 MB. A 1280x720 24-bit PNG sits around 1.5 MB
// for typical web content; the cap protects us from accidentally storing a
// 4K full-page capture.
export const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;

export type WrittenPath = {
  path: string;
  relPath: string;
  byteSize: number;
  provider: "local" | "s3";
  key: string;
  checksum: string;
};

/**
 * Write a step screenshot to disk and return its path. The caller persists
 * `relPath` (relative to SCREENSHOT_DIR) on the StepResult row so storage
 * can be relocated later without a DB migration.
 */
export async function writeStepScreenshot(
  workspaceId: string,
  runId: string,
  stepIndex: number,
  png: Buffer,
  claimToken?: string,
): Promise<WrittenPath> {
  if (png.byteLength > MAX_SCREENSHOT_BYTES) {
    throw new Error(
      `Screenshot exceeds ${MAX_SCREENSHOT_BYTES} bytes (${png.byteLength}).`,
    );
  }
  const generation = claimToken ? `-${createHash("sha256").update(claimToken).digest("hex").slice(0, 16)}` : "";
  const relPath = join(workspaceId, runId, `step-${stepIndex}${generation}.png`);
  const stored = await screenshotStore.put(relPath, png, "image/png");
  return {
    path: stored.reference,
    relPath: stored.reference,
    byteSize: stored.byteSize,
    provider: stored.provider,
    key: stored.key,
    checksum: stored.checksum,
  };
}

/** Write the rendered pixel-diff PNG for a step. */
export async function writeStepDiff(
  workspaceId: string,
  runId: string,
  stepIndex: number,
  png: Buffer,
  claimToken?: string,
): Promise<WrittenPath> {
  if (png.byteLength > MAX_SCREENSHOT_BYTES) {
    throw new Error(
      `Diff PNG exceeds ${MAX_SCREENSHOT_BYTES} bytes (${png.byteLength}).`,
    );
  }
  const generation = claimToken ? `-${createHash("sha256").update(claimToken).digest("hex").slice(0, 16)}` : "";
  const relPath = join(workspaceId, "diffs", runId, `step-${stepIndex}${generation}.png`);
  const stored = await screenshotStore.put(relPath, png, "image/png");
  return {
    path: stored.reference,
    relPath: stored.reference,
    byteSize: stored.byteSize,
    provider: stored.provider,
    key: stored.key,
    checksum: stored.checksum,
  };
}

/** Read a screenshot or diff PNG by its stored relative path. */
export async function readStoredImage(relPath: string): Promise<Buffer> {
  return screenshotStore.get(relPath);
}

/** Best-effort delete; missing files are not an error. */
export async function deleteStoredImage(relPath: string): Promise<void> {
  await screenshotStore.delete(relPath);
}

/** Remove all screenshots and diffs produced by a run. */
export async function deleteRunArtifacts(
  workspaceId: string,
  runId: string,
): Promise<void> {
  const screenshots = resolveStoredPath(workspaceId, runId);
  const diffs = resolveStoredPath(workspaceId, "diffs", runId);
  await Promise.all([
    rm(screenshots, { recursive: true, force: true }),
    rm(diffs, { recursive: true, force: true }),
  ]);
  const artifacts = await prisma.artifact.findMany({
    where: { workspaceId, runId },
    select: { id: true, key: true, provider: true },
  });
  await Promise.all(
    artifacts.map((artifact) =>
      screenshotStore.delete(
        artifact.provider === "s3"
          ? `s3://${process.env.S3_BUCKET}/${artifact.key}`
          : artifact.key,
      ),
    ),
  );
  if (artifacts.length > 0) {
    await prisma.artifact.deleteMany({ where: { id: { in: artifacts.map((item) => item.id) } } });
  }
}

export const getScreenshotDownloadUrl = screenshotStore.signedDownloadUrl;
