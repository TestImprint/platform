import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireWorkspacePermission } from "../authorization";
import { requireAuth, requireUserSession, type AppEnv } from "../middleware";
import { getSbomAdvisories, getSbomComponentIdentity, getSecuritySbom, importSecuritySbom, listSecuritySboms } from "../security-sboms";
import { readJsonWithSchema } from "../validation";

export const securitySbomRoutes = new Hono<AppEnv>();

securitySbomRoutes.use("*", requireAuth, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});
securitySbomRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  return c.json({ error: "SBOM inventory is unavailable." }, 503);
});

const importInput = z.object({
  name: z.string().trim().min(1).max(100),
  commitSha: z.string().regex(/^[a-f0-9]{7,64}$/i).optional(),
  report: z.record(z.string(), z.unknown()),
}).strict();
const lookupInput = z.object({ index: z.number().int().min(0).max(1_999), authorized: z.literal(true) }).strict();

securitySbomRoutes.get("/", async c => c.json(await listSecuritySboms(c.get("workspaceId"))));
securitySbomRoutes.get("/:id", async c => c.json(await getSecuritySbom(c.get("workspaceId"), c.req.param("id"))));
securitySbomRoutes.get("/:id/components/:index", requireUserSession, requireWorkspacePermission("runs:execute"), async c => {
  const rawIndex = c.req.param("index");
  if (!/^(?:0|[1-9]\d{0,3})$/.test(rawIndex)) throw new HTTPException(400, { message: "Invalid SBOM component reference." });
  const index = Number(rawIndex);
  return c.json(await getSbomComponentIdentity(c.get("workspaceId"), c.req.param("id"), index));
});
securitySbomRoutes.post("/", requireWorkspacePermission("runs:execute"), async c => {
  const input = await readJsonWithSchema(c, importInput);
  return c.json(await importSecuritySbom(c.get("workspaceId"), c.get("userId"), input), 201);
});
securitySbomRoutes.post("/:id/advisories", requireUserSession, requireWorkspacePermission("runs:execute"), async c => {
  const input = await readJsonWithSchema(c, lookupInput);
  return c.json(await getSbomAdvisories(c.get("workspaceId"), c.req.param("id"), input.index));
});
