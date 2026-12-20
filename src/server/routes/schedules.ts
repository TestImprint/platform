import { projectFilter } from "../projects";
import { canReadWebhook } from "../authorization";
import { Hono } from "hono";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";

export const scheduleRoutes = new Hono<AppEnv>();

scheduleRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");

  const schedules = await prisma.suiteSchedule.findMany({
    where: { workspaceId, suite: { projectId: await projectFilter(c) } },
    omit: { webhookUrl: !canReadWebhook(c) },
    include: {
      suite: { select: { id: true, name: true } },
      privateLocation: { select: { id: true, name: true } },
    },
    orderBy: { nextRunAt: "asc" },
  });

  return c.json(schedules);
});
