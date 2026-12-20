import { projectFilter } from "../projects";
import { Hono } from "hono";
import { z } from "zod";
import { columnNames, healthNames, stageNames } from "../../lib/case-library";
import { requireWorkspacePermission } from "../authorization";
import { action, changeLibrary } from "../case-library/mutations";
import { kinds, library, reject } from "../case-library/store";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { readJsonWithSchema } from "../validation";

const id = z.string().min(1).max(150);
const name = z.string().trim().min(1).max(100);
const pin = (active: string) => z.literal(active, { error: "Your workspace changed. Reopen the library." });
const column = z.enum(Object.keys(columnNames));
const view = z.strictObject({
  search: z.string().max(200), folder: z.string().max(150), assignee: z.string().max(150),
  priority: z.enum(["", "low", "medium", "high", "critical"]), status: z.enum(["", "draft", "active", "archived"]),
  automation: z.enum(["", "Not automated", "Automated", "To be automated"]),
  reviewer: z.enum(["", ...Object.keys(stageNames)]), health: z.enum(["", "any", "healthy", ...Object.keys(healthNames)]),
  columns: z.array(column).max(Object.keys(columnNames).length).refine(items => items.length === new Set(items).size),
  sort: z.union([column, z.literal("title")]), desc: z.boolean(),
});
export const caseLibraryRoutes = new Hono<AppEnv>();
caseLibraryRoutes.use("*", requireAuth, async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

caseLibraryRoutes.get("/", async c => {
  const projectId = await projectFilter(c);
  const data = await prisma.$transaction(tx => library(tx, c.get("workspaceId"), c.get("userId"), projectId), { timeout: 30000 });
  return c.json(data);
});

caseLibraryRoutes.post("/change", requireWorkspacePermission("cases:write"), async c => {
  const workspaceId = c.get("workspaceId");
  const body = await readJsonWithSchema(c, z.strictObject({ workspaceId: pin(workspaceId), action }));
  const result = await prisma.$transaction(tx => changeLibrary(tx, workspaceId, c.get("userId"), body.action, c.get("workspacePermissions")), { timeout: 60000 });
  return c.json(result);
});

caseLibraryRoutes.post("/folders", requireWorkspacePermission("suites:write"), async c => {
  const workspaceId = c.get("workspaceId");
  const body = await readJsonWithSchema(c, z.strictObject({
    workspaceId: pin(workspaceId), id: id.optional(), name, parentId: id.nullable(),
  }));
  const result = await prisma.$transaction(async tx => {
    const all = await tx.suite.findMany({ where: { workspaceId }, select: { id: true, name: true, parentId: true } });
    const tree = new Map(all.map(row => [row.id, row]));
    if (body.id && !tree.has(body.id)) reject("Folder not found.", 404);
    const visited = new Set<string>();
    let cursor = body.parentId;
    while (cursor) {
      if (visited.has(cursor) || body.id === cursor) reject("A folder cannot be moved inside itself.");
      visited.add(cursor);
      const folder = tree.get(cursor);
      if (!folder) reject("Parent folder not found.", 404);
      cursor = folder.parentId;
    }
    if (all.some(row => row.id !== body.id && row.parentId === body.parentId && row.name.toLowerCase() === body.name.toLowerCase())) {
      reject("Another suite with this name is already here.");
    }
    const data = { name: body.name, parentId: body.parentId };
    return body.id
      ? tx.suite.update({ where: { workspaceId, id: body.id }, data, select: { id: true } })
      : tx.suite.create({ data: { ...data, workspaceId, userId: c.get("userId") }, select: { id: true } });
  });
  return c.json(result);
});

caseLibraryRoutes.post("/views", async c => {
  const workspaceId = c.get("workspaceId");
  const body = await readJsonWithSchema(c, z.strictObject({ workspaceId: pin(workspaceId), name, shared: z.boolean(), filter: view }));
  if (body.shared && !c.get("workspacePermissions").includes("cases:write")) reject("You cannot share a library view.", 403);
  const item = await prisma.labRecord.create({
    data: {
      workspaceId, kind: kinds.view, createdById: c.get("userId"), status: body.shared ? "shared" : "private",
      name: body.name, data: JSON.stringify(body.filter),
    }, select: { id: true },
  });
  return c.json(item, 201);
});

caseLibraryRoutes.delete("/views/:id", async c => {
  const result = await prisma.labRecord.deleteMany({ where: {
    workspaceId: c.get("workspaceId"), createdById: c.get("userId"), kind: kinds.view, id: c.req.param("id"),
  } });
  if (!result.count) reject("Saved view not found.", 404);
  return c.body(null, 204);
});
