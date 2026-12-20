import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { captureDefinition, changeDefinition, type DefinitionType } from "../definitions";
import { readJsonWithSchema } from "../validation";
import { buildRunnerPlan } from "../../lib/runner/runner-plan";

export const definitionRoutes = new Hono<AppEnv>();
const types = new Set(["flow", "test-case", "fragment"]);

definitionRoutes.get("/:type/:id", requireAuth, async (c) => {
  const type = c.req.param("type") as DefinitionType;
  if (!types.has(type)) return c.json({ error: "Unknown definition type." }, 400);
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  await prisma.$transaction((tx) => captureDefinition(tx, workspaceId, type, id, c.get("userId")));
  const revisions = await prisma.definitionRevision.findMany({ where: { workspaceId, entityType: type, entityId: id }, orderBy: { version: "desc" }, take: 100 });
  return c.json(revisions.map((revision) => ({ ...revision, definition: JSON.parse(revision.definition) })));
});

definitionRoutes.post("/:type/:id/restore", requireAuth, async (c) => {
  const type = c.req.param("type") as DefinitionType;
  if (!types.has(type)) return c.json({ error: "Unknown definition type." }, 400);
  const permission = type === "test-case" ? "cases:write" : "flows:write";
  if (!c.get("workspacePermissions").includes(permission)) {
    return c.json({ error: `This action requires ${permission} permission.` }, 403);
  }
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const body = await readJsonWithSchema(c, z.object({ revisionId: z.string().min(1), expectedVersion: z.number().int().positive() }).strict());
  const revision = await prisma.definitionRevision.findFirst({ where: { id: body.revisionId, workspaceId, entityType: type, entityId: id } });
  if (!revision) return c.json({ error: "Revision not found." }, 404);
  const definition = JSON.parse(revision.definition);
  const result = await changeDefinition(workspaceId, type, id, c.get("userId"), async (tx) => {
    const latest = await tx.definitionRevision.findFirst({ where: { workspaceId, entityType: type, entityId: id }, orderBy: { version: "desc" } });
    if (latest?.version !== body.expectedVersion) return null;
    if (type === "flow") {
      const dependencies: string[] = definition.dependencies ?? [];
      if (dependencies.includes(id)) throw new HTTPException(409, { message: "A restored flow cannot depend on itself." });
      const flow = await tx.flow.update({ where: { id, workspaceId }, data: {
        name: definition.name, source: definition.source, steps: JSON.stringify(definition.steps), stepCount: definition.steps.length,
        setupSteps: JSON.stringify(definition.setupSteps), teardownSteps: JSON.stringify(definition.teardownSteps), dependencies: JSON.stringify(dependencies), fragmentIds: JSON.stringify(definition.fragmentIds ?? []), networkMocks: JSON.stringify(definition.networkMocks ?? []),
      } });
      // Resolve references under the same write transaction as the restore.
      // Throwing rolls back the entity and revision history together.
      try { await buildRunnerPlan(tx, flow); } catch {
        throw new HTTPException(409, { message: "This revision references a missing or unavailable flow or fragment." });
      }
      return flow;
    }
    if (type === "fragment") return tx.flowFragment.update({ where: { id, workspaceId }, data: { name: definition.name, description: definition.description, steps: JSON.stringify(definition.steps), version: { increment: 1 } } });
    if (definition.flowId && !(await tx.flow.findFirst({ where: { id: definition.flowId, workspaceId } }))) throw new HTTPException(409, { message: "The linked flow no longer exists." });
    const { steps, linkedFlow: _linkedFlow, id: _id, ...fields } = definition;
    await tx.testCaseStep.deleteMany({ where: { testCaseId: id } });
    return tx.testCase.update({ where: { id, workspaceId }, data: { ...fields, tags: JSON.stringify(fields.tags), steps: { create: steps.map((step: { id?: string; position: number; instruction: string; expectedResult: string | null }) => ({ id: step.id, position: step.position, instruction: step.instruction, expectedResult: step.expectedResult })) } } });
  });
  return result ? c.json({ ok: true }) : c.json({ error: "This definition changed. Refresh its history before restoring." }, 409);
});
