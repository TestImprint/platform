import { Hono } from "hono";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";

export const statsRoutes = new Hono<AppEnv>();

/* ── GET /api/stats - aggregate counts for the dashboard ── */
statsRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");

  const [totalRuns, passedRuns, failedRuns, pendingHeals, approvedHeals, rejectedHeals, suiteCount, flowCount] =
    await Promise.all([
      prisma.run.count({ where: { workspaceId } }),
      prisma.run.count({ where: { workspaceId, status: "passed" } }),
      prisma.run.count({ where: { workspaceId, status: { in: ["failed", "error"] } } }),
      prisma.healSuggestion.count({ where: { workspaceId, status: "pending" } }),
      prisma.healSuggestion.count({ where: { workspaceId, status: "approved" } }),
      prisma.healSuggestion.count({ where: { workspaceId, status: "rejected" } }),
      prisma.suite.count({ where: { workspaceId } }),
      prisma.flow.count({ where: { workspaceId } }),
    ]);

  return c.json({
    totalRuns,
    passedRuns,
    failedRuns,
    pendingHeals,
    approvedHeals,
    rejectedHeals,
    suiteCount,
    flowCount,
  });
});
