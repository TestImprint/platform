import { projectFilter, checkedProject, auditProjectUpdate } from "../projects";
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { prisma } from "../db";
import { verifyInteractiveSession } from "../auth";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { captureTestCaseRevision } from "../definitions";
import { readReleaseSecurity, releaseSecurityInput } from "../release-security";
import { readJsonWithSchema } from "../validation";
import { launchSuiteRuns, SuiteRunLaunchError } from "../suite-runner";
import {
  assertPlanEditable, CASE_STATUSES, evaluatePlanCase, getPlanDetail, getReleaseDetail,
  getRequirementCoverage, parseStoredJson, readCaseDefinition, requirePlan, requireRelease, validateAssignee,
} from "../release-planning";

export const releaseRoutes = new Hono<AppEnv>();
export const testPlanRoutes = new Hono<AppEnv>();
export const requirementRoutes = new Hono<AppEnv>();
const write = requireWorkspacePermission("planning:write");
const review = requireWorkspacePermission("runs:review");
const title = z.string().trim().min(1).max(180);
const optionalDescription = z.string().max(8000).nullable().optional();
const optionalId = z.string().min(1).nullable().optional();
const caseIds = z.array(z.string().min(1)).min(1).max(200).refine((ids) => new Set(ids).size === ids.length, "Select each test case once.");
const releaseSchema = z.object({ projectId: optionalId, name: title, description: optionalDescription, targetDate: z.string().datetime().nullable().optional(), status: z.enum(["draft", "active", "released", "archived"]).optional() }).strict();
const planSchema = z.object({ name: title, description: optionalDescription, releaseId: optionalId, suiteId: optionalId, status: z.enum(["draft", "active", "completed", "archived"]).optional() }).strict();
const requirementSchema = z.object({ projectId: optionalId, key: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, "Use letters, numbers, dots, underscores, or hyphens for the requirement key."), title, description: optionalDescription, releaseId: optionalId, status: z.enum(["draft", "active", "archived"]).optional() }).strict();
const evidenceUrl = z.string().url().max(2000).refine((value) => {
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
}, "Evidence must use HTTP or HTTPS without embedded credentials.");
const stepResultSchema = z.object({ index: z.number().int().min(0), status: z.enum(CASE_STATUSES), notes: z.string().max(2000).default("") }).strict();
const resultSchema = z.object({
  status: z.enum(CASE_STATUSES).optional(), assigneeId: optionalId, notes: z.string().max(8000).optional(),
  evidence: z.array(evidenceUrl).max(20).optional(), stepResults: z.array(stepResultSchema).max(500).optional(),
  runId: optionalId, expectedUpdatedAt: z.string().datetime().optional(),
}).strict().refine((value) => Object.keys(value).some((key) => key !== "expectedUpdatedAt"), "Provide an update.");

function requireManager(permissions: AppEnv["Variables"]["workspacePermissions"]) {
  if (!permissions.includes("quality:manage")) throw new HTTPException(403, { message: "Approving release readiness requires quality:manage permission." });
}

async function validateReferences(workspaceId: string, values: { releaseId?: string | null; suiteId?: string | null }) {
  if (values.releaseId) {
    const release = await requireRelease(workspaceId, values.releaseId);
    if (["released", "archived"].includes(release.status)) throw new HTTPException(409, { message: "Reopen the release before changing its scope." });
  }
  if (values.suiteId && !await prisma.suite.findFirst({ where: { id: values.suiteId, workspaceId }, select: { id: true } })) throw new HTTPException(400, { message: "Choose a suite from this workspace." });
}

function duplicateKey(error: unknown): never {
  if (error && typeof error === "object" && "code" in error && error.code === "P2002") throw new HTTPException(409, { message: "That key or test selection already exists." });
  throw error;
}

releaseRoutes.get("/", requireAuth, async (c) => c.json(await prisma.release.findMany({ where: { workspaceId: c.get("workspaceId"), projectId: await projectFilter(c) }, orderBy: { createdAt: "desc" }, take: 200, include: { _count: { select: { testPlans: true, requirements: true } } } })));
releaseRoutes.post("/", requireAuth, write, async (c) => {
  const body = await readJsonWithSchema(c, releaseSchema);
  await checkedProject(c, body.projectId);
  if (body.status === "released") throw new HTTPException(400, { message: "Create a release, add its test plan, then approve readiness." });
  return c.json(await prisma.release.create({ data: { ...body, targetDate: body.targetDate ? new Date(body.targetDate) : null, workspaceId: c.get("workspaceId"), userId: c.get("userId") } }), 201);
});
releaseRoutes.get("/:id", requireAuth, async (c) => c.json(await getReleaseDetail(c.get("workspaceId"), c.req.param("id"))));
releaseRoutes.patch("/:id", requireAuth, write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const release = await requireRelease(workspaceId, c.req.param("id"));
  const { securityGate, expectedUpdatedAt, ...body } = await readJsonWithSchema(c, releaseSchema.partial().extend({
    securityGate: releaseSecurityInput.optional(),
    expectedUpdatedAt: z.string().datetime().optional(),
  }));
  const settingGate = securityGate !== undefined;
  const moveOnly = body.projectId !== undefined && Object.keys(body).length === 1;
  if (settingGate || body.status === "released" || (!moveOnly && ["released", "archived"].includes(release.status))) {
    const session = c.get("isApiKey") ? null : await verifyInteractiveSession(c);
    if (!session || session.userId !== c.get("userId")) {
      throw new HTTPException(403, { message: "Sign in to manage release approval or security requirements." });
    }
    requireManager(c.get("workspacePermissions"));
  }
  if (expectedUpdatedAt !== undefined && Date.parse(expectedUpdatedAt) !== release.updatedAt.getTime()) {
    throw new HTTPException(409, { message: "The release changed. Refresh and review it again." });
  }
  if (settingGate && Object.keys(body).length) throw new HTTPException(400, { message: "Save security requirements separately from other release changes." });
  await checkedProject(c, body.projectId);
  if (!moveOnly && ["released", "archived"].includes(release.status) && body.status !== "active" && body.status !== "archived") throw new HTTPException(409, { message: "Reopen the release before editing it." });
  const securityError = "A passing security report for the release commit is required.";
  if (body.status === "released") {
    const detail = await getReleaseDetail(workspaceId, release.id);
    if (detail.securityGate && detail.securityGate.status !== "passed") throw new HTTPException(409, { message: securityError });
    if (!detail.readiness.ready) throw new HTTPException(409, { message: "Every selected test and active requirement must have current passing evidence." });
  }
  const fields = settingGate ? {
    securityCommitSha: securityGate?.commitSha ?? null, securityReportId: securityGate?.reportId ?? null,
  } : {};
  await prisma.$transaction(async tx => {
    // Check the exact pinned report again in the write transaction and fence
    // concurrent gate edits or approvals against the revision we reviewed.
    if (settingGate || body.status === "released") {
      const gate = await readReleaseSecurity({ ...release, ...fields }, tx);
      if (body.status === "released" && gate && gate.status !== "passed") throw new HTTPException(409, { message: securityError });
      if (settingGate && gate?.reportId && !gate.report) {
        throw new HTTPException(400, { message: "Choose a security report from this workspace with the exact release commit." });
      }
    }
    await auditProjectUpdate(tx, c, "release", release, body.projectId);
    const result = await tx.release.updateMany({
      where: {
        id: release.id, workspaceId, status: release.status, updatedAt: release.updatedAt,
        securityCommitSha: release.securityCommitSha, securityReportId: release.securityReportId,
      },
      data: { ...body, ...fields, ...(body.targetDate !== undefined ? { targetDate: body.targetDate ? new Date(body.targetDate) : null } : {}) },
    });
    if (!result.count) throw new HTTPException(409, { message: "The release changed. Refresh and review it again." });
    if (settingGate || (body.status === "released" && release.securityCommitSha)) {
      const prior = { commitSha: release.securityCommitSha, reportId: release.securityReportId };
      await tx.auditEvent.create({ data: {
        workspaceId, actorId: c.get("userId"), targetType: "release", targetId: release.id,
        action: settingGate ? "release.security.changed" : "release.security.approved",
        metadata: JSON.stringify(settingGate ? { prior, next: securityGate } : prior),
      } });
    }
  });
  return c.json(await getReleaseDetail(workspaceId, release.id));
});
releaseRoutes.delete("/:id", requireAuth, write, async (c) => {
  const release = await requireRelease(c.get("workspaceId"), c.req.param("id"));
  const deleted = await prisma.release.deleteMany({ where: {
    id: release.id, workspaceId: release.workspaceId, updatedAt: release.updatedAt,
    status: "draft", securityCommitSha: null, securityReportId: null,
    testPlans: { none: {} }, requirements: { none: {} },
  } });
  if (!deleted.count) throw new HTTPException(409, { message: "Only empty draft releases without security requirements can be deleted. Archive this release to retain its evidence." });
  return c.body(null, 204);
});

testPlanRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const projectId = await projectFilter(c);
  const suites = projectId === undefined ? [] : await prisma.suite.findMany({ where: { workspaceId, projectId }, select: { id: true } });
  const scope = projectId === undefined ? {} : {
    OR: [
      { release: { projectId } },
      { releaseId: null, suiteId: { in: suites.map(item => item.id) } },
      ...(projectId === null ? [{ releaseId: null, suiteId: null }] : []),
    ],
  };
  return c.json(await prisma.testPlan.findMany({ where: { workspaceId, ...scope, ...(c.req.query("releaseId") ? { releaseId: c.req.query("releaseId") } : {}) }, orderBy: { createdAt: "desc" }, take: 200, include: { _count: { select: { cases: true } }, release: { select: { id: true, name: true } } } }));
});
testPlanRoutes.post("/", requireAuth, write, async (c) => {
  const body = await readJsonWithSchema(c, planSchema.extend({ testCaseIds: caseIds.optional() }));
  const workspaceId = c.get("workspaceId");
  await validateReferences(workspaceId, body);
  if (body.status === "completed") throw new HTTPException(400, { message: "Complete the plan after collecting passing evidence." });
  const { testCaseIds = [], ...fields } = body;
  const plan = await prisma.$transaction(async (tx) => {
    const created = await tx.testPlan.create({ data: { ...fields, workspaceId, userId: c.get("userId") } });
    for (const testCaseId of testCaseIds) {
      const revision = await captureTestCaseRevision(tx, workspaceId, testCaseId, c.get("userId"));
      if (!revision) throw new HTTPException(404, { message: "Test case not found in this workspace." });
      await tx.testPlanCase.create({ data: { testPlanId: created.id, testCaseId, testCaseRevisionId: revision.id, definitionSnapshot: revision.definitionSnapshot, definitionHash: revision.definitionHash } });
    }
    return created;
  });
  return c.json(await getPlanDetail(workspaceId, plan.id), 201);
});
testPlanRoutes.get("/:id", requireAuth, async (c) => c.json(await getPlanDetail(c.get("workspaceId"), c.req.param("id"))));
testPlanRoutes.patch("/:id", requireAuth, write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const plan = await requirePlan(workspaceId, c.req.param("id"));
  const body = await readJsonWithSchema(c, planSchema.partial());
  if (plan.release && ["released", "archived"].includes(plan.release.status)) throw new HTTPException(409, { message: "Reopen the release before editing its plan." });
  if (body.status === "completed" || ["completed", "archived"].includes(plan.status)) requireManager(c.get("workspacePermissions"));
  if (["completed", "archived"].includes(plan.status) && body.status !== "active" && body.status !== "archived") throw new HTTPException(409, { message: "Reopen the plan before changing its scope." });
  if (body.status === "completed" && !(await getPlanDetail(workspaceId, plan.id)).readiness.ready) throw new HTTPException(409, { message: "Every case must have current passing evidence before completing the plan." });
  await validateReferences(workspaceId, body);
  await prisma.testPlan.update({ where: { id: plan.id }, data: body });
  return c.json(await getPlanDetail(workspaceId, plan.id));
});
testPlanRoutes.delete("/:id", requireAuth, write, async (c) => {
  const plan = await requirePlan(c.get("workspaceId"), c.req.param("id"));
  assertPlanEditable(plan);
  if (await prisma.testPlanCaseResult.count({ where: { testPlanCase: { testPlanId: plan.id } } })) throw new HTTPException(409, { message: "Archive a plan with execution history instead of deleting it." });
  await prisma.testPlan.delete({ where: { id: plan.id } });
  return c.body(null, 204);
});
testPlanRoutes.post("/:id/cases", requireAuth, write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const plan = await requirePlan(workspaceId, c.req.param("id"));
  assertPlanEditable(plan);
  const { testCaseIds } = await readJsonWithSchema(c, z.object({ testCaseIds: caseIds }).strict());
  const existingCases = await prisma.testPlanCase.findMany({ where: { testPlanId: plan.id }, select: { testCaseId: true } });
  if (existingCases.length + testCaseIds.filter((id) => !existingCases.some((entry) => entry.testCaseId === id)).length > 500) throw new HTTPException(400, { message: "A plan can contain up to 500 cases." });
  await prisma.$transaction(async (tx) => {
    for (const testCaseId of testCaseIds) {
      const revision = await captureTestCaseRevision(tx, workspaceId, testCaseId, c.get("userId"));
      if (!revision) throw new HTTPException(404, { message: "Test case not found in this workspace." });
      await tx.testPlanCase.upsert({ where: { testPlanId_testCaseId: { testPlanId: plan.id, testCaseId } }, create: { testPlanId: plan.id, testCaseId, testCaseRevisionId: revision.id, definitionSnapshot: revision.definitionSnapshot, definitionHash: revision.definitionHash }, update: {} });
    }
  });
  return c.json(await getPlanDetail(workspaceId, plan.id));
});
testPlanRoutes.delete("/:id/cases/:caseId", requireAuth, write, async (c) => {
  const plan = await requirePlan(c.get("workspaceId"), c.req.param("id"));
  assertPlanEditable(plan);
  const entry = await prisma.testPlanCase.findFirst({ where: { id: c.req.param("caseId"), testPlanId: plan.id } });
  if (!entry) throw new HTTPException(404, { message: "Plan case not found." });
  if (await prisma.testPlanCaseResult.count({ where: { testPlanCaseId: entry.id } })) throw new HTTPException(409, { message: "A case with execution history must remain in this cycle. Create a new plan for a different scope." });
  await prisma.testPlanCase.delete({ where: { id: entry.id } });
  return c.body(null, 204);
});
testPlanRoutes.post("/:id/cases/:caseId/refresh", requireAuth, write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const plan = await requirePlan(workspaceId, c.req.param("id"));
  assertPlanEditable(plan);
  const entry = await prisma.testPlanCase.findFirst({ where: { id: c.req.param("caseId"), testPlanId: plan.id } });
  if (!entry?.testCaseId) throw new HTTPException(404, { message: "The source test case is no longer available." });
  await prisma.$transaction(async (tx) => {
    const revision = await captureTestCaseRevision(tx, workspaceId, entry.testCaseId!, c.get("userId"));
    if (!revision) throw new HTTPException(404, { message: "Test case not found." });
    await tx.testPlanCase.update({ where: { id: entry.id }, data: { testCaseRevisionId: revision.id, definitionHash: revision.definitionHash, definitionSnapshot: revision.definitionSnapshot, status: "retest", runId: null, notes: "", evidence: "[]", stepResults: "[]", completedAt: null } });
  });
  return c.json(await getPlanDetail(workspaceId, plan.id));
});
testPlanRoutes.get("/:id/cases/:caseId/history", requireAuth, async (c) => {
  const plan = await requirePlan(c.get("workspaceId"), c.req.param("id"));
  const entry = await prisma.testPlanCase.findFirst({ where: { id: c.req.param("caseId"), testPlanId: plan.id } });
  if (!entry) throw new HTTPException(404, { message: "Plan case not found." });
  const results = await prisma.testPlanCaseResult.findMany({ where: { testPlanCaseId: entry.id }, orderBy: { createdAt: "desc" }, take: 100 });
  const members = await prisma.workspaceMember.findMany({ where: { workspaceId: plan.workspaceId, userId: { in: results.map((result) => result.userId) } }, select: { user: { select: { id: true, name: true, email: true } } } });
  return c.json(results.map((item) => ({ ...item, user: members.find((member) => member.user.id === item.userId)?.user || null, evidence: parseStoredJson(item.evidence, []), stepResults: parseStoredJson(item.stepResults, []) })));
});
testPlanRoutes.patch("/:id/cases/:caseId", requireAuth, review, async (c) => {
  const workspaceId = c.get("workspaceId");
  const plan = await requirePlan(workspaceId, c.req.param("id"));
  assertPlanEditable(plan);
  const entry = await prisma.testPlanCase.findFirst({ where: { id: c.req.param("caseId"), testPlanId: plan.id } });
  if (!entry) throw new HTTPException(404, { message: "Plan case not found." });
  const body = await readJsonWithSchema(c, resultSchema);
  await validateAssignee(workspaceId, body.assigneeId);
  if (body.expectedUpdatedAt && new Date(body.expectedUpdatedAt).getTime() !== entry.updatedAt.getTime()) throw new HTTPException(409, { message: "Another tester updated this case. Refresh before saving." });
  const definition = readCaseDefinition(entry.definitionSnapshot);
  const steps = body.stepResults ?? parseStoredJson<z.infer<typeof stepResultSchema>[]>(entry.stepResults, []);
  if (steps.some((step) => step.index >= definition.steps.length) || new Set(steps.map((step) => step.index)).size !== steps.length) throw new HTTPException(400, { message: "Step evidence must refer to distinct steps in the frozen case." });
  const runId = body.runId !== undefined ? body.runId : body.status !== undefined ? null : entry.runId;
  let status = body.status ?? entry.status;
  if (status === "passed" && !runId && definition.steps.some((_, index) => !steps.some((step) => step.index === index && step.status === "passed"))) throw new HTTPException(400, { message: "Pass every frozen step before recording a manual pass." });
  if (body.status && ["blocked", "skipped"].includes(body.status) && !(body.notes ?? entry.notes).trim()) throw new HTTPException(400, { message: "Explain why this case was blocked or skipped." });
  if (runId) {
    const run = await prisma.run.findFirst({ where: { id: runId, workspaceId } });
    if (!run || run.flowId !== (definition.linkedFlow?.id || definition.flowId) || run.createdAt < entry.createdAt) throw new HTTPException(400, { message: "Choose a new run of the frozen case’s linked flow from this workspace." });
    const evaluated = await evaluatePlanCase(workspaceId, { ...entry, runId }, null);
    if (evaluated.effectiveStatus === "stale") throw new HTTPException(409, { message: "The run or source definition differs from this plan’s frozen revision. Refresh the case and rerun." });
    if (body.runId !== undefined) status = ["passed", "failed", "blocked"].includes(evaluated.effectiveStatus) ? evaluated.effectiveStatus : "untested";
  }
  const history = ["status", "notes", "evidence", "stepResults", "runId"].some((key) => key in body);
  await prisma.$transaction(async (tx) => {
    const result = await tx.testPlanCase.updateMany({ where: { id: entry.id, testPlanId: plan.id, updatedAt: entry.updatedAt }, data: {
      status, runId, ...(body.assigneeId !== undefined ? { assigneeId: body.assigneeId } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}), ...(body.evidence !== undefined ? { evidence: JSON.stringify(body.evidence) } : {}),
      ...(body.stepResults !== undefined ? { stepResults: JSON.stringify(steps) } : {}),
      ...(body.status !== undefined || body.runId !== undefined ? { completedAt: ["untested", "retest"].includes(status) ? null : new Date() } : {}),
    } });
    if (!result.count) throw new HTTPException(409, { message: "Another tester updated this case. Refresh before saving." });
    if (history) await tx.testPlanCaseResult.create({ data: { testPlanCaseId: entry.id, userId: c.get("userId"), definitionHash: entry.definitionHash, status, notes: body.notes ?? entry.notes, evidence: JSON.stringify(body.evidence ?? parseStoredJson(entry.evidence, [])), stepResults: JSON.stringify(steps), runId } });
  });
  return c.json(await getPlanDetail(workspaceId, plan.id));
});
testPlanRoutes.post("/:id/run", requireAuth, requireWorkspacePermission("runs:execute"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const plan = await requirePlan(workspaceId, c.req.param("id"));
  assertPlanEditable(plan);
  if (!plan.suiteId) throw new HTTPException(400, { message: "Choose an automation suite for this test plan first." });
  const selectedCases = await prisma.testPlanCase.findMany({ where: { testPlanId: plan.id }, select: { definitionSnapshot: true } });
  const suiteFlows = await prisma.suiteFlow.findMany({ where: { suiteId: plan.suiteId, suite: { workspaceId } }, select: { flowId: true } });
  if (!selectedCases.some((entry) => {
    const definition = readCaseDefinition(entry.definitionSnapshot);
    return suiteFlows.some((flow) => flow.flowId === (definition.linkedFlow?.id || definition.flowId));
  })) throw new HTTPException(400, { message: "Select at least one case linked to a flow in this suite before running automation." });
  const body = await readJsonWithSchema(c, z.object({ targetUrl: z.string().url().optional(), environmentId: optionalId, environment: z.string().trim().min(1).max(100).default("staging"), browser: z.enum(["chromium", "firefox", "webkit"]).default("chromium"), executionMode: z.enum(["cloud", "private"]).default("cloud"), privateLocationId: optionalId }).strict());
  if (body.targetUrl) {
    const url = new URL(body.targetUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new HTTPException(400, { message: "Use an HTTP or HTTPS target without embedded credentials." });
  }
  if (!body.targetUrl && !body.environmentId) {
    const suite = await prisma.suite.findFirst({ where: { id: plan.suiteId, workspaceId }, select: { executionConfig: true } });
    const config = parseStoredJson<Record<string, unknown>>(suite?.executionConfig || "{}", {});
    if (!(config.mobileMode === "native" && Array.isArray(config.mobileDeviceIds) && config.mobileDeviceIds.length)) throw new HTTPException(400, { message: "Choose an environment or enter a target URL." });
  }
  const executionId = randomBytes(12).toString("hex");
  try {
    const result = await launchSuiteRuns({ ...body, targetUrl: body.targetUrl || "", suiteId: plan.suiteId, testPlanId: plan.id, workspaceId, userId: c.get("userId"), triggerSource: "manual", executionConfig: { parameters: { __testPlanExecutionId: executionId } } });
    await prisma.testPlan.update({ where: { id: plan.id }, data: { executionId, status: "active" } });
    return c.json({ ...result, executionId }, 201);
  } catch (error) {
    if (error instanceof SuiteRunLaunchError) throw new HTTPException(error.status, { message: error.message });
    throw error;
  }
});

requirementRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const rows = await prisma.requirement.findMany({ where: { workspaceId, projectId: await projectFilter(c), ...(c.req.query("releaseId") ? { releaseId: c.req.query("releaseId") } : {}) }, orderBy: { key: "asc" }, take: 200 });
  return c.json(await Promise.all(rows.map((row) => getRequirementCoverage(workspaceId, row.id))));
});
requirementRoutes.post("/", requireAuth, write, async (c) => {
  const body = await readJsonWithSchema(c, requirementSchema);
  await checkedProject(c, body.projectId);
  const duplicate = await prisma.requirement.findFirst({
    where: { workspaceId: c.get("workspaceId"), key: body.key.toUpperCase() },
    select: { project: { select: { name: true } } },
  });
  if (duplicate) throw new HTTPException(409, { message: `That key already exists in ${duplicate.project?.name ?? "No project"}.` });
  await validateReferences(c.get("workspaceId"), body);
  const requirement = await prisma.requirement.create({ data: { ...body, key: body.key.toUpperCase(), workspaceId: c.get("workspaceId"), userId: c.get("userId") } }).catch(duplicateKey);
  return c.json(await getRequirementCoverage(c.get("workspaceId"), requirement.id), 201);
});
requirementRoutes.get("/:id", requireAuth, async (c) => c.json(await getRequirementCoverage(c.get("workspaceId"), c.req.param("id"))));
requirementRoutes.patch("/:id", requireAuth, write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const existing = await prisma.requirement.findFirst({ where: { id: c.req.param("id"), workspaceId }, include: { release: true } });
  if (!existing) throw new HTTPException(404, { message: "Requirement not found." });
  const body = await readJsonWithSchema(c, requirementSchema.partial());
  await checkedProject(c, body.projectId);
  const moveOnly = body.projectId !== undefined && Object.keys(body).length === 1;
  if (!moveOnly && existing.release && ["released", "archived"].includes(existing.release.status)) throw new HTTPException(409, { message: "Reopen the release before changing its requirements." });
  await validateReferences(workspaceId, body);
  await prisma.$transaction(async tx => {
    await auditProjectUpdate(tx, c, "requirement", existing, body.projectId);
    await tx.requirement.update({ where: { id: existing.id }, data: { ...body, ...(body.key ? { key: body.key.toUpperCase() } : {}) } }).catch(duplicateKey);
  });
  return c.json(await getRequirementCoverage(workspaceId, existing.id));
});
requirementRoutes.delete("/:id", requireAuth, write, async (c) => {
  const existing = await prisma.requirement.findFirst({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") }, include: { release: true } });
  if (!existing) throw new HTTPException(404, { message: "Requirement not found." });
  if (existing.release && ["released", "archived"].includes(existing.release.status)) throw new HTTPException(409, { message: "Reopen the release before changing its scope." });
  await prisma.requirement.delete({ where: { id: existing.id } });
  return c.body(null, 204);
});
requirementRoutes.post("/:id/cases", requireAuth, write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const requirement = await prisma.requirement.findFirst({ where: { id: c.req.param("id"), workspaceId }, include: { release: true } });
  if (!requirement) throw new HTTPException(404, { message: "Requirement not found." });
  if (requirement.release && ["released", "archived"].includes(requirement.release.status)) throw new HTTPException(409, { message: "Reopen the release before changing its coverage." });
  const { testCaseIds } = await readJsonWithSchema(c, z.object({ testCaseIds: caseIds }).strict());
  const existingLinks = await prisma.requirementCase.findMany({ where: { requirementId: requirement.id }, select: { testCaseId: true } });
  if (existingLinks.length + testCaseIds.filter((id) => !existingLinks.some((link) => link.testCaseId === id)).length > 500) throw new HTTPException(400, { message: "A requirement can link up to 500 test cases." });
  await prisma.$transaction(async (tx) => {
    for (const testCaseId of testCaseIds) {
      const revision = await captureTestCaseRevision(tx, workspaceId, testCaseId, c.get("userId"));
      if (!revision) throw new HTTPException(404, { message: "Test case not found in this workspace." });
      await tx.requirementCase.upsert({ where: { requirementId_testCaseId: { requirementId: requirement.id, testCaseId } }, create: { requirementId: requirement.id, testCaseId, testCaseRevisionId: revision.id, definitionSnapshot: revision.definitionSnapshot, definitionHash: revision.definitionHash }, update: {} });
    }
  });
  return c.json(await getRequirementCoverage(workspaceId, requirement.id));
});
requirementRoutes.post("/:id/cases/:linkId/refresh", requireAuth, write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const requirement = await prisma.requirement.findFirst({ where: { id: c.req.param("id"), workspaceId }, include: { release: true } });
  if (!requirement) throw new HTTPException(404, { message: "Requirement not found." });
  if (requirement.release && ["released", "archived"].includes(requirement.release.status)) throw new HTTPException(409, { message: "Reopen the release before changing its coverage." });
  const link = await prisma.requirementCase.findFirst({ where: { id: c.req.param("linkId"), requirementId: requirement.id } });
  if (!link?.testCaseId) throw new HTTPException(404, { message: "The source test case is no longer available." });
  const revision = await captureTestCaseRevision(prisma, workspaceId, link.testCaseId, c.get("userId"));
  if (!revision) throw new HTTPException(404, { message: "Test case not found." });
  await prisma.requirementCase.update({ where: { id: link.id }, data: { testCaseRevisionId: revision.id, definitionSnapshot: revision.definitionSnapshot, definitionHash: revision.definitionHash } });
  return c.json(await getRequirementCoverage(workspaceId, requirement.id));
});
requirementRoutes.delete("/:id/cases/:linkId", requireAuth, write, async (c) => {
  const requirement = await prisma.requirement.findFirst({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") }, include: { release: true } });
  if (!requirement) throw new HTTPException(404, { message: "Requirement not found." });
  if (requirement.release && ["released", "archived"].includes(requirement.release.status)) throw new HTTPException(409, { message: "Reopen the release before changing its scope." });
  const removed = await prisma.requirementCase.deleteMany({ where: { id: c.req.param("linkId"), requirementId: requirement.id } });
  if (!removed.count) throw new HTTPException(404, { message: "Coverage link not found." });
  return c.body(null, 204);
});
