import { Hono } from "hono";
import { z } from "zod";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { deviceConfigSchema, devicePresets } from "../device-profiles";
import { readJsonWithSchema } from "../validation";

export const deviceProfileRoutes = new Hono<AppEnv>();
const schema = z.object({ name: z.string().trim().min(1).max(100), config: deviceConfigSchema }).strict();
deviceProfileRoutes.get("/", requireAuth, async (c) => {
  const profiles = await prisma.deviceProfile.findMany({ where: { workspaceId: c.get("workspaceId") }, orderBy: { name: "asc" } });
  return c.json({ presets: devicePresets(), profiles: profiles.map((profile) => ({ ...profile, config: JSON.parse(profile.config) })) });
});
deviceProfileRoutes.post("/", requireAuth, requireWorkspacePermission("quality:manage"), async (c) => {
  const body = await readJsonWithSchema(c, schema);
  const workspaceId = c.get("workspaceId");
  if (await prisma.deviceProfile.findUnique({ where: { workspaceId_name: { workspaceId, name: body.name } } })) return c.json({ error: "A profile with this name already exists." }, 409);
  const profile = await prisma.deviceProfile.create({ data: { workspaceId, name: body.name, config: JSON.stringify(body.config) } });
  return c.json({ ...profile, config: body.config }, 201);
});
deviceProfileRoutes.patch("/:id", requireAuth, requireWorkspacePermission("quality:manage"), async (c) => {
  const body = await readJsonWithSchema(c, schema);
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  if (!(await prisma.deviceProfile.findFirst({ where: { id, workspaceId } }))) return c.json({ error: "Device profile not found." }, 404);
  if (await prisma.deviceProfile.findFirst({ where: { workspaceId, name: body.name, id: { not: id } } })) return c.json({ error: "A profile with this name already exists." }, 409);
  const profile = await prisma.deviceProfile.update({ where: { id }, data: { name: body.name, config: JSON.stringify(body.config) } });
  return c.json({ ...profile, config: body.config });
});
deviceProfileRoutes.delete("/:id", requireAuth, requireWorkspacePermission("quality:manage"), async (c) => {
  const result = await prisma.deviceProfile.deleteMany({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") } });
  return result.count ? c.body(null, 204) : c.json({ error: "Device profile not found." }, 404);
});
