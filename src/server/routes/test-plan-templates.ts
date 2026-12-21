import type { Prisma } from "@prisma/client";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { PlanTemplateAssignment, PlanTemplateRun } from "../../lib/release-api";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { captureTestCaseRevision, previewCaseDefinitions } from "../definitions";
import { requireAuth, type AppEnv } from "../middleware";
import { checkedProject, projectFilter } from "../projects";
import { getPlanDetail, requirePlan, requireRelease, type CaseStatus } from "../release-planning";
import { readJsonWithSchema } from "../validation";

export const testPlanTemplateRoutes = new Hono<AppEnv>();
const write = requireWorkspacePermission("planning:write");
const id = z.string().min(1);
const name = z.string().trim().min(1).max(180);
const version = z.number().int().positive();
const assignment = z.object({ testCaseId: id, assigneeId: id.nullable() }).strict();
const distinct = (cases: PlanTemplateAssignment[]) => new Set(cases.map(item => item.testCaseId)).size === cases.length;
const selection = z.array(assignment).min(1).max(500).refine(distinct, "Select each case once.");
const create = z.object({ name, projectId: id.nullish(), sourcePlanId: id.optional(), cases: selection.optional() })
  .strict().refine(body => !!body.sourcePlanId !== !!body.cases, "Choose an existing plan or provide a case selection.");
const edit = z.object({ name, version, cases: selection }).strict();
const launch = z.object({
  name, version, releaseId: id.nullish(),
  cases: z.array(assignment.extend({ definitionHash: z.string().regex(/^[0-9a-f]{64}$/) }))
    .min(1).max(500).refine(distinct, "Select each case once."),
}).strict();
const summaryFields = { id: true, projectId: true, name: true, version: true, updatedAt: true } as const;
const caseFields = { testCaseId: true, assigneeId: true } as const;
const casesInOrder = { select: caseFields, orderBy: { position: "asc" } } as const;
type DB = Prisma.TransactionClient;

function stale(): never {
  throw new HTTPException(409, { message: "The template or a selected case changed. Review the latest selection before continuing." });
}

async function getTemplate(db: DB, workspaceId: string, templateId: string) {
  const template = await db.testPlanTemplate.findFirst({
    where: { workspaceId, id: templateId }, select: { ...summaryFields, cases: casesInOrder },
  });
  if (!template) throw new HTTPException(404, { message: "Test plan template not found." });
  return template;
}

async function currentAssignees(db: DB, workspaceId: string, cases: PlanTemplateAssignment[]) {
  const ids = cases.flatMap(item => item.assigneeId ? [item.assigneeId] : []);
  const members = await db.workspaceMember.findMany({
    where: { workspaceId, userId: { in: ids } }, select: { userId: true },
  });
  return new Set(members.map(member => member.userId));
}

async function checkAssignments(db: DB, workspaceId: string, cases: PlanTemplateAssignment[]) {
  const members = await currentAssignees(db, workspaceId, cases);
  if (cases.some(item => item.assigneeId && !members.has(item.assigneeId))) {
    throw new HTTPException(400, { message: "Choose current workspace members or clear unavailable assignments." });
  }
}

async function fromPlan(db: DB, workspaceId: string, planId: string) {
  const plan = await requirePlan(workspaceId, planId, db);
  const rows = await db.testPlanCase.findMany({
    where: { testPlanId: plan.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: caseFields,
  });
  if (!rows.length || rows.length > 500) throw new HTTPException(400, { message: "Choose a plan with 1 to 500 cases." });
  return rows.map(({ testCaseId, assigneeId }) => {
    if (!testCaseId) throw new HTTPException(409, { message: "The source plan contains a deleted case. Choose cases manually." });
    return { testCaseId, assigneeId };
  });
}

async function templateRows(db: DB, workspaceId: string, cases: PlanTemplateAssignment[]) {
  const count = await db.testCase.count({ where: { workspaceId, id: { in: cases.map(item => item.testCaseId) } } });
  if (count !== cases.length) throw new HTTPException(404, { message: "Test case not found in this workspace." });
  await checkAssignments(db, workspaceId, cases);
  return cases.map((item, position) => ({ ...item, position }));
}

// Historical results show the outcomes recorded in each cycle. A later revision
// can change live release readiness, but cannot rewrite a recorded pass or failure.
async function history(db: DB, workspaceId: string, templateId: string) {
  const where = { workspaceId, templateId };
  const runs = await db.testPlan.findMany({
    where, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, name: true, createdAt: true, status: true, release: { select: { id: true, name: true } } },
  });
  const counts = await db.testPlanCase.groupBy({
    by: ["testPlanId", "status"], where: { testPlan: where }, _count: true,
  });
  const empty = (): PlanTemplateRun["results"] => ({
    total: 0, passed: 0, failed: 0, blocked: 0, skipped: 0, retest: 0, untested: 0,
  });
  const totals = new Map(runs.map(run => [run.id, empty()]));
  for (const row of counts) {
    const results = totals.get(row.testPlanId)!;
    results.total += row._count;
    results[row.status as CaseStatus] = row._count;
  }
  return runs.map(run => ({ ...run, results: totals.get(run.id)! }));
}

async function detail(db: DB, workspaceId: string, templateId: string) {
  const template = await getTemplate(db, workspaceId, templateId);
  const members = await currentAssignees(db, workspaceId, template.cases);
  const definitions = await previewCaseDefinitions(db, workspaceId, template.cases.map(item => item.testCaseId));
  const cases = template.cases.map(item => {
    const current = definitions.get(item.testCaseId);
    return {
      ...item, title: current?.title ?? "Deleted case", definitionHash: current?.definitionHash ?? null,
      available: !!current?.definitionHash, assigneeAvailable: !item.assigneeId || members.has(item.assigneeId),
    };
  });
  const runs = await history(db, workspaceId, templateId);
  return { ...template, cases, runs, caseCount: cases.length, runCount: runs.length };
}

testPlanTemplateRoutes.get("/", requireAuth, async c => {
  const rows = await prisma.testPlanTemplate.findMany({
    where: { workspaceId: c.get("workspaceId"), projectId: await projectFilter(c) },
    select: { ...summaryFields, _count: { select: { cases: true, runs: true } } },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: 200,
  });
  return c.json(rows.map(({ _count, ...row }) => ({ ...row, caseCount: _count.cases, runCount: _count.runs })));
});

testPlanTemplateRoutes.get("/:id", requireAuth, async c => {
  const template = await prisma.$transaction(tx => detail(tx, c.get("workspaceId"), c.req.param("id")), { timeout: 15_000 });
  return c.json(template);
});

testPlanTemplateRoutes.post("/", requireAuth, write, async c => {
  const workspaceId = c.get("workspaceId");
  const body = await readJsonWithSchema(c, create);
  const template = await prisma.$transaction(async tx => {
    const projectId = await checkedProject(c, body.projectId, tx);
    const cases = body.cases ?? await fromPlan(tx, workspaceId, body.sourcePlanId!);
    const data = await templateRows(tx, workspaceId, cases);
    const row = await tx.testPlanTemplate.create({
      data: { workspaceId, userId: c.get("userId"), projectId, name: body.name, cases: { createMany: { data } } },
    });
    return detail(tx, workspaceId, row.id);
  }, { timeout: 15_000 });
  return c.json(template, 201);
});

testPlanTemplateRoutes.patch("/:id", requireAuth, write, async c => {
  const workspaceId = c.get("workspaceId");
  const templateId = c.req.param("id");
  const body = await readJsonWithSchema(c, edit);
  const template = await prisma.$transaction(async tx => {
    const changed = await tx.testPlanTemplate.updateMany({
      where: { id: templateId, workspaceId, version: body.version },
      data: { name: body.name, version: { increment: 1 } },
    });
    if (!changed.count) {
      await getTemplate(tx, workspaceId, templateId);
      stale();
    }
    const rows = await templateRows(tx, workspaceId, body.cases);
    await tx.testPlanTemplateCase.deleteMany({ where: { templateId } });
    await tx.testPlanTemplateCase.createMany({ data: rows.map(row => ({ ...row, templateId })) });
    return detail(tx, workspaceId, templateId);
  }, { timeout: 15_000 });
  return c.json(template);
});

testPlanTemplateRoutes.post("/:id/runs", requireAuth, write, async c => {
  const workspaceId = c.get("workspaceId");
  const userId = c.get("userId");
  const body = await readJsonWithSchema(c, launch);
  const plan = await prisma.$transaction(async tx => {
    const template = await getTemplate(tx, workspaceId, c.req.param("id"));
    const selection = new Map(body.cases.map(item => [item.testCaseId, item]));
    if (template.version !== body.version || template.cases.length !== selection.size) stale();
    if (body.releaseId) {
      const release = await requireRelease(workspaceId, body.releaseId, tx);
      if (["released", "archived"].includes(release.status)) {
        throw new HTTPException(409, { message: "Choose an open release or start an independent run." });
      }
    }
    await checkAssignments(tx, workspaceId, body.cases);
    const data: Prisma.TestPlanCaseCreateManyTestPlanInput[] = [];
    for (const { testCaseId } of template.cases) {
      const item = selection.get(testCaseId);
      if (!item) stale();
      const revision = await captureTestCaseRevision(tx, workspaceId, testCaseId, userId).catch(async error => {
        // A deleted dependency or fixture can make the linked flow impossible
        // to freeze. Keep genuine storage failures distinct from stale scope.
        const current = await previewCaseDefinitions(tx, workspaceId, [testCaseId]);
        if (current.get(testCaseId)?.definitionHash !== item.definitionHash) stale();
        throw error;
      });
      if (revision.definitionHash !== item.definitionHash) stale();
      data.push({
        testCaseId, assigneeId: item.assigneeId, testCaseRevisionId: revision.id,
        definitionHash: revision.definitionHash, definitionSnapshot: revision.definitionSnapshot,
      });
    }
    return tx.testPlan.create({
      data: {
        workspaceId, userId, name: body.name, templateId: template.id, status: "active",
        releaseId: body.releaseId, cases: { createMany: { data } },
      },
    });
  }, { timeout: 15_000 });
  return c.json(await getPlanDetail(workspaceId, plan.id), 201);
});
