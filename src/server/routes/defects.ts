import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonWithSchema } from "../validation";
import { DefectError, defectService } from "../defects";

const token = z.string().trim().min(1).max(4096).refine((value) => !/[\r\n]/.test(value), "Token must be a single line.");
const base = z.object({ name: z.string().trim().min(1).max(100), provider: z.enum(["jira", "linear", "github", "clickup"]), token, config: z.record(z.string(), z.unknown()) });
export const defectRoutes = new Hono<AppEnv>();
defectRoutes.use("*", requireAuth);
defectRoutes.onError((error, c) => {
  if (error instanceof DefectError) return c.json({ error: error.message }, error.status);
  // Preserve standard validation/authorization errors without exposing tokens.
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  console.error("[defects] Request failed.");
  return c.json({ error: "Defect request failed. Refresh and try again." }, 500);
});
defectRoutes.get("/connections", async (c) => c.json(await defectService.connections(c.get("workspaceId"))));
defectRoutes.post("/connections", requireWorkspacePermission("integrations:manage"), async (c) => c.json(await defectService.createConnection(c.get("workspaceId"), await readJsonWithSchema(c, base)), 201));
defectRoutes.patch("/connections/:id", requireWorkspacePermission("integrations:manage"), async (c) => c.json(await defectService.updateConnection(c.get("workspaceId"), c.req.param("id"), await readJsonWithSchema(c, base.omit({ provider: true }).partial().extend({ enabled: z.boolean().optional() })))));
defectRoutes.post("/connections/:id/verify", requireWorkspacePermission("integrations:manage"), async (c) => c.json(await defectService.verifyConnection(c.get("workspaceId"), c.req.param("id"))));
defectRoutes.get("/clusters/:id/links", async (c) => c.json(await defectService.links(c.get("workspaceId"), c.req.param("id"))));
defectRoutes.get("/clusters/:id/context", async (c) => c.json(await defectService.context(c.get("workspaceId"), c.req.param("id"))));
defectRoutes.post("/clusters/:id/issues", requireWorkspacePermission("defects:manage"), async (c) => {
  const body = await readJsonWithSchema(c, z.object({ connectionId: z.string().min(1), includeEvidenceLinks: z.boolean().default(false) }));
  return c.json(await defectService.createIssue(c.get("workspaceId"), c.req.param("id"), body.connectionId, body.includeEvidenceLinks), 201);
});
defectRoutes.post("/links/:id/refresh", requireWorkspacePermission("defects:manage"), async (c) => c.json(await defectService.refresh(c.get("workspaceId"), c.req.param("id"))));
defectRoutes.post("/links/:id/reopen", requireWorkspacePermission("defects:manage"), async (c) => c.json(await defectService.refresh(c.get("workspaceId"), c.req.param("id"), true)));
