import { projectFilter, checkedProject, auditProjectUpdate } from "../projects";
import { requireWorkspacePermission } from "../authorization";
import { Hono } from "hono";
import { z } from "zod";
import { aiProviderIds } from "../../lib/ai-settings";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { readJsonObject, readJsonWithSchema } from "../validation";
import { testCaseIoRoutes } from "./test-case-io";
import { captureTestCaseRevision, changeDefinition } from "../definitions";
import { AIRequestTimeoutError, AIResponseError } from "../ai/provider";

export const testCaseRoutes = new Hono<AppEnv>();

const VALID_STATUSES = ["draft", "active", "archived"];
const VALID_PRIORITIES = ["critical", "high", "medium", "low"];

function validStatus(value: unknown): value is string {
  return typeof value === "string" && VALID_STATUSES.includes(value);
}

function validPriority(value: unknown): value is string {
  return typeof value === "string" && VALID_PRIORITIES.includes(value);
}

/* ── GET /api/test-cases - list with filtering ── */
testCaseRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const url = new URL(c.req.url);
  const status = url.searchParams.get("status");
  const priority = url.searchParams.get("priority");
  const tag = url.searchParams.get("tag");
  const search = url.searchParams.get("search");
  const limit = Math.max(1, Math.min(parseInt(url.searchParams.get("limit") || "50") || 50, 100));
  const offset = Math.max(0, parseInt(url.searchParams.get("offset") || "0") || 0);

  const where: Record<string, unknown> = { workspaceId, projectId: await projectFilter(c) };
  if (status && VALID_STATUSES.includes(status)) where.status = status;
  if (priority && VALID_PRIORITIES.includes(priority)) where.priority = priority;
  if (tag) where.tags = { contains: JSON.stringify(tag) };
  if (search) where.title = { contains: search };

  const testCases = await prisma.testCase.findMany({
    where,
    include: {
      flow: { select: { name: true } },
      _count: { select: { steps: true } },
      results: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true, createdAt: true } },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    skip: offset, take: limit,
  });

  const mapped = testCases.map((tc) => {
    const { results, ...rest } = tc;
    return { ...rest, latestResult: results[0] ?? null };
  });

  return c.json(mapped);
});

/* ── POST /api/test-cases - create ── */
testCaseRoutes.post("/", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);
  if (body.workspaceId !== undefined && body.workspaceId !== workspaceId) {
    return c.json({ error: "The active workspace changed. Reopen the case before saving." }, 409);
  }

  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title || title.length > 200) {
    return c.json({ error: "Title is required (max 200 characters)" }, 400);
  }

  const status = validStatus(body.status) ? body.status : "draft";
  const priority = validPriority(body.priority) ? body.priority : "medium";
  const tags = Array.isArray(body.tags) ? JSON.stringify(body.tags) : "[]";
  const description = typeof body.description === "string" ? body.description.trim() || null : null;

  const severity = typeof body.severity === "string" ? body.severity : "Normal";
  const type = typeof body.type === "string" ? body.type : "Other";
  const layer = typeof body.layer === "string" ? body.layer : "Not set";
  const isFlaky = Boolean(body.isFlaky);
  const behavior = typeof body.behavior === "string" ? body.behavior : "Not set";
  const automationStatus = typeof body.automationStatus === "string" ? body.automationStatus : "Not automated";
  const muted = Boolean(body.muted);
  const preConditions = typeof body.preConditions === "string" ? body.preConditions.trim() || null : null;
  const postConditions = typeof body.postConditions === "string" ? body.postConditions.trim() || null : null;

  let projectId = await checkedProject(c, body.projectId);
  let flowId: string | null = null;
  if (typeof body.flowId === "string" && body.flowId) {
    const flow = await prisma.flow.findFirst({ where: { id: body.flowId, workspaceId } });
    if (!flow) return c.json({ error: "Flow not found" }, 404);
    flowId = flow.id;
    if (projectId === undefined) projectId = flow.projectId;
  }

  // Optional inline steps so the AI generator can save a complete test
  // case in one request. Each step is `{instruction, expectedResult?}`;
  // position is assigned by array order. Empty/invalid entries skip.
  const inlineSteps = Array.isArray(body.steps)
    ? body.steps
        .map((s: unknown) => {
          if (!s || typeof s !== "object") return null;
          const obj = s as Record<string, unknown>;
          const instruction = typeof obj.instruction === "string" ? obj.instruction.trim() : "";
          if (!instruction) return null;
          const expectedResult =
            typeof obj.expectedResult === "string" && obj.expectedResult.trim()
              ? obj.expectedResult.trim()
              : null;
          return { instruction, expectedResult };
        })
        .filter((s: unknown): s is { instruction: string; expectedResult: string | null } => !!s)
    : [];

  const testCase = await prisma.testCase.create({
    data: {
      title,
      description,
      status,
      priority,
      tags,
      severity,
      type,
      layer,
      isFlaky,
      behavior,
      automationStatus,
      muted,
      preConditions,
      postConditions,
      flowId,
      userId,
      workspaceId,
      projectId,
      ...(inlineSteps.length > 0
        ? {
            steps: {
              create: inlineSteps.map((s: { instruction: string; expectedResult: string | null }, i: number) => ({
                position: i,
                instruction: s.instruction,
                expectedResult: s.expectedResult,
              })),
            },
          }
        : {}),
    },
  });
  await prisma.$transaction((tx) => captureTestCaseRevision(tx, workspaceId, testCase.id, userId));

  return c.json({ id: testCase.id, title: testCase.title, stepCount: inlineSteps.length }, 201);
});

/* ── POST /api/test-cases/from-flow/:flowId - auto-generate from flow ── */
testCaseRoutes.post("/from-flow/:flowId", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const flowId = c.req.param("flowId");
  const body = c.req.raw.body ? await readJsonObject(c) : {};

  const flow = await prisma.flow.findFirst({ where: { id: flowId, workspaceId } });
  if (!flow) return c.json({ error: "Flow not found" }, 404);

  const testCase = await prisma.testCase.create({
    data: {
      title: flow.name,
      projectId: body.projectId === undefined ? flow.projectId : await checkedProject(c, body.projectId),
      status: "active",
      priority: "medium",
      tags: "[]",
      flowId: flow.id,
      userId,
      workspaceId,
    },
  });
  await prisma.$transaction((tx) => captureTestCaseRevision(tx, workspaceId, testCase.id, userId));

  return c.json({ id: testCase.id, title: testCase.title }, 201);
});

/* ── POST /api/test-cases/generate ── AI-author test cases grounded in workspace data ── */
testCaseRoutes.post("/generate", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);
  const mode = body.mode === "from-prompt" ? "from-prompt" : "from-flow";

  const { generateTestCases } = await import("../ai/test-case-generator");
  const { loadFlowContextById, loadCandidateFlows } = await import(
    "../ai/test-case-context"
  );

  try {
    if (mode === "from-flow") {
      const flowId = typeof body.flowId === "string" ? body.flowId.trim() : "";
      if (!flowId) return c.json({ error: "flowId is required" }, 400);
      const flow = await loadFlowContextById(flowId, workspaceId);
      if (!flow) return c.json({ error: "Flow not found" }, 404);
      const result = await generateTestCases({ mode: "from-flow", flow }, workspaceId, c.req.raw.signal);
      return c.json(result);
    }

    // from-prompt
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) return c.json({ error: "prompt is required" }, 400);
    if (prompt.length > 1000) {
      return c.json({ error: "prompt is too long (1000 char max)" }, 400);
    }
    const candidateFlows = await loadCandidateFlows(prompt, workspaceId);
    const result = await generateTestCases({
      mode: "from-prompt",
      prompt,
      candidateFlows,
    }, workspaceId, c.req.raw.signal);
    // Surface which flows we considered so the UI can show a "grounded
    // in N flows" badge — purely informational.
    return c.json({ ...result, candidateFlowCount: candidateFlows.length });
  } catch (err) {
    if (c.req.raw.signal.aborted) return new Response(null, { status: 499 });
    if (err instanceof AIRequestTimeoutError) return c.json({ error: err.message }, 504);
    if (err instanceof AIResponseError) return c.json({ error: err.message }, 502);
    console.error("[test-cases.generate] failed:", err);
    return c.json(
      { error: err instanceof Error ? err.message : "Generation failed" },
      500,
    );
  }
});

/* ── POST /api/test-cases/generate/refine ── nudge a single generated case ── */
testCaseRoutes.post("/generate/refine", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);

  // Validate the three required pieces: the existing case, the nudge,
  // and the original grounding context (so the model can still cite
  // real flow data while refining).
  const currentCandidate = body.current;
  const nudge = typeof body.nudge === "string" ? body.nudge.trim() : "";
  const context =
    body.context && typeof body.context === "object"
      ? (body.context as Record<string, unknown>)
      : {};
  const contextMode = context.mode === "from-prompt" ? "from-prompt" : "from-flow";

  if (!nudge) return c.json({ error: "nudge is required" }, 400);
  if (nudge.length > 500) {
    return c.json({ error: "nudge is too long (500 char max)" }, 400);
  }

  const { GeneratedTestCaseSchema, refineTestCase } = await import("../ai/test-case-generator");
  const parsedCurrent = GeneratedTestCaseSchema.safeParse(currentCandidate);
  if (!parsedCurrent.success) {
    return c.json({ error: "current is required and must be a valid generated test case" }, 400);
  }
  const current = parsedCurrent.data;
  const { loadFlowContextById, loadCandidateFlows } = await import(
    "../ai/test-case-context"
  );

  try {
    // Re-resolve the grounding context server-side rather than trusting
    // the client to ship it back. Workspace-scoped, so a refine can't
    // accidentally leak data from a flow the user shouldn't see.
    let grounding;
    if (contextMode === "from-flow") {
      const flowId = typeof context.flowId === "string" ? context.flowId.trim() : "";
      if (!flowId) return c.json({ error: "context.flowId is required for from-flow refines" }, 400);
      const flow = await loadFlowContextById(flowId, workspaceId);
      if (!flow) return c.json({ error: "Flow not found" }, 404);
      grounding = { mode: "from-flow" as const, flow };
    } else {
      const prompt =
        typeof context.prompt === "string" ? context.prompt.trim() : "";
      if (!prompt) return c.json({ error: "context.prompt is required for from-prompt refines" }, 400);
      const candidateFlows = await loadCandidateFlows(prompt, workspaceId);
      grounding = { mode: "from-prompt" as const, prompt, candidateFlows };
    }

    const refined = await refineTestCase({ current, nudge, context: grounding }, workspaceId, c.req.raw.signal);
    return c.json({ testCase: refined });
  } catch (err) {
    if (c.req.raw.signal.aborted) return new Response(null, { status: 499 });
    if (err instanceof AIRequestTimeoutError) return c.json({ error: err.message }, 504);
    if (err instanceof AIResponseError) return c.json({ error: err.message }, 502);
    console.error("[test-cases.refine] failed:", err);
    return c.json(
      { error: err instanceof Error ? err.message : "Refine failed" },
      500,
    );
  }
});

/* ── POST /api/test-cases/dedup/scan ── AI-cluster duplicate test cases ── */
testCaseRoutes.post("/dedup/scan", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);
  const suiteId = typeof body.suiteId === "string" ? body.suiteId.trim() : "";
  const includeArchived = body.includeArchived === true;

  // Build the where clause. By default we only scan active+draft cases —
  // archived ones are presumed-dead-on-purpose and clustering them would
  // generate noise. Suite filter narrows large workspaces.
  const where: Record<string, unknown> = { workspaceId };
  if (!includeArchived) where.status = { in: ["active", "draft"] };
  if (suiteId) {
    const suite = await prisma.suite.findFirst({
      where: { id: suiteId, workspaceId },
      select: { suiteFlows: { select: { flowId: true } } },
    });
    if (!suite) return c.json({ error: "Suite not found" }, 404);
    const flowIds = suite.suiteFlows.map((sf) => sf.flowId);
    where.flowId = { in: flowIds };
  }

  const cases = await prisma.testCase.findMany({
    where,
    include: { steps: { orderBy: { position: "asc" }, take: 3 } },
    orderBy: { updatedAt: "desc" },
    take: 200, // Cap to keep the prompt manageable. UI surfaces this.
  });

  if (cases.length < 2) {
    return c.json({
      clusters: [],
      notes: "Fewer than 2 test cases — nothing to compare.",
      scanned: cases.length,
    });
  }

  const inputs = cases.map((tc) => {
    let tags: string[] = [];
    try {
      tags = JSON.parse(tc.tags);
    } catch {
      /* ignore malformed tags */
    }
    return {
      id: tc.id,
      title: tc.title,
      description: tc.description,
      priority: tc.priority,
      tags,
      stepsPreview: tc.steps.map((s) => s.instruction).join(" → "),
    };
  });

  const { findDuplicateClusters } = await import("../ai/test-case-dedup");
  try {
    const result = await findDuplicateClusters(inputs, workspaceId);

    // Server-side sanitization: drop any cluster the model returned with
    // ids that don't actually exist in the input set, or with the
    // canonical id missing from the member list. Cheap defense against
    // model hallucination — schema validation alone can't catch these.
    const idSet = new Set(inputs.map((i) => i.id));
    const safeClusters = result.clusters.filter((cluster) => {
      const ids = cluster.memberIds.filter((id) => idSet.has(id));
      const dedupedIds = [...new Set(ids)];
      if (dedupedIds.length < 2) return false;
      if (!dedupedIds.includes(cluster.suggestedCanonicalId)) return false;
      cluster.memberIds = dedupedIds;
      return true;
    });

    return c.json({
      clusters: safeClusters,
      notes: result.notes,
      scanned: cases.length,
    });
  } catch (err) {
    console.error("[test-cases.dedup.scan] failed:", err);
    return c.json(
      { error: err instanceof Error ? err.message : "Scan failed" },
      500,
    );
  }
});

/* ── POST /api/test-cases/dedup/merge ── delete non-canonical members ── */
testCaseRoutes.post("/dedup/merge", requireAuth, requireWorkspacePermission("cases:write", "cases:delete"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);

  const canonicalId = typeof body.canonicalId === "string" ? body.canonicalId : "";
  const memberIds = Array.isArray(body.memberIds)
    ? body.memberIds.filter((id: unknown): id is string => typeof id === "string")
    : [];
  if (!canonicalId) return c.json({ error: "canonicalId is required" }, 400);
  if (memberIds.length < 2) {
    return c.json({ error: "memberIds must include at least 2 ids" }, 400);
  }
  if (!memberIds.includes(canonicalId)) {
    return c.json({ error: "canonicalId must be one of memberIds" }, 400);
  }

  // Workspace-scope check on every id to prevent a cross-workspace merge
  // attack. Skip a partial merge entirely if any id is foreign.
  const owned = await prisma.testCase.findMany({
    where: { id: { in: memberIds }, workspaceId },
    select: { id: true, tags: true },
  });
  const ownedSet = new Map(owned.map((tc) => [tc.id, tc]));
  for (const id of memberIds) {
    if (!ownedSet.has(id)) {
      return c.json({ error: `Test case ${id} not in this workspace.` }, 400);
    }
  }

  const losersIds = memberIds.filter((id: string) => id !== canonicalId);

  // Optional: union the tags from the losers into the canonical so a
  // case that was tagged "smoke" on one duplicate doesn't lose that
  // when merged into a peer that wasn't. Steps are NOT merged — the
  // canonical's steps are presumed authoritative; otherwise we'd
  // duplicate steps from near-identical sources.
  const canonical = ownedSet.get(canonicalId)!;
  let canonicalTags: string[] = [];
  try {
    canonicalTags = JSON.parse(canonical.tags);
  } catch {
    /* fallback to empty */
  }
  const tagUnion = new Set(canonicalTags);
  for (const id of losersIds) {
    const loser = ownedSet.get(id);
    if (!loser) continue;
    try {
      const loserTags = JSON.parse(loser.tags) as string[];
      for (const t of loserTags) tagUnion.add(t);
    } catch {
      /* ignore */
    }
  }

  await changeDefinition(workspaceId, "test-case", canonicalId, c.get("userId"), async (tx) => {
    for (const id of losersIds) await captureTestCaseRevision(tx, workspaceId, id, c.get("userId"));
    await tx.testCase.update({ where: { id: canonicalId }, data: { tags: JSON.stringify([...tagUnion]) } });
    await tx.testCase.deleteMany({ where: { id: { in: losersIds }, workspaceId } });
  });

  return c.json({
    canonicalId,
    deletedCount: losersIds.length,
    mergedTags: [...tagUnion],
  });
});

/* ── GET /api/test-cases/coverage - coverage summary ── */
testCaseRoutes.get("/coverage", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");

  const testCases = await prisma.testCase.findMany({
    where: { workspaceId, projectId: await projectFilter(c), status: "active" },
    include: {
      results: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true } },
    },
  });

  let passing = 0;
  let failing = 0;
  let untested = 0;

  for (const tc of testCases) {
    if (tc.results.length === 0) untested++;
    else if (tc.results[0].status === "passed") passing++;
    else failing++;
  }

  return c.json({ total: testCases.length, passing, failing, untested });
});

/* ── GET /api/test-cases/:id - detail ── */
testCaseRoutes.get("/:id", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const testCase = await prisma.testCase.findFirst({
    where: { id, workspaceId },
    include: {
      flow: { select: { name: true, source: true, stepCount: true } },
      steps: { orderBy: { position: "asc" } },
      _count: { select: { steps: true } },
      results: {
        orderBy: { createdAt: "desc" },
        take: 10,
        include: { run: { select: { id: true, status: true, targetUrl: true } } },
      },
    },
  });

  if (!testCase) return c.json({ error: "Not found" }, 404);

  return c.json(testCase);
});

const previewRequest = z.strictObject({
  workspaceId: z.string().min(1).max(128),
  provider: z.enum(aiProviderIds).optional(),
});

// Only accept identifiers. Always read the authoritative steps from this workspace.
testCaseRoutes.post("/:id/manual-preview", requireAuth, requireWorkspacePermission("cases:write"), async c => {
  c.header("Cache-Control", "no-store");
  const workspaceId = c.get("workspaceId");
  const input = await readJsonWithSchema(c, previewRequest);
  if (workspaceId !== input.workspaceId) {
    return c.json({ error: "The active workspace changed. Reopen the case before continuing." }, 409);
  }
  const item = await prisma.testCase.findFirst({
    where: { id: c.req.param("id"), workspaceId },
    select: {
      title: true, externalId: true, qaseCaseId: true,
      steps: {
        select: { instruction: true, expectedResult: true },
        orderBy: [{ position: "asc" }, { id: "asc" }], take: 1001,
      },
    },
  });
  if (!item) return c.json({ error: "Test case not found." }, 404);
  const code = item.externalId?.split(":")[1] ?? "";
  if (!item.qaseCaseId || item.qaseCaseId < 1 || !/^[A-Z]{2,10}$/.test(code) ||
    item.externalId !== `qase:${code}:${item.qaseCaseId}`) {
    return c.json({ error: "Choose a test case imported from Qase." }, 409);
  }
  const { manualPreview, PreviewError } = await import("../ai/step-preview");
  const { AIUnavailable } = await import("../ai/config");
  try {
    return c.json(await manualPreview(workspaceId, item, input.provider));
  } catch (error) {
    if (error instanceof AIUnavailable) return c.json({ error: error.message }, 503);
    if (error instanceof PreviewError) return c.json({ error: error.message }, error.status);
    return c.json({ error: "AI could not prepare a valid preview. Check the selected model and try again." }, 502);
  }
});

/* ── PATCH /api/test-cases/:id - partial update ── */
testCaseRoutes.patch("/:id", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const body = await readJsonObject(c);

  const existing = await prisma.testCase.findFirst({ where: { id, workspaceId } });
  if (!existing) return c.json({ error: "Not found" }, 404);

  const data: Record<string, unknown> = {};

  if (body.title !== undefined) {
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || title.length > 200) {
      return c.json({ error: "Title must be between 1 and 200 characters" }, 400);
    }
    data.title = title;
  }

  if (body.description !== undefined) {
    data.description = typeof body.description === "string" ? body.description.trim() || null : null;
  }

  if (body.status !== undefined) {
    if (!validStatus(body.status)) {
      return c.json({ error: "Status must be draft, active, or archived" }, 400);
    }
    data.status = body.status;
  }

  if (body.priority !== undefined) {
    if (!validPriority(body.priority)) {
      return c.json({ error: "Priority must be critical, high, medium, or low" }, 400);
    }
    data.priority = body.priority;
  }

  if (body.tags !== undefined) {
    data.tags = Array.isArray(body.tags) ? JSON.stringify(body.tags) : "[]";
  }

  if (body.severity !== undefined) data.severity = body.severity;
  if (body.type !== undefined) data.type = body.type;
  if (body.layer !== undefined) data.layer = body.layer;
  if (body.isFlaky !== undefined) data.isFlaky = Boolean(body.isFlaky);
  if (body.behavior !== undefined) data.behavior = body.behavior;
  if (body.automationStatus !== undefined) data.automationStatus = body.automationStatus;
  if (body.muted !== undefined) data.muted = Boolean(body.muted);
  
  if (body.preConditions !== undefined) {
    data.preConditions = typeof body.preConditions === "string" ? body.preConditions.trim() || null : null;
  }
  if (body.postConditions !== undefined) {
    data.postConditions = typeof body.postConditions === "string" ? body.postConditions.trim() || null : null;
  }

  if (body.flowId !== undefined) {
    if (body.flowId === null) {
      data.flowId = null;
    } else {
      const flow = await prisma.flow.findFirst({ where: { id: body.flowId, workspaceId } });
      if (!flow) return c.json({ error: "Flow not found" }, 404);
      data.flowId = flow.id;
    }
  }

  if (Object.keys(data).length === 0 && body.projectId === undefined) {
    return c.json({ error: "No updatable fields provided" }, 400);
  }

  const projectId = await checkedProject(c, body.projectId);
  const write = async (tx: import("@prisma/client").Prisma.TransactionClient) => {
    const updated = await tx.testCase.update({ where: { id, workspaceId }, data: { ...data, projectId } });
    await auditProjectUpdate(tx, c, "test-case", existing, projectId);
    return updated;
  };
  const updated = Object.keys(data).length
    ? await changeDefinition(workspaceId, "test-case", id, c.get("userId"), write)
    : await prisma.$transaction(write);
  return c.json({ id: updated.id, projectId: updated.projectId, title: updated.title });
});

/* ── DELETE /api/test-cases/:id ── */
testCaseRoutes.delete("/:id", requireAuth, requireWorkspacePermission("cases:write", "cases:delete"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const existing = await prisma.testCase.findFirst({ where: { id, workspaceId } });
  if (!existing) return c.json({ error: "Not found" }, 404);

  await prisma.testCase.delete({ where: { id } });
  return c.body(null, 204);
});

/* ── POST /api/test-cases/:id/results - record manual result ── */
testCaseRoutes.post("/:id/results", requireAuth, requireWorkspacePermission("runs:review"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const testCaseId = c.req.param("id");

  const testCase = await prisma.testCase.findFirst({ where: { id: testCaseId, workspaceId } });
  if (!testCase) return c.json({ error: "Test case not found" }, 404);

  const body = await readJsonObject(c);
  const status = body.status;
  if (status !== "passed" && status !== "failed") {
    return c.json({ error: "Status must be passed or failed" }, 400);
  }

  const notes = typeof body.notes === "string" ? body.notes.trim().slice(0, 500) || null : null;

  const result = await prisma.$transaction(async (tx) => {
    const revision = await captureTestCaseRevision(tx, workspaceId, testCaseId, userId);
    return tx.testCaseResult.create({ data: { testCaseId, status, notes, userId, workspaceId, definitionRevisionId: revision.id, definitionSnapshot: revision.definitionSnapshot } });
  });

  return c.json(result, 201);
});

/* ── POST /api/test-cases/:id/steps - add manual step ── */
testCaseRoutes.post("/:id/steps", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const testCaseId = c.req.param("id");

  const testCase = await prisma.testCase.findFirst({ where: { id: testCaseId, workspaceId } });
  if (!testCase) return c.json({ error: "Test case not found" }, 404);

  const body = await readJsonObject(c);
  const instruction = typeof body.instruction === "string" ? body.instruction.trim() : "";
  if (!instruction) return c.json({ error: "Instruction is required" }, 400);

  const expectedResult = typeof body.expectedResult === "string" ? body.expectedResult.trim() || null : null;

  const maxPos = await prisma.testCaseStep.aggregate({
    where: { testCaseId },
    _max: { position: true },
  });
  const position = (maxPos._max.position ?? -1) + 1;

  const step = await changeDefinition(workspaceId, "test-case", testCaseId, c.get("userId"), (tx) => tx.testCaseStep.create({
    data: { testCaseId, position, instruction, expectedResult },
  }));

  return c.json(step, 201);
});

/* ── PATCH /api/test-cases/:id/steps/:stepId - update step ── */
testCaseRoutes.patch("/:id/steps/:stepId", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const testCaseId = c.req.param("id");
  const stepId = c.req.param("stepId");

  const testCase = await prisma.testCase.findFirst({ where: { id: testCaseId, workspaceId } });
  if (!testCase) return c.json({ error: "Test case not found" }, 404);

  const body = await readJsonObject(c);
  const data: Record<string, unknown> = {};

  if (body.instruction !== undefined) {
    const instruction = typeof body.instruction === "string" ? body.instruction.trim() : "";
    if (!instruction) return c.json({ error: "Instruction cannot be empty" }, 400);
    data.instruction = instruction;
  }

  if (body.expectedResult !== undefined) {
    data.expectedResult = typeof body.expectedResult === "string" ? body.expectedResult.trim() || null : null;
  }

  if (Object.keys(data).length === 0) {
    return c.json({ error: "No updatable fields provided" }, 400);
  }

  const updated = await changeDefinition(workspaceId, "test-case", testCaseId, c.get("userId"), (tx) => tx.testCaseStep
    .update({ where: { id: stepId, testCaseId }, data }))
    .catch(() => null);

  if (!updated) return c.json({ error: "Step not found" }, 404);

  return c.json(updated);
});

/* ── DELETE /api/test-cases/:id/steps/:stepId - delete step ── */
testCaseRoutes.delete("/:id/steps/:stepId", requireAuth, requireWorkspacePermission("cases:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const testCaseId = c.req.param("id");
  const stepId = c.req.param("stepId");

  const testCase = await prisma.testCase.findFirst({ where: { id: testCaseId, workspaceId } });
  if (!testCase) return c.json({ error: "Test case not found" }, 404);

  const deleted = await changeDefinition(workspaceId, "test-case", testCaseId, c.get("userId"), async (tx) => {
    const removed = await tx.testCaseStep.delete({ where: { id: stepId, testCaseId } });
    if (removed.qaseDepth === null) return removed;
    // Promote only this parent's subtree. Otherwise its children would
    // appear to belong to the preceding sibling after removal.
    const following = await tx.testCaseStep.findMany({
      where: { testCaseId, OR: [{ position: { gt: removed.position } }, { position: removed.position, id: { gt: stepId } }] },
      select: { id: true, qaseDepth: true }, orderBy: [{ position: "asc" }, { id: "asc" }],
    });
    const descendants: string[] = [];
    for (const step of following) {
      if (step.qaseDepth === null || step.qaseDepth <= removed.qaseDepth) break;
      descendants.push(step.id);
    }
    if (descendants.length) await tx.testCaseStep.updateMany({
      where: { testCaseId, id: { in: descendants } }, data: { qaseDepth: { decrement: 1 } },
    });
    return removed;
  }).catch(() => null);

  if (!deleted) return c.json({ error: "Step not found" }, 404);

  return c.body(null, 204);
});

testCaseRoutes.route("/io", testCaseIoRoutes);
