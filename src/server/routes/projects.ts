import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireWorkspacePermission, type WorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { auditProjectChange, checkedProject, type AssignedItem } from "../projects";
import { readJsonWithSchema } from "../validation";

export const projectRoutes = new Hono<AppEnv>();
const manage = requireWorkspacePermission("flows:write");
const fields = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).optional(),
}).strict();
const select = { id: true, name: true, description: true, createdAt: true, updatedAt: true, createdById: true };
const counts = { flows: true, suites: true, testCases: true, releases: true, requirements: true, testPlanTemplates: true };
function projectCounts({ flows, ...rest }: Record<keyof typeof counts, number>) {
  return { tests: flows, ...rest };
}

projectRoutes.get("/", requireAuth, async c => {
  const workspaceId = c.get("workspaceId");
  const where = { workspaceId, projectId: null };
  const [items, tests, suites, testCases, releases, requirements, testPlanTemplates] = await prisma.$transaction([
    prisma.project.findMany({ where: { workspaceId }, orderBy: { nameKey: "asc" }, select: { ...select, _count: { select: counts } } }),
    prisma.flow.count({ where }), prisma.suite.count({ where }), prisma.testCase.count({ where }),
    prisma.release.count({ where }), prisma.requirement.count({ where }), prisma.testPlanTemplate.count({ where }),
  ]);
  c.header("Cache-Control", "private, no-store");
  return c.json({
    projects: items.map(({ _count, ...project }) => ({ ...project, counts: projectCounts(_count) })),
    unassigned: { tests, suites, testCases, releases, requirements, testPlanTemplates },
  });
});

function projectError(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === "P2002") throw new HTTPException(409, { message: "A project with this name already exists." });
  if (code === "P2025") throw new HTTPException(404, { message: "Project not found." });
  throw error;
}

projectRoutes.post("/", requireAuth, manage, async c => {
  const body = await readJsonWithSchema(c, fields);
  const project = await prisma.project.create({
    data: { ...body, nameKey: body.name.toLowerCase(), workspaceId: c.get("workspaceId"), createdById: c.get("userId") },
    select,
  }).catch(projectError);
  return c.json({ project }, 201);
});

projectRoutes.patch("/:id", requireAuth, manage, async c => {
  const body = await readJsonWithSchema(c, fields.partial());
  if (!Object.keys(body).length) return c.json({ error: "Provide a name or description." }, 400);
  const project = await prisma.project.update({
    where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") },
    data: { ...body, nameKey: body.name?.toLowerCase() }, select,
  }).catch(projectError);
  return c.json({ project });
});

function checkWrite(c: Context<AppEnv>, permission: WorkspacePermission) {
  if (!c.get("workspacePermissions").includes(permission)) {
    throw new HTTPException(403, { message: `This action requires ${permission} permission.` });
  }
}

projectRoutes.delete("/:id", requireAuth, manage, async c => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const moved = await prisma.$transaction(async tx => {
    const project = await tx.project.findFirstOrThrow({ where: { id, workspaceId }, select: { _count: { select: counts } } });
    const moved = projectCounts(project._count);
    if (moved.testCases) checkWrite(c, "cases:write");
    if (moved.suites) checkWrite(c, "suites:write");
    if (moved.releases || moved.requirements || moved.testPlanTemplates) checkWrite(c, "planning:write");
    // Foreign keys unassign the items without changing definitions, evidence or approval state.
    await tx.project.delete({ where: { id, workspaceId } });
    return moved;
  }).catch(projectError);
  return c.json({ moved });
});

const ids = z.array(z.string().min(1)).default([]);
const moveRequest = z.object({
  projectId: z.string().min(1).nullable(),
  flowIds: ids, suiteIds: ids, testCaseIds: ids, releaseIds: ids, requirementIds: ids,
  includeSuiteTests: z.boolean().optional(), includeLinkedCases: z.boolean().optional(),
}).strict();
const assignment = { id: true, projectId: true };
const movePermissions = {
  tests: "flows:write", suites: "suites:write", testCases: "cases:write",
  releases: "planning:write", requirements: "planning:write", testPlanTemplates: "planning:write",
} as const;
const assignUnassignedRequest = z.object({
  projectId: z.string().trim().min(1),
  kinds: z.array(z.enum(["tests", "suites", "testCases", "releases", "requirements", "testPlanTemplates"]))
    .min(1).max(6).refine(kinds => new Set(kinds).size === kinds.length, "Select each item type once."),
  revision: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).strict();
const maxAssignments = 10_000;
const batchSize = 200;

function stalePreview(): never {
  throw new HTTPException(409, { message: "The selection changed. Review the unassigned items again." });
}

projectRoutes.post("/assign-unassigned", requireAuth, async c => {
  const { projectId, kinds, revision } = await readJsonWithSchema(c, assignUnassignedRequest);
  for (const kind of kinds) checkWrite(c, movePermissions[kind]);
  const workspaceId = c.get("workspaceId");
  const where = { workspaceId, projectId: null };
  const result = await prisma.$transaction(async tx => {
    await checkedProject(c, projectId, tx);
    const totals = { tests: 0, suites: 0, testCases: 0, releases: 0, requirements: 0, testPlanTemplates: 0 };
    let remaining = maxAssignments;
    const find = () => ({ where, select: assignment, orderBy: { id: "asc" as const }, take: remaining + 1 });
    const update = (items: AssignedItem[]) => ({
      where: { ...where, id: { in: items.map(item => item.id) } }, data: { projectId },
    });
    type Batch = ReturnType<typeof update>;
    const sources = {
      tests: { type: "flow", read: () => tx.flow.findMany(find()), write: (args: Batch) => tx.flow.updateMany(args) },
      suites: { type: "suite", read: () => tx.suite.findMany(find()), write: (args: Batch) => tx.suite.updateMany(args) },
      testCases: { type: "test-case", read: () => tx.testCase.findMany(find()), write: (args: Batch) => tx.testCase.updateMany(args) },
      releases: { type: "release", read: () => tx.release.findMany(find()), write: (args: Batch) => tx.release.updateMany(args) },
      requirements: { type: "requirement", read: () => tx.requirement.findMany(find()), write: (args: Batch) => tx.requirement.updateMany(args) },
      testPlanTemplates: { type: "test-plan-template", read: () => tx.testPlanTemplate.findMany(find()), write: (args: Batch) => tx.testPlanTemplate.updateMany(args) },
    };
    // An equal count can hide replacements. Bind the preview to every selected ID,
    // including the choice of empty kinds, independent of checkbox order.
    const hash = createHash("sha256").update(JSON.stringify([workspaceId, projectId]));
    const selection = [];
    for (const kind of kinds.sort()) {
      const source = sources[kind];
      const items = await source.read();
      if (items.length > remaining) {
        if (revision) stalePreview();
        throw new HTTPException(400, { message: "Assign up to 10,000 items at once. Select fewer types or move smaller groups first." });
      }
      remaining -= items.length;
      totals[kind] = items.length;
      hash.update(JSON.stringify([kind, items.map(item => item.id)]));
      selection.push({ source, items });
    }
    const current = hash.digest("hex");
    if (!revision) return { counts: totals, revision: current };
    if (revision !== current) stalePreview();

    for (const { source, items } of selection) {
      for (let offset = 0; offset < items.length; offset += batchSize) {
        const batch = items.slice(offset, offset + batchSize);
        const moved = await source.write(update(batch));
        if (moved.count !== batch.length) stalePreview();
        const recorded = await tx.auditEvent.createMany({
          data: batch.map(item => auditProjectChange(c, source.type, item, projectId)),
        });
        if (recorded.count !== batch.length) {
          throw new HTTPException(500, { message: "Unable to record the assignment. No items were moved." });
        }
      }
    }
    return { moved: totals };
  }, { timeout: 15_000 });
  c.header("Cache-Control", "private, no-store");
  return c.json(result);
});

function cascade(items: AssignedItem[], links: { parent: AssignedItem; child: AssignedItem }[], destination: string | null) {
  const selected = new Map(items.map(item => [item.id, item]));
  const skipped = new Set<string>();
  for (const { parent, child } of links) {
    if (selected.has(child.id) || child.projectId === destination) continue;
    if (child.projectId === null || child.projectId === parent.projectId) {
      selected.set(child.id, child);
      skipped.delete(child.id);
    } else {
      skipped.add(child.id);
    }
  }
  return { items: [...selected.values()], skipped: skipped.size };
}

projectRoutes.post("/move", requireAuth, async c => {
  const body = await readJsonWithSchema(c, moveRequest);
  const { projectId, flowIds, suiteIds, testCaseIds, releaseIds, requirementIds } = body;
  const size = flowIds.length + suiteIds.length + testCaseIds.length + releaseIds.length + requirementIds.length;
  if (!size || size > 500) return c.json({ error: "Select between 1 and 500 items." }, 400);
  if (flowIds.length || body.includeSuiteTests) checkWrite(c, movePermissions.tests);
  if (suiteIds.length) checkWrite(c, movePermissions.suites);
  if (testCaseIds.length || body.includeLinkedCases) checkWrite(c, movePermissions.testCases);
  if (releaseIds.length) checkWrite(c, movePermissions.releases);
  if (requirementIds.length) checkWrite(c, movePermissions.requirements);
  const workspaceId = c.get("workspaceId");
  const find = (ids: string[]) => ({ where: { workspaceId, id: { in: ids } }, select: assignment });
  const result = await prisma.$transaction(async tx => {
    await checkedProject(c, projectId, tx);
    const suites = await tx.suite.findMany(find(suiteIds));
    const flows = await tx.flow.findMany(find(flowIds));
    const testCases = await tx.testCase.findMany(find(testCaseIds));
    const releases = await tx.release.findMany(find(releaseIds));
    const requirements = await tx.requirement.findMany(find(requirementIds));
    if (suites.length !== new Set(suiteIds).size || flows.length !== new Set(flowIds).size ||
        testCases.length !== new Set(testCaseIds).size || releases.length !== new Set(releaseIds).size ||
        requirements.length !== new Set(requirementIds).size) {
      throw new HTTPException(404, { message: "One or more items could not be found." });
    }
    const suiteTests = body.includeSuiteTests && suiteIds.length ? await tx.suiteFlow.findMany({
      where: { suiteId: { in: suiteIds }, flow: { workspaceId } },
      select: { suite: { select: assignment }, flow: { select: assignment } },
    }) : [];
    const tests = cascade(flows, suiteTests.map(({ suite, flow }) => ({ parent: suite, child: flow })), projectId);
    const linked = body.includeLinkedCases && tests.items.length ? await tx.testCase.findMany({
      where: { workspaceId, flowId: { in: tests.items.map(item => item.id) } },
      select: { ...assignment, flow: { select: assignment } },
    }) : [];
    const cases = cascade(testCases, linked.flatMap(item => item.flow ? [{ parent: item.flow, child: item }] : []), projectId);
    const changes: ReturnType<typeof auditProjectChange>[] = [];
    function update(kind: string, items: AssignedItem[]) {
      const ids = items.filter(item => item.projectId !== projectId).map(item => {
        changes.push(auditProjectChange(c, kind, item, projectId));
        return item.id;
      });
      return { where: { workspaceId, id: { in: ids } }, data: { projectId } };
    }
    const moved = {
      tests: (await tx.flow.updateMany(update("flow", tests.items))).count,
      suites: (await tx.suite.updateMany(update("suite", suites))).count,
      testCases: (await tx.testCase.updateMany(update("test-case", cases.items))).count,
      releases: (await tx.release.updateMany(update("release", releases))).count,
      requirements: (await tx.requirement.updateMany(update("requirement", requirements))).count,
    };
    if (changes.length) await tx.auditEvent.createMany({ data: changes });
    return { moved, skipped: { tests: tests.skipped, testCases: cases.skipped } };
  });
  return c.json(result);
});
