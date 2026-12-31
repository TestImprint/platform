import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { getSecurityAdvisories } from "../security-advisories";
import { requireAuth, requireUserSession, type AppEnv } from "../middleware";

export const securityAdvisoryRoutes = new Hono<AppEnv>();
securityAdvisoryRoutes.use("*", requireAuth, requireUserSession, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});
securityAdvisoryRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  return c.json({ error: "Security advisory lookup is unavailable." }, 503);
});
securityAdvisoryRoutes.get("/:reportId/:index", async c => c.json(await getSecurityAdvisories(
  c.get("workspaceId"), c.req.param("reportId"), c.req.param("index"))));
