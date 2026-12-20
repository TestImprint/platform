import { Hono } from "hono";
import bcrypt from "bcryptjs";
import { prisma } from "../db";
import { buildDashboardPayload } from "../dashboard-aggregator";

/**
 * Public, unauthenticated read-only endpoints for shared runs.
 *
 * Tokens are 40-hex-char opaque secrets (`qvs_…`). The handler:
 *  - rejects expired tokens
 *  - increments viewCount per access
 *  - returns a sanitized run shape: no API keys, no targetUrl credentials,
 *    no internal IDs except those needed for rendering.
 */

export const publicRoutes = new Hono();

/**
 * Strip credentials (user:pass@) and trailing query strings from a URL,
 * keeping the host + path so the viewer has context.
 */
function sanitizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Trim noisy paths from error messages (e.g. local file system paths)
 * to avoid leaking host details to viewers without auth.
 */
function sanitizeErrorMessage(msg: string | null): string | null {
  if (!msg) return null;
  return msg
    .replace(/[A-Z]:\\[^\s"']+/gi, "<path>")
    .replace(/\/(?:Users|home|var|tmp|opt)\/[^\s"']+/g, "<path>");
}

/**
 * Per-step PNG for a shared run (current screenshot, baseline, or diff).
 *
 * The token itself is the auth here — we resolve it back to a runId, then
 * load the requested step. No workspace check needed (the share link
 * already proves access). Same response shape as the authenticated
 * `/api/runs/:id/steps/:index/image` endpoint.
 */
publicRoutes.get("/runs/:token/steps/:index/image", async (c) => {
  const token = c.req.param("token");
  if (!token || !token.startsWith("qvs_")) {
    return c.json({ error: "Invalid token" }, 404);
  }
  const stepIndex = parseInt(c.req.param("index"), 10);
  if (Number.isNaN(stepIndex)) return c.json({ error: "Invalid step index" }, 400);
  const kind = (c.req.query("kind") || "current").toLowerCase();

  const link = await prisma.runShareLink.findUnique({
    where: { token },
    select: { id: true, expiresAt: true, runId: true, run: { select: { flowId: true, workspaceId: true, environment: true, browser: true, deviceProfileKey: true } } },
  });
  if (!link) return c.json({ error: "Share link not found" }, 404);
  if (link.expiresAt && link.expiresAt < new Date()) {
    return c.json({ error: "This share link has expired." }, 410);
  }

  const step = await prisma.stepResult.findFirst({
    where: { runId: link.runId, stepIndex },
    select: { screenshotPath: true, diffPath: true, stepId: true },
  });
  if (!step) return c.json({ error: "Step not found" }, 404);

  const { readStoredImage } = await import("../screenshot-storage");

  if (kind === "diff") {
    if (!step.diffPath) return c.json({ error: "No diff for this step" }, 404);
    try {
      const buf = await readStoredImage(step.diffPath);
      return new Response(new Uint8Array(buf), {
        headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=300" },
      });
    } catch {
      return c.json({ error: "Diff image missing on disk" }, 404);
    }
  }

  if (kind === "baseline") {
    const { findBaselineForStep } = await import("../visual-diff");
    const baselinePath = await findBaselineForStep(
      link.run.flowId,
      link.run.workspaceId,
      link.runId,
      step.stepId,
      stepIndex,
      link.run.environment,
      link.run.browser,
      link.run.deviceProfileKey,
    );
    if (!baselinePath) return c.json({ error: "No baseline for this step" }, 404);
    try {
      const buf = await readStoredImage(baselinePath);
      return new Response(new Uint8Array(buf), {
        headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=300" },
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
      headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=300" },
    });
  } catch {
    return c.json({ error: "Screenshot image missing on disk" }, 404);
  }
});

publicRoutes.get("/runs/:token", async (c) => {
  const token = c.req.param("token");
  if (!token || !token.startsWith("qvs_")) {
    return c.json({ error: "Invalid token" }, 404);
  }

  const link = await prisma.runShareLink.findUnique({
    where: { token },
    include: {
      run: {
        include: {
          flow: { select: { name: true, source: true, stepCount: true } },
          suite: { select: { name: true } },
          stepResults: {
            orderBy: { stepIndex: "asc" },
            select: {
              stepIndex: true,
              action: true,
              selector: true,
              status: true,
              healedSelector: true,
              errorMessage: true,
              screenshot: true,
              // Visual-diff fields. Paths intentionally not exposed — the
              // public image endpoint dereferences by stepIndex + token.
              screenshotPath: true,
              diffPath: true,
              diffPixels: true,
              diffPercent: true,
              duration: true,
            },
          },
          analysis: {
            select: {
              category: true,
              summary: true,
              evidence: true,
              suggestedAction: true,
              confidence: true,
              createdAt: true,
            },
          },
        },
      },
    },
  });

  if (!link) return c.json({ error: "Share link not found" }, 404);

  if (link.expiresAt && link.expiresAt < new Date()) {
    return c.json({ error: "This share link has expired." }, 410);
  }

  // Best-effort: increment view count (don't fail the request if it errors)
  prisma.runShareLink
    .update({ where: { id: link.id }, data: { viewCount: { increment: 1 } } })
    .catch(() => {});

  const run = link.run;
  return c.json({
    sharedAt: link.createdAt,
    expiresAt: link.expiresAt,
    run: {
      id: run.id,
      status: run.status,
      targetUrl: sanitizeUrl(run.targetUrl),
      environment: run.environment,
      browser: run.browser,
      executionMode: run.executionMode,
      duration: run.duration,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
      flow: run.flow,
      suite: run.suite,
      // Strip the raw on-disk paths from the response — viewers fetch
      // images by stepIndex via the public image route below, which
      // re-resolves the path server-side. Keep boolean availability flags
      // (`hasCurrent`, `hasDiff`) so the UI can decide what to render.
      stepResults: run.stepResults.map((s) => {
        const { screenshotPath, diffPath, ...rest } = s;
        return {
          ...rest,
          errorMessage: sanitizeErrorMessage(s.errorMessage),
          hasCurrent: !!screenshotPath,
          hasDiff: !!diffPath,
        };
      }),
      analysis: run.analysis,
    },
  });
});

/* ── Public workspace dashboard ────────────────────────────────────────────
 *
 * GET /api/public/dashboard/:slug
 *   - 404 when slug doesn't exist or dashboard is disabled
 *   - 401 when password is set and request lacks/has wrong X-Dashboard-Password
 *   - 200 with the aggregated payload otherwise; viewCount is incremented best-effort
 *
 * The slug-only key is intentionally not bearer-authenticated — anyone
 * with the URL gets in. Password gate is the only optional barrier and
 * exists for marketing-friendly URLs that the team wants to share with
 * specific stakeholders without making it Google-indexable.
 */
publicRoutes.get("/dashboard/:slug", async (c) => {
  const slug = c.req.param("slug");
  if (!slug || slug.length > 80) return c.json({ error: "Not found" }, 404);

  const dashboard = await prisma.workspaceDashboard.findUnique({
    where: { slug },
    include: { workspace: { select: { name: true } } },
  });
  if (!dashboard || !dashboard.enabled) {
    return c.json({ error: "Not found" }, 404);
  }

  // Password gate — when set, the client must echo it via header.
  // Returning 401 instead of 404 deliberately: the slug exists; we
  // just need the secret. The client UI prompts for it.
  if (dashboard.passwordHash) {
    const provided =
      c.req.header("x-dashboard-password") ??
      c.req.header("X-Dashboard-Password") ??
      "";
    if (!provided) {
      return c.json({ error: "Password required", passwordRequired: true }, 401);
    }
    const ok = await bcrypt.compare(provided, dashboard.passwordHash);
    if (!ok) {
      return c.json({ error: "Wrong password", passwordRequired: true }, 401);
    }
  }

  let includedSuiteIds: string[] = [];
  try {
    includedSuiteIds = JSON.parse(dashboard.includedSuiteIds);
  } catch {
    /* fallback to empty (all suites) on malformed JSON */
  }

  const payload = await buildDashboardPayload(dashboard.workspaceId, {
    workspaceName: dashboard.workspace.name,
    includedSuiteIds,
    showFailureDetails: dashboard.showFailureDetails,
  });

  // Sanitize error messages whether or not showFailureDetails is on —
  // even "shown" failures shouldn't leak local file paths.
  const sanitized: typeof payload = {
    ...payload,
    topFailingFlows: payload.topFailingFlows.map((f) => ({
      ...f,
      latestError: sanitizeErrorMessage(f.latestError),
    })),
  };

  // Best-effort view counter; never fail the request.
  prisma.workspaceDashboard
    .update({
      where: { id: dashboard.id },
      data: { viewCount: { increment: 1 } },
    })
    .catch(() => {});

  return c.json(sanitized);
});
