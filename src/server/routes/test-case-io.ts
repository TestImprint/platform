import { checkedProject, projectFilter } from "../projects";
import { requireWorkspacePermission } from "../authorization";
import { Hono } from "hono";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import {
  exportJson,
  exportCsv,
  parseImport,
  NotImplementedSourceError,
  SUPPORTED_SOURCE_TYPES,
  type SourceType,
  type ExportInput,
} from "../test-case-io";
import { readJsonObject } from "../validation";
import { captureTestCaseRevision } from "../definitions";
import { isCaseFormat } from "../../lib/case-formats";
import { exportFramework, importFramework } from "../case-files";
import { LocalSyncError } from "../integrations/local-model";

export const testCaseIoRoutes = new Hono<AppEnv>();

type ImportedTestCase = ReturnType<typeof parseImport>[number];

async function persistImportedCases(options: {
  cases: ImportedTestCase[];
  replaceMatching: boolean;
  userId: string;
  workspaceId: string;
  projectId?: string | null;
}) {
  let moved = 0;
  let created = 0;
  let replaced = 0;
  const errors: Array<{ index: number; title: string; message: string }> = [];

  for (const [index, testCase] of options.cases.entries()) {
    try {
      const existing = options.replaceMatching
        ? await prisma.testCase.findFirst({
            where: testCase.externalId
              ? { workspaceId: options.workspaceId, externalId: testCase.externalId }
              : { workspaceId: options.workspaceId, title: testCase.title, projectId: options.projectId },
            select: { id: true, projectId: true },
          })
        : null;

      const data = {
        projectId: options.projectId,
        title: testCase.title,
        description: testCase.description,
        status: testCase.status,
        priority: testCase.priority,
        tags: JSON.stringify(testCase.tags),
        externalId: testCase.externalId ?? null,
        qaseCaseId: null,
        steps: {
          create: testCase.steps.map((step) => ({
            position: step.position,
            instruction: step.instruction,
            expectedResult: step.expectedResult,
          })),
        },
      };

      if (existing) {
        await prisma.$transaction(async (tx) => {
          await captureTestCaseRevision(tx, options.workspaceId, existing.id, options.userId);
          await tx.testCaseStep.deleteMany({ where: { testCaseId: existing.id } });
          await tx.testCase.update({ where: { id: existing.id }, data });
          if (options.projectId !== undefined && existing.projectId !== options.projectId) {
            await tx.auditEvent.create({ data: {
              workspaceId: options.workspaceId, actorId: options.userId, action: "project.move",
              targetType: "test-case", targetId: existing.id,
              metadata: JSON.stringify({ fromProjectId: existing.projectId, toProjectId: options.projectId }),
            } });
          }
          await captureTestCaseRevision(tx, options.workspaceId, existing.id, options.userId);
        });
        if (options.projectId !== undefined && existing.projectId !== options.projectId) moved += 1;
        replaced += 1;
      } else {
        const createdCase = await prisma.testCase.create({
          data: {
            ...data,
            userId: options.userId,
            workspaceId: options.workspaceId,
          },
        });
        await prisma.$transaction((tx) => captureTestCaseRevision(tx, options.workspaceId, createdCase.id, options.userId));
        created += 1;
      }
    } catch (error) {
      errors.push({
        index,
        title: testCase.title,
        message: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }

  return {
    created,
    replaced,
    moved,
    skipped: options.cases.length - created - replaced,
    total: options.cases.length,
    errors,
  };
}

/* ── GET /api/test-cases/io/sources ── advertise importable source types ── */
testCaseIoRoutes.get("/sources", requireAuth, (c) => {
  return c.json({ sources: SUPPORTED_SOURCE_TYPES });
});

/* ── GET /api/test-cases/io/export ── download test cases ── */
testCaseIoRoutes.get("/export", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const url = new URL(c.req.url);
  const format = (url.searchParams.get("format") || "json").toLowerCase();
  const idsParam = url.searchParams.get("ids");
  const suiteId = url.searchParams.get("suiteId");

  // Build the where clause:
  //  - workspace scope is the floor
  //  - explicit ids narrow the selection
  //  - suite filters include direct members and linked flows.
  const where: Record<string, unknown> = { workspaceId, projectId: await projectFilter(c) };
  if (idsParam) {
    const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) return c.json({ error: "No ids supplied" }, 400);
    where.id = { in: ids };
  }
  if (suiteId) {
    const suite = await prisma.suite.findFirst({
      where: { id: suiteId, workspaceId },
      select: { suiteFlows: { select: { flowId: true } } },
    });
    if (!suite) return c.json({ error: "Suite not found" }, 404);
    const flowIds = suite.suiteFlows.map((sf) => sf.flowId);
    where.OR = [{ suiteId }, { flowId: { in: flowIds } }];
  }

  const cases = await prisma.testCase.findMany({
    where,
    ...(isCaseFormat(format) ? { take: 1001 } : {}),
    include: {
      flow: { select: { name: true } },
      steps: { orderBy: { position: "asc" } },
    },
    orderBy: { createdAt: "asc" },
  });

  const payload: ExportInput[] = cases.map((tc) => {
    let tags: string[] = [];
    try {
      tags = JSON.parse(tc.tags);
    } catch {
      tags = [];
    }
    return {
      id: tc.id,
      externalId: tc.externalId,
      title: tc.title,
      description: tc.description,
      status: tc.status,
      priority: tc.priority,
      tags,
      flowName: tc.flow?.name ?? null,
      steps: tc.steps.map((s) => ({
        position: s.position,
        instruction: s.instruction,
        expectedResult: s.expectedResult,
      })),
    };
  });

  const stamp = new Date().toISOString().slice(0, 10);
  if (format === "csv") {
    return new Response(exportCsv(payload), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="testimprint-test-cases-${stamp}.csv"`,
      },
    });
  }
  if (format === "json") {
    return new Response(JSON.stringify(exportJson(payload), null, 2), {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="testimprint-test-cases-${stamp}.json"`,
      },
    });
  }
  if (isCaseFormat(format)) {
    try {
      const file = await exportFramework(format, workspaceId, payload.map((row, i) => ({ ...row, suiteId: cases[i].suiteId })));
      return new Response(file.content, {
        headers: {
          "Content-Type": file.filename.endsWith(".xml") ? "application/xml; charset=utf-8" : "text/plain; charset=utf-8",
          "Content-Disposition": 'attachment; filename="' + file.filename + '"',
          "Cache-Control": "no-store",
        },
      });
    } catch (error) {
      if (error instanceof LocalSyncError) return c.json({ error: error.message }, 400);
      throw error;
    }
  }
  return c.json(
    {
      error: `Export format "${format}" is coming soon. Use json or csv for now.`,
    },
    501,
  );
});

/* ── POST /api/test-cases/io/import ── ingest a file from any supported source ── */
testCaseIoRoutes.post("/import", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);

  const sourceType = (typeof body.sourceType === "string" ? body.sourceType : "") as SourceType;
  const fileContent = typeof body.fileContent === "string" ? body.fileContent : "";
  const replaceMatching = body.replaceMatching === true;
  const targetProjectId = await checkedProject(c, body.targetProjectId);
  if (!sourceType) return c.json({ error: "sourceType is required" }, 400);
  if (sourceType === "qase") return c.json({ error: "Choose cases from the connected project using /api/qase/import." }, 400);
  if (isCaseFormat(sourceType)) {
    if (targetProjectId !== undefined) return c.json({ error: "Import the suite structure first, then move its cases to a project." }, 400);
    if (body.includeSuites === true && !c.get("workspacePermissions").includes("suites:write")) {
      return c.json({ error: "Suite write permission is required to import suite structure." }, 403);
    }
    try {
      return c.json(await importFramework(sourceType, body, workspaceId, userId));
    } catch (error) {
      if (error instanceof LocalSyncError) return c.json({ error: error.message }, 400);
      throw error;
    }
  }
  if (!fileContent) return c.json({ error: "fileContent is required" }, 400);
  if (fileContent.length > 8 * 1024 * 1024) {
    return c.json({ error: "File is too large (8 MB max)" }, 413);
  }

  let parsed;
  try {
    parsed = parseImport(sourceType, fileContent);
  } catch (err) {
    if (err instanceof NotImplementedSourceError) {
      return c.json({ error: err.message }, 501);
    }
    return c.json({ error: err instanceof Error ? err.message : "Parse failed" }, 400);
  }

  const result = await persistImportedCases({
    cases: parsed,
    projectId: targetProjectId,
    replaceMatching,
    userId,
    workspaceId,
  });

  return c.json({
    sourceType,
    ...result,
  });
});

/* ── POST /api/test-cases/io/testrail/connect ── validate + list projects ── */
testCaseIoRoutes.post("/testrail/connect", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const body = await readJsonObject(c);
  const url = typeof body.url === "string" ? body.url.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (!url || !email || !apiKey) {
    return c.json({ error: "url, email, and apiKey are required" }, 400);
  }

  const { listProjects } = await import("../integrations/testrail");
  try {
    const projects = await listProjects({ url, email, apiKey });
    return c.json({
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        is_completed: !!p.is_completed,
        suite_mode: p.suite_mode,
      })),
    });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 502;
    return c.json(
      { error: err instanceof Error ? err.message : "TestRail call failed" },
      // 401/403 → 401 to the client (creds problem). Otherwise 502 (their side).
      status === 401 || status === 403 ? 401 : 502,
    );
  }
});

/* ── POST /api/test-cases/io/testrail/suites ── list suites for a project ── */
testCaseIoRoutes.post("/testrail/suites", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const body = await readJsonObject(c);
  const url = typeof body.url === "string" ? body.url.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  const projectId = Number.parseInt(String(body.projectId ?? ""), 10);
  if (!url || !email || !apiKey || !Number.isFinite(projectId)) {
    return c.json({ error: "url, email, apiKey, and projectId are required" }, 400);
  }
  const { listSuites } = await import("../integrations/testrail");
  try {
    const suites = await listSuites({ url, email, apiKey }, projectId);
    return c.json({ suites: suites.map((s) => ({ id: s.id, name: s.name })) });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "TestRail call failed" },
      502,
    );
  }
});

/* ── POST /api/test-cases/io/testrail/import ── pull + persist cases ── */
testCaseIoRoutes.post("/testrail/import", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);

  const url = typeof body.url === "string" ? body.url.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  const projectId = Number.parseInt(String(body.projectId ?? ""), 10);
  const suiteId = body.suiteId ? Number.parseInt(String(body.suiteId), 10) : undefined;
  const replaceMatching = body.replaceMatching === true;
  const targetProjectId = await checkedProject(c, body.targetProjectId);

  if (!url || !email || !apiKey || !Number.isFinite(projectId)) {
    return c.json({ error: "url, email, apiKey, and projectId are required" }, 400);
  }

  const tr = await import("../integrations/testrail");
  let parsed;
  try {
    const [sections, cases] = await Promise.all([
      tr.listSections({ url, email, apiKey }, projectId, suiteId),
      tr.listAllCases({ url, email, apiKey }, projectId, suiteId),
    ]);
    const sectionPaths = tr.buildSectionPathMap(sections);
    parsed = cases.map((tc) => tr.caseToParsed(tc, sectionPaths));
  } catch (err) {
    const status = (err as { status?: number }).status ?? 502;
    return c.json(
      { error: err instanceof Error ? err.message : "TestRail fetch failed" },
      status === 401 || status === 403 ? 401 : 502,
    );
  }

  const result = await persistImportedCases({
    cases: parsed,
    projectId: targetProjectId,
    replaceMatching,
    userId,
    workspaceId,
  });

  return c.json({
    sourceType: "testrail",
    projectId,
    suiteId,
    ...result,
  });
});
