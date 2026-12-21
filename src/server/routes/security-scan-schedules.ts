import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireWorkspacePermission } from "../authorization";
import { requireAuth, type AppEnv } from "../middleware";
import { readJsonWithSchema } from "../validation";
import {
  createSecurityScanSchedule, createSecurityScanScheduleSchema, listSecurityScanSchedules,
  updateSecurityScanSchedule, updateSecurityScanScheduleSchema,
} from "../security-scan-schedules";

export const securityScanScheduleRoutes = new Hono<AppEnv>();
securityScanScheduleRoutes.use("*", requireAuth);
securityScanScheduleRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: "Invalid scan schedule request." }, 400);
  throw error;
});
const manage = requireWorkspacePermission("quality:manage", "runs:execute");
securityScanScheduleRoutes.get("/", async c => {
  c.header("Cache-Control", "private, no-store");
  return c.json(await listSecurityScanSchedules(c.get("workspaceId"), c.get("userId"), c.req.query("cursor")));
});
securityScanScheduleRoutes.post("/", manage, async c => c.json(await createSecurityScanSchedule(
  c.get("workspaceId"), c.get("userId"), await readJsonWithSchema(c, createSecurityScanScheduleSchema),
), 201));
securityScanScheduleRoutes.patch("/:id", manage, async c => c.json(await updateSecurityScanSchedule(
  c.get("workspaceId"), c.get("userId"), c.req.param("id"),
  await readJsonWithSchema(c, updateSecurityScanScheduleSchema),
)));
