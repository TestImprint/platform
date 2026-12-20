import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { exportRunsJUnit } from "../reporter-service";

export const reportRoutes = new Hono<AppEnv>();
reportRoutes.use("*", requireAuth);
reportRoutes.use("*", async (c, next) => { c.header("Cache-Control", "private, no-store"); await next(); });
reportRoutes.get("/imports", async (c) => {
  const items = await prisma.importedReport.findMany({ where: { workspaceId: c.get("workspaceId") }, orderBy: { createdAt: "desc" }, take: 100, include: { runs: { select: { id: true } } } });
  return c.json({ items: items.map((item) => ({ id: item.id, reportId: item.reportId, framework: item.framework, format: item.format, status: item.status, summary: JSON.parse(item.summary), runIds: item.runs.map((run) => run.id), createdAt: item.createdAt })) });
});
reportRoutes.get("/runs/:id/junit", async (c) => {
  if (!await prisma.run.findFirst({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") } })) throw new HTTPException(404, { message: "Run not found." });
  return c.body(await exportRunsJUnit(c.get("workspaceId"), [c.req.param("id")]), 200, { "Content-Type": "application/xml; charset=utf-8", "Content-Disposition": 'attachment; filename="testimprint-run.xml"' });
});
reportRoutes.get("/suites/:id/batches", async (c) => {
  const workspaceId = c.get("workspaceId"), suiteId = c.req.param("id");
  if (!await prisma.suite.findFirst({ where: { id: suiteId, workspaceId } })) throw new HTTPException(404, { message: "Suite not found." });
  const groups = await prisma.run.groupBy({ by: ["suiteBatchId"], where: { workspaceId, suiteId, suiteBatchId: { not: null } }, _count: { id: true }, _min: { createdAt: true }, orderBy: { _min: { createdAt: "desc" } }, take: 100 });
  return c.json({ items: groups.map((group) => ({ id: group.suiteBatchId!, label: `${group.suiteBatchId!.startsWith("import:") ? "Imported report" : "Suite launch"} · ${group._min.createdAt!.toISOString()}`, createdAt: group._min.createdAt, runCount: group._count.id })) });
});
reportRoutes.get("/suites/:id/junit", async (c) => {
  const workspaceId = c.get("workspaceId"), suiteId = c.req.param("id"), batchId = c.req.query("batchId");
  if (!batchId) throw new HTTPException(400, { message: "Choose an explicit suite batchId to export." });
  const suite = await prisma.suite.findFirst({ where: { id: suiteId, workspaceId } });
  if (!suite) throw new HTTPException(404, { message: "Suite not found." });
  const runs = await prisma.run.findMany({ where: { workspaceId, suiteId, suiteBatchId: batchId }, select: { id: true }, take: 1001 });
  if (!runs.length) throw new HTTPException(404, { message: "Suite batch not found." });
  if (runs.length > 1000) throw new HTTPException(422, { message: "Export individual runs for batches over 1000 attempts." });
  return c.body(await exportRunsJUnit(workspaceId, runs.map((run) => run.id), suite.name), 200, { "Content-Type": "application/xml; charset=utf-8", "Content-Disposition": 'attachment; filename="testimprint-suite.xml"' });
});
