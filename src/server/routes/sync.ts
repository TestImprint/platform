import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { createProjectZip } from "../../lib/codegen/archive";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { LocalSyncError } from "../integrations/local-sync";
import { QaseError } from "../integrations/qase";
import { validateTree } from "../library-diff";
import { previewLibrary, syncLibrary } from "../library-sync";
import { requireAuth, type AppEnv } from "../middleware";
import { readJsonWithSchema } from "../validation";

const id = z.string().min(1).max(128);
const file = z.object({ path: z.string().min(1).max(250), content: z.string() }).strict();
const files = z.array(file).max(50).refine(list => list.reduce((bytes, f) => bytes + Buffer.byteLength(f.content), 0) <= 4 * 1024 * 1024, "Select at most 4 MiB of files.");
const local = z.object({
  source: z.enum(["playwright", "cypress", "junit", "xunit"]),
  project: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]+$/u), files: files.optional(),
}).strict();
const qase = z.object({ source: z.literal("qase"), code: z.string().trim().regex(/^[a-zA-Z]{2,10}$/).toUpperCase() }).strict();
const commit = {
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  actions: z.array(z.object({ key: z.string().min(1).max(512), direction: z.enum(["pull", "push"]) }).strict()).min(1).max(1000),
};
const write = requireWorkspacePermission("cases:write", "suites:write");
const cases = z.array(id).max(1000).refine(ids => ids.length === new Set(ids).size, "Select each case once.");

export const syncRoutes = new Hono<AppEnv>();
syncRoutes.use("*", requireAuth);
syncRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof QaseError) return c.json({ error: error.message }, 502);
  if (error instanceof LocalSyncError) return c.json({ error: error.message }, 400);
  if ("code" in error && error.code === "P2002") return c.json({ error: "This item already has a link. Review the latest preview." }, 409);
  console.error("[sync] Library sync failed.");
  return c.json({ error: "Sync failed. Refresh the preview and check the saved changes." }, 500);
});

syncRoutes.post("/preview", write, async c => {
  const input = await readJsonWithSchema(c, z.discriminatedUnion("source", [qase, local]));
  c.header("Cache-Control", "no-store");
  return c.json(await previewLibrary(c.get("workspaceId"), input));
});

syncRoutes.post("/apply", write, async c => {
  const body = await readJsonWithSchema(c, z.discriminatedUnion("source", [qase.extend(commit), local.extend(commit)]));
  c.header("Cache-Control", "no-store");
  return c.json(await syncLibrary(c.get("workspaceId"), c.get("userId"), body, body.revision, body.actions));
});

syncRoutes.post("/download", write, async c => {
  const body = await readJsonWithSchema(c, z.object({ files }).strict());
  try {
    const bytes = createProjectZip(body.files);
    return new Response(new Uint8Array(bytes), { headers: {
      "Content-Type": "application/zip", "Content-Disposition": "attachment; filename=testimprint-sync.zip", "Cache-Control": "no-store",
    } });
  } catch {
    return c.json({ error: "Select files with distinct, safe relative paths." }, 400);
  }
});

syncRoutes.get("/members", async c => {
  const where = { workspaceId: c.get("workspaceId") };
  const [suites, cases] = await Promise.all([
    prisma.suite.findMany({ where, select: { id: true, name: true, parentId: true }, orderBy: { name: "asc" } }),
    prisma.testCase.findMany({ where, select: { id: true, title: true, suiteId: true }, orderBy: { title: "asc" } }),
  ]);
  return c.json({ suites, cases });
});

syncRoutes.put("/suites/:id/members", requireWorkspacePermission("suites:write"), async c => {
  const suiteId = c.req.param("id"), workspaceId = c.get("workspaceId");
  const { caseIds, previousCaseIds } = await readJsonWithSchema(c, z.object({ caseIds: cases, previousCaseIds: cases.optional() }).strict());
  await prisma.$transaction(async tx => {
    const suite = await tx.suite.findFirst({ where: { id: suiteId, workspaceId }, select: { id: true } });
    if (!suite) throw new HTTPException(404, { message: "Suite not found." });
    const current = await tx.testCase.findMany({ where: { workspaceId, suiteId }, select: { id: true } });
    if (previousCaseIds && (current.length !== previousCaseIds.length || current.some(i => !previousCaseIds.includes(i.id)))) {
      throw new HTTPException(409, { message: "Suite membership changed. Refresh and try again." });
    }
    const selected = await tx.testCase.findMany({ where: { workspaceId, id: { in: caseIds } }, select: { suiteId: true } });
    if (selected.length !== caseIds.length) throw new HTTPException(404, { message: "Case not found." });
    if (selected.some(i => i.suiteId && i.suiteId !== suiteId)) throw new HTTPException(409, { message: "Remove the case from its current suite first." });
    await tx.testCase.updateMany({ where: { workspaceId, suiteId, id: { notIn: caseIds } }, data: { suiteId: null } });
    await tx.testCase.updateMany({ where: { workspaceId, suiteId: null, id: { in: caseIds } }, data: { suiteId } });
  });
  return c.json({ ok: true });
});

syncRoutes.put("/suites/:id/parent", requireWorkspacePermission("suites:write"), async c => {
  const suiteId = c.req.param("id"), workspaceId = c.get("workspaceId");
  const { parentId } = await readJsonWithSchema(c, z.object({ parentId: id.nullable() }).strict());
  await prisma.$transaction(async tx => {
    const suites = await tx.suite.findMany({ where: { workspaceId }, select: { id: true, parentId: true } });
    if (!suites.some(i => i.id === suiteId) || (parentId && !suites.some(i => i.id === parentId))) {
      throw new HTTPException(404, { message: "Suite not found." });
    }
    validateTree(suites.map(i => ({ kind: "suite", id: i.id, parentId: i.id === suiteId ? parentId : i.parentId, title: "", description: null })));
    await tx.suite.update({ where: { id: suiteId, workspaceId }, data: { parentId } });
  });
  return c.json({ ok: true });
});
