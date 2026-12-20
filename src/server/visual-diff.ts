/**
 * Pixel-diff a "current step" screenshot against the matching step on the
 * most recent passing run for the same flow. Produces a diff PNG and
 * (pixelsChanged, percentChanged) so the run UI can flag regressions.
 *
 * Design notes:
 *  - We resolve the baseline lazily, per step, rather than copying baselines
 *    at run start. The baseline lives on its passing run's StepResult row;
 *    if that run is deleted the baseline disappears and visual-diff degrades
 *    gracefully (no diff recorded for that step).
 *  - Pixelmatch requires identical dimensions. Mismatch → null result; the
 *    UI shows a "viewport changed" hint instead of a misleading diff.
 *  - Threshold 0.1 mirrors pixelmatch's default — sensitive enough to catch
 *    real visual changes, lenient enough to ignore antialiasing.
 */

import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { prisma } from "./db";
import { readStoredImage } from "./screenshot-storage";

export type DiffResult =
  | { kind: "ok"; diffPng: Buffer; pixelsChanged: number; percentChanged: number }
  | { kind: "no-baseline" }
  | { kind: "dimension-mismatch"; current: { w: number; h: number }; baseline: { w: number; h: number } }
  | { kind: "error"; message: string };

const PIXELMATCH_THRESHOLD = 0.1;

export type IgnoreRegion = { x: number; y: number; width: number; height: number };

export async function findBaselineDetailsForStep(
  flowId: string,
  workspaceId: string,
  excludeRunId: string,
  stepId: string,
  stepIndex: number,
  environment?: string,
  browser?: string,
  deviceProfileKey = "desktop",
): Promise<{ path: string; ignoreRegions: IgnoreRegion[] } | null> {
  if (environment && browser) {
    const explicit = await prisma.visualBaseline.findFirst({
      where: {
        flowId,
        workspaceId,
        stepId,
        browser,
        deviceProfileKey,
        status: "approved",
        environment: { in: [environment, "*"] },
      },
      orderBy: { environment: "desc" },
      select: { artifactPath: true, ignoreRegions: true },
    });
    if (explicit) {
      let ignoreRegions: IgnoreRegion[] = [];
      try {
        const parsed: unknown = JSON.parse(explicit.ignoreRegions);
        if (Array.isArray(parsed)) ignoreRegions = parsed as IgnoreRegion[];
      } catch {
        // A corrupt optional mask must not prevent the baseline from loading.
      }
      return { path: explicit.artifactPath, ignoreRegions };
    }
  }

  const legacyPath = await findImplicitBaselineForStep(
    flowId,
    workspaceId,
    excludeRunId,
    stepId,
    stepIndex,
    environment,
    browser,
    deviceProfileKey,
  );
  return legacyPath ? { path: legacyPath, ignoreRegions: [] } : null;
}

/**
 * Find the screenshot path for the same step on the most recent passing
 * run of this flow, excluding the current run. Returns null when no such
 * baseline exists yet.
 */
export async function findBaselineForStep(
  flowId: string,
  workspaceId: string,
  excludeRunId: string,
  stepId: string,
  stepIndex: number,
  environment?: string,
  browser?: string,
  deviceProfileKey = "desktop",
): Promise<string | null> {
  const details = await findBaselineDetailsForStep(
    flowId,
    workspaceId,
    excludeRunId,
    stepId,
    stepIndex,
    environment,
    browser,
    deviceProfileKey,
  );
  return details?.path ?? null;
}

async function findImplicitBaselineForStep(
  flowId: string,
  workspaceId: string,
  excludeRunId: string,
  stepId: string,
  stepIndex: number,
  environment?: string,
  browser?: string,
  deviceProfileKey = "desktop",
): Promise<string | null> {
  // Match by stepId first (stable across step reorders), then fall back to
  // stepIndex for legacy rows that lack ids on prior runs. Take the most
  // recent passing run as the baseline.
  const baseline = await prisma.stepResult.findFirst({
    where: {
      stepId,
      run: {
        flowId,
        workspaceId,
        status: "passed",
        qualityFinalizedAt: { not: null },
        visualReviewStatus: { in: ["not_required", "approved"] },
        ...(environment ? { environment } : {}),
        ...(browser ? { browser } : {}),
        deviceProfileKey,
        id: { not: excludeRunId },
      },
      status: { in: ["passed", "healed"] },
      screenshotPath: { not: null },
    },
    orderBy: { run: { finishedAt: "desc" } },
    select: { screenshotPath: true },
  });

  if (baseline?.screenshotPath) return baseline.screenshotPath;

  // stepId fallback — historical rows may not have stepId set.
  const byIndex = await prisma.stepResult.findFirst({
    where: {
      stepIndex,
      run: {
        flowId,
        workspaceId,
        status: "passed",
        qualityFinalizedAt: { not: null },
        visualReviewStatus: { in: ["not_required", "approved"] },
        ...(environment ? { environment } : {}),
        ...(browser ? { browser } : {}),
        deviceProfileKey,
        id: { not: excludeRunId },
      },
      status: { in: ["passed", "healed"] },
      screenshotPath: { not: null },
    },
    orderBy: { run: { finishedAt: "desc" } },
    select: { screenshotPath: true },
  });

  return byIndex?.screenshotPath ?? null;
}

/**
 * Compare two PNG buffers and return a rendered diff plus pixel statistics.
 * `current` is the new run's screenshot; `baseline` is whatever
 * findBaselineForStep returned. Both are passed by buffer to keep the API
 * decoupled from how the storage layer holds them.
 */
export function diffPngs(
  current: Buffer,
  baselineBuf: Buffer,
  ignoreRegions: IgnoreRegion[] = [],
): DiffResult {
  let curPng: PNG;
  let basePng: PNG;
  try {
    curPng = PNG.sync.read(current);
    basePng = PNG.sync.read(baselineBuf);
  } catch (err) {
    return { kind: "error", message: err instanceof Error ? err.message : String(err) };
  }

  if (curPng.width !== basePng.width || curPng.height !== basePng.height) {
    return {
      kind: "dimension-mismatch",
      current: { w: curPng.width, h: curPng.height },
      baseline: { w: basePng.width, h: basePng.height },
    };
  }

  const { width, height } = curPng;
  for (const region of ignoreRegions) {
    const left = Math.max(0, Math.floor(region.x));
    const top = Math.max(0, Math.floor(region.y));
    const right = Math.min(width, Math.ceil(region.x + region.width));
    const bottom = Math.min(height, Math.ceil(region.y + region.height));
    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x < right; x += 1) {
        const offset = (y * width + x) * 4;
        curPng.data[offset] = basePng.data[offset];
        curPng.data[offset + 1] = basePng.data[offset + 1];
        curPng.data[offset + 2] = basePng.data[offset + 2];
        curPng.data[offset + 3] = basePng.data[offset + 3];
      }
    }
  }
  const diffPng = new PNG({ width, height });
  const pixelsChanged = pixelmatch(
    curPng.data,
    basePng.data,
    diffPng.data,
    width,
    height,
    { threshold: PIXELMATCH_THRESHOLD },
  );
  const total = width * height;
  const percentChanged = total > 0 ? (pixelsChanged / total) * 100 : 0;

  return {
    kind: "ok",
    diffPng: PNG.sync.write(diffPng),
    pixelsChanged,
    percentChanged,
  };
}

/**
 * Convenience wrapper: load the baseline by relative path and run diffPngs.
 * Returns `no-baseline` cleanly when the baseline file is missing on disk
 * (deleted, migrated, etc.) instead of bubbling the read error up.
 */
export async function diffAgainstBaseline(
  current: Buffer,
  baselineRelPath: string | null,
  ignoreRegions: IgnoreRegion[] = [],
): Promise<DiffResult> {
  if (!baselineRelPath) return { kind: "no-baseline" };
  let baseline: Buffer;
  try {
    baseline = await readStoredImage(baselineRelPath);
  } catch {
    return { kind: "no-baseline" };
  }
  return diffPngs(current, baseline, ignoreRegions);
}
