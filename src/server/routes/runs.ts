import { projectFilter, projectRuns, runProjectSql } from "../projects";
import { previousNamespace } from "../../lib/product-namespace";
import { canonicalizeReportProvenance } from "../../lib/reports/provenance";
import type { NormalizedReportTest } from "../../lib/reports/types";
import { publicBrowserCloudResult } from "../browser-cloud";
import {publicMobileTarget,publicMobileResult} from "../../lib/mobile/public";
import { Hono } from "hono";
import { randomBytes } from "crypto";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonObject } from "../validation";
import { safeJson } from "../quality-intelligence";
import { getQualityVerdict } from "../quality-verdict";
import { parseRunHistoryFilters } from "../../lib/run-history";
import { getRunContext, getRunHistory } from "../run-history";

export const runRoutes = new Hono<AppEnv>();

/* ── GET /api/runs ── */
runRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const url = new URL(c.req.url);
  const flowId = url.searchParams.get("flowId");
  const suiteId = url.searchParams.get("suiteId");
  const status = url.searchParams.get("status");
  const triggerSource = url.searchParams.get("triggerSource");
  const executionMode = url.searchParams.get("executionMode");
  const search = url.searchParams.get("search");
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "50"), 100);

  const where: Record<string, unknown> = { workspaceId, AND: projectRuns(await projectFilter(c)) };
  if (flowId) where.flowId = flowId;
  if (suiteId) where.suiteId = suiteId;
  if (status) where.status = status;
  if (triggerSource) where.triggerSource = triggerSource;
  if (executionMode) where.executionMode = executionMode;
  if (search) {
    const term = search.trim();
    if (term) {
      where.OR = [
        { targetUrl: { contains: term } },
        { flow: { name: { contains: term } } },
      ];
    }
  }

  const runs = await prisma.run.findMany({
    where,
    omit: { alertWebhookUrl: true, browserCloudTarget:true, environmentSnapshot: true, executionDefinition: true, deviceSessionToken: true, workerClaimToken: true, mobileResult: true, mobileTarget: true },
    include: {
      flow: { select: { name: true, source: true, projectId: true } },
      suite: { select: { name: true } },
      privateLocation: { select: { name: true } },
      _count: { select: { stepResults: true } },
    },
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  return c.json(runs.map(run=>({...run,browserCloudResult:run.browserCloudResult?JSON.stringify(publicBrowserCloudResult(run.browserCloudResult)):null})));
});

/* ── GET /api/runs/analytics - daily aggregates for charts ── */
runRoutes.get("/analytics", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const url = new URL(c.req.url);
  const days = Math.min(Math.max(parseInt(url.searchParams.get("days") || "30") || 30, 1), 90);

  const since = new Date();
  since.setDate(since.getDate() - days);
  const sinceMs = since.getTime();
  const project = runProjectSql(await projectFilter(c));

  const rows = await prisma.$queryRaw<
    { date: string; passed: number; failed: number; error: number; avgDuration: number }[]
  >`
    SELECT
      strftime('%Y-%m-%d', r."createdAt" / 1000, 'unixepoch') AS date,
      SUM(CASE WHEN status = 'passed' THEN 1 ELSE 0 END) AS passed,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS error,
      COALESCE(AVG(duration), 0) AS avgDuration
    FROM "Run" r JOIN "Flow" f ON f.id = r.flowId AND f.workspaceId = r.workspaceId
    WHERE r."workspaceId" = ${workspaceId} AND r."createdAt" >= ${sinceMs} AND ${project}
    GROUP BY strftime('%Y-%m-%d', r."createdAt" / 1000, 'unixepoch')
    ORDER BY date ASC
  `;

  const buckets = rows.map((r) => ({
    date: r.date,
    passed: Number(r.passed),
    failed: Number(r.failed),
    error: Number(r.error),
    avgDuration: Math.round(Number(r.avgDuration)),
  }));

  return c.json(buckets);
});

runRoutes.get("/history", requireAuth, async (c) => {
  c.header("Cache-Control", "private, no-store");
  return c.json(await getRunHistory(c.get("workspaceId"), parseRunHistoryFilters(c.req.query()), await projectFilter(c)));
});

runRoutes.get("/:id/context", requireAuth, async (c) => {
  c.header("Cache-Control", "private, no-store");
  const context = await getRunContext(c.get("workspaceId"), c.req.param("id"));
  return context ? c.json(context) : c.json({ error: "Not found" }, 404);
});

/* ── GET /api/runs/:id ── */
runRoutes.get("/:id", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const run = await prisma.run.findFirst({
    where: { id, workspaceId },
    omit: { alertWebhookUrl: true, browserCloudTarget:true, environmentSnapshot: true, deviceSessionToken: true, workerClaimToken: true },
    include: {
      flow: { select: { name: true, source: true, stepCount: true } },
      suite: { select: { name: true } },
      privateLocation: { select: { name: true } },
      stepResults: { orderBy: { stepIndex: "asc" } },
      healSuggestions: { orderBy: { stepIndex: "asc" } },
      analysis: true,
    },
  });

  if (!run) return c.json({ error: "Not found" }, 404);

  const qualityVerdict = await getQualityVerdict(workspaceId, id);
  const storedMetadata = previousNamespace()
    ? safeJson<Partial<NormalizedReportTest> | null>(run.importMetadata, null)
    : null;
  const importMetadata = storedMetadata
    ? JSON.stringify(canonicalizeReportProvenance(storedMetadata))
    : run.importMetadata;
  return c.json({ ...run,importMetadata,mobileTarget:publicMobileTarget(run.mobileTarget),mobileResult:publicMobileResult(run.mobileResult),browserCloudResult:run.browserCloudResult?JSON.stringify(publicBrowserCloudResult(run.browserCloudResult)):null, qualityVerdict });
});

runRoutes.get("/:id/artifacts", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const runId = c.req.param("id");
  const run = await prisma.run.findFirst({ where: { id: runId, workspaceId }, select: { id: true } });
  if (!run) return c.json({ error: "Run not found" }, 404);
  const artifacts = await prisma.artifact.findMany({
    where: { runId, workspaceId },
    orderBy: { createdAt: "asc" },
  });
  return c.json(
    artifacts.map((artifact) => ({
      ...artifact,
      metadata: safeJson(artifact.metadata, {}),
      downloadUrl: `/api/runs/${runId}/artifacts/${artifact.id}/download`,
    })),
  );
});

runRoutes.get("/:id/artifacts/:artifactId/download", requireAuth, async (c) => {
  const artifact = await prisma.artifact.findFirst({
    where: {
      id: c.req.param("artifactId"),
      runId: c.req.param("id"),
      workspaceId: c.get("workspaceId"),
    },
  });
  if (!artifact) return c.json({ error: "Artifact not found" }, 404);
  if (artifact.expiresAt && artifact.expiresAt <= new Date()) return c.json({ error: "Artifact has expired" }, 410);
  const reference = artifact.provider === "s3"
    ? `s3://${process.env.S3_BUCKET}/${artifact.key}`
    : artifact.key;
  const { getScreenshotDownloadUrl, readStoredImage } = await import("../screenshot-storage");
  const video = artifact.mimeType.startsWith("video/");
  const signed = video ? null : await getScreenshotDownloadUrl(reference, 300);
  if (signed) return c.redirect(signed, 302);
  try {
    const buffer = await readStoredImage(reference);
    const headers: Record<string, string> = {
        "Content-Type": artifact.mimeType,
        "Content-Disposition": `${video ? "inline" : "attachment"}; filename="${artifact.category}-${artifact.id}.${artifact.mimeType === "application/gzip" ? "json.gz" : artifact.mimeType === "video/webm" ? "webm" : artifact.mimeType.startsWith("video/") ? "mp4" : artifact.mimeType.includes("xml") ? "xml" : artifact.mimeType.startsWith("text/") ? "log" : artifact.mimeType === "application/json" ? "json" : "png"}"`,
        "Cache-Control": "private, max-age=300",
        "Accept-Ranges": "bytes",
        "Content-Length": String(buffer.length),
    };
    const range = c.req.header("Range");
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      let start = 0, end = buffer.length - 1;
      if (!match || !match[1] && !match[2]) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${buffer.length}` } });
      if (match[1]) { start = Number(match[1]); if (match[2]) end = Math.min(Number(match[2]), end); }
      else { const suffix = Number(match[2]); if (!Number.isSafeInteger(suffix) || suffix <= 0) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${buffer.length}` } }); start = Math.max(0, buffer.length - suffix); }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= buffer.length || end < start) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${buffer.length}` } });
      headers["Content-Range"] = `bytes ${start}-${end}/${buffer.length}`;
      headers["Content-Length"] = String(end - start + 1);
      return new Response(new Uint8Array(buffer.subarray(start, end + 1)), { status: 206, headers });
    }
    return new Response(new Uint8Array(buffer), { headers });
  } catch {
    return c.json({ error: "Artifact object is unavailable" }, 404);
  }
});

/* ── POST /api/runs/:id/analyze - AI failure triage ── */
runRoutes.post("/:id/analyze", requireAuth, requireWorkspacePermission("runs:review"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  // Workspace-scope check before letting the helper see the run.
  const run = await prisma.run.findFirst({
    where: { id, workspaceId },
    select: { id: true, status: true },
  });
  if (!run) return c.json({ error: "Run not found" }, 404);
  if (run.status !== "failed" && run.status !== "error") {
    return c.json({ error: "Only failed runs can be analyzed" }, 400);
  }

  const { runTriageForRun } = await import("../ai/runTriage");
  let saved;
  try {
    saved = await runTriageForRun(id);
  } catch (err) {
    console.error("[run-analyze] failed:", err);
    return c.json(
      { error: err instanceof Error ? err.message : "Analysis failed" },
      500,
    );
  }
  if (!saved) {
    return c.json({ error: "No failed step found for this run" }, 400);
  }
  return c.json(saved);
});

/* ── GET /api/runs/:id/steps/:index/image - per-step PNG (current/baseline/diff) ── */
runRoutes.get("/:id/steps/:index/image", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const stepIndex = parseInt(c.req.param("index"), 10);
  const kind = (c.req.query("kind") || "current").toLowerCase();
  if (Number.isNaN(stepIndex)) return c.json({ error: "Invalid step index" }, 400);

  const step = await prisma.stepResult.findFirst({
    where: { runId: id, stepIndex, run: { workspaceId } },
    select: {
      screenshotPath: true,
      diffPath: true,
      stepId: true,
      run: { select: { flowId: true, environment: true, browser: true, deviceProfileKey: true } },
    },
  });
  if (!step) return c.json({ error: "Step not found" }, 404);

  const { readStoredImage } = await import("../screenshot-storage");

  if (kind === "diff") {
    if (!step.diffPath) return c.json({ error: "No diff for this step" }, 404);
    try {
      const buf = await readStoredImage(step.diffPath);
      return new Response(new Uint8Array(buf), {
        headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=300" },
      });
    } catch {
      return c.json({ error: "Diff image missing on disk" }, 404);
    }
  }

  if (kind === "baseline") {
    const { findBaselineForStep } = await import("../visual-diff");
    const baselinePath = await findBaselineForStep(
      step.run.flowId,
      workspaceId,
      id,
      step.stepId,
      stepIndex,
      step.run.environment,
      step.run.browser,
      step.run.deviceProfileKey,
    );
    if (!baselinePath) return c.json({ error: "No baseline for this step" }, 404);
    try {
      const buf = await readStoredImage(baselinePath);
      return new Response(new Uint8Array(buf), {
        headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=300" },
      });
    } catch {
      return c.json({ error: "Baseline image missing on disk" }, 404);
    }
  }

  // default: current
  if (!step.screenshotPath) return c.json({ error: "No screenshot for this step" }, 404);
  try {
    const buf = await readStoredImage(step.screenshotPath);
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=300" },
    });
  } catch {
    return c.json({ error: "Screenshot image missing on disk" }, 404);
  }
});

/* ── GET /api/runs/:id/share - list active share links ────────────────────── */
runRoutes.get("/:id/share", requireAuth, requireWorkspacePermission("runs:share"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const run = await prisma.run.findFirst({ where: { id, workspaceId }, select: { id: true } });
  if (!run) return c.json({ error: "Run not found" }, 404);

  const links = await prisma.runShareLink.findMany({
    where: { runId: id },
    orderBy: { createdAt: "desc" },
    select: { id: true, token: true, expiresAt: true, viewCount: true, createdAt: true },
  });
  return c.json(links);
});

/* ── POST /api/runs/:id/share - create a share link ──────────────────────── */
runRoutes.post("/:id/share", requireAuth, requireWorkspacePermission("runs:share"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const body = await readJsonObject(c);

  const run = await prisma.run.findFirst({ where: { id, workspaceId }, select: { id: true } });
  if (!run) return c.json({ error: "Run not found" }, 404);

  // expirationDays: 1 | 7 | 30 | null (never)
  let expiresAt: Date | null = null;
  if (body.expirationDays !== null && body.expirationDays !== undefined) {
    const days = Number(body.expirationDays);
    if (!Number.isFinite(days) || days <= 0 || days > 365) {
      return c.json({ error: "expirationDays must be 1-365 or null" }, 400);
    }
    expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  }

  const token = `qvs_${randomBytes(20).toString("hex")}`;
  const link = await prisma.runShareLink.create({
    data: { runId: id, token, expiresAt },
    select: { id: true, token: true, expiresAt: true, viewCount: true, createdAt: true },
  });

  return c.json(link, 201);
});

/* ── DELETE /api/runs/:id/share/:linkId - revoke ────────────────────────── */
runRoutes.delete("/:id/share/:linkId", requireAuth, requireWorkspacePermission("runs:share"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const linkId = c.req.param("linkId");

  // Ownership check via the run
  const run = await prisma.run.findFirst({ where: { id, workspaceId }, select: { id: true } });
  if (!run) return c.json({ error: "Run not found" }, 404);

  const link = await prisma.runShareLink.findFirst({ where: { id: linkId, runId: id } });
  if (!link) return c.json({ error: "Share link not found" }, 404);

  await prisma.runShareLink.delete({ where: { id: linkId } });
  return c.body(null, 204);
});
