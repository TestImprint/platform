import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonWithSchema } from "../validation";
import { impactRuleSchema, selectImpactedFlows } from "../change-impact";
export const impactRoutes = new Hono<AppEnv>();
impactRoutes.use("*", requireAuth);
const manage = requireWorkspacePermission("quality:manage");
async function validateRule(workspaceId: string, body: z.infer<typeof impactRuleSchema>) {
  const suite = await prisma.suite.findFirst({ where: { id: body.suiteId, workspaceId }, include: { suiteFlows: { select: { flowId: true } } } });
  if (!suite) throw new HTTPException(404, { message: "Suite not found." });
  if (new Set(body.flowIds).size !== body.flowIds.length || body.flowIds.some((id) => !suite.suiteFlows.some((row) => row.flowId === id))) throw new HTTPException(400, { message: "Every mapped flow must belong to the selected suite." });
}
impactRoutes.get("/rules", async (c) => c.json({ rules: (await prisma.impactRule.findMany({ where: { workspaceId: c.get("workspaceId"), ...(c.req.query("suiteId") ? { suiteId: c.req.query("suiteId") } : {}) }, orderBy: { name: "asc" } })).map((rule) => ({ ...rule, flowIds: JSON.parse(rule.flowIds) })) }));
impactRoutes.post("/rules", manage, async (c) => { const body = await readJsonWithSchema(c, impactRuleSchema); const workspaceId = c.get("workspaceId"); await validateRule(workspaceId, body); const rule = await prisma.impactRule.create({ data: { ...body, workspaceId, flowIds: JSON.stringify(body.flowIds) } }); return c.json({ rule: { ...rule, flowIds: body.flowIds } }, 201); });
impactRoutes.patch("/rules/:id", manage, async (c) => { const body = await readJsonWithSchema(c, impactRuleSchema); const workspaceId = c.get("workspaceId"); if (!await prisma.impactRule.findFirst({ where: { id: c.req.param("id"), workspaceId } })) throw new HTTPException(404, { message: "Impact rule not found." }); await validateRule(workspaceId, body); const rule = await prisma.impactRule.update({ where: { id: c.req.param("id") }, data: { ...body, flowIds: JSON.stringify(body.flowIds) } }); return c.json({ rule: { ...rule, flowIds: body.flowIds } }); });
impactRoutes.delete("/rules/:id", manage, async (c) => { const result = await prisma.impactRule.deleteMany({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") } }); return result.count ? c.body(null, 204) : c.json({ error: "Impact rule not found." }, 404); });
impactRoutes.post("/preview", async (c) => { const body = await readJsonWithSchema(c, z.object({ suiteId: z.string().min(1), files: z.array(z.string().min(1).max(1000)).max(3000), complete: z.boolean().default(true) }).strict()); if (!await prisma.suite.findFirst({ where: { id: body.suiteId, workspaceId: c.get("workspaceId") } })) return c.json({ error: "Suite not found." }, 404); return c.json(await selectImpactedFlows(prisma, { ...body, workspaceId: c.get("workspaceId") })); });
