import type { Prisma, QaseConnection } from "@prisma/client";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { captureTestCaseRevision } from "../definitions";
import { qaseClient, QaseError, type QaseCase } from "../integrations/qase";
import { requireAuth, type AppEnv } from "../middleware";
import { restoreQaseNesting } from "../qase-nesting";
import { decryptSecret, encryptSecret } from "../secret-crypto";
import { readJsonWithSchema } from "../validation";

const code = z.string().trim().regex(/^[a-zA-Z]{2,10}$/, "Enter a Qase project code with 2 to 10 letters.").toUpperCase();
const remoteId = z.number().int().positive().max(2147483647);
const localId = z.string().min(1).max(128);
const defaultLimit = 20;
const maxPageSize = 100;
const publicFields = { code: true, title: true, enabled: true, updatedAt: true } as const;
const manage = requireWorkspacePermission("integrations:manage");
const write = requireWorkspacePermission("cases:write");
const changed = "The Qase connection changed. Refresh and try again.";
const uncertain = "Delivery is unconfirmed. Check this result in Qase before taking further action.";

export const qaseRoutes = new Hono<AppEnv>();
qaseRoutes.use("*", requireAuth);
qaseRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof QaseError) return c.json({ error: error.message }, 502);
  // Provider responses, database exceptions and validation inputs can contain credentials.
  console.error("[qase] Request failed.");
  return c.json({ error: "Qase request failed. Refresh and try again." }, 500);
});

function audit(tx: Prisma.TransactionClient, workspaceId: string, actorId: string, action: string, project: string, targetId?: string) {
  return tx.auditEvent.create({ data: {
    workspaceId, actorId, action: "qase." + action, targetType: "qase", targetId: targetId ?? project,
    metadata: JSON.stringify({ project }),
  } });
}

async function connectionFor(workspaceId: string, project?: string, pin?: { workspaceId?: string; connectionUpdatedAt?: string }) {
  if (pin?.workspaceId && pin.workspaceId !== workspaceId) throw new HTTPException(409, { message: changed });
  const connection = await prisma.qaseConnection.findUnique({ where: { workspaceId } });
  if (pin?.connectionUpdatedAt && pin.connectionUpdatedAt !== connection?.updatedAt.toISOString()) {
    throw new HTTPException(409, { message: changed });
  }
  if (!connection) throw new HTTPException(404, { message: "Connect a Qase project in workspace settings first." });
  if (project && (!connection.enabled || connection.code !== project)) throw new HTTPException(409, { message: changed });
  return connection;
}

async function checkConnection(db: Pick<Prisma.TransactionClient, "qaseConnection">, saved: QaseConnection) {
  const { workspaceId, code, updatedAt } = saved;
  const active = await db.qaseConnection.count({ where: { workspaceId, code, enabled: true, updatedAt } });
  if (!active) throw new HTTPException(409, { message: changed });
}

function client(connection: QaseConnection) {
  return qaseClient(connection.code, decryptSecret(connection.encryptedToken));
}

qaseRoutes.get("/connection", async (c) => {
  const connection = await prisma.qaseConnection.findUnique({ where: { workspaceId: c.get("workspaceId") }, select: publicFields });
  return c.json({ connection });
});

qaseRoutes.post("/connection", manage, async (c) => {
  const workspaceId = c.get("workspaceId");
  const input = await readJsonWithSchema(c, z.object({
    code, token: z.string().regex(/^[!-~]{1,2048}$/, "Enter a valid Qase API token."),
  }).strict());
  const project = await qaseClient(input.code, input.token).verify();
  const data = { ...project, enabled: true, encryptedToken: encryptSecret(input.token) };
  const connection = await prisma.$transaction(async (tx) => {
    const saved = await tx.qaseConnection.upsert({
      where: { workspaceId }, create: { workspaceId, ...data }, update: data, select: publicFields,
    });
    await audit(tx, workspaceId, c.get("userId"), "connect", saved.code);
    return saved;
  });
  return c.json({ connection });
});

qaseRoutes.post("/verify", manage, async (c) => {
  const saved = await connectionFor(c.get("workspaceId"));
  const project = await client(saved).verify();
  return c.json({ connection: { ...project, updatedAt: saved.updatedAt, enabled: saved.enabled } });
});

qaseRoutes.patch("/connection", manage, async (c) => {
  const workspaceId = c.get("workspaceId");
  const { enabled } = await readJsonWithSchema(c, z.object({ enabled: z.boolean() }).strict());
  const saved = await connectionFor(workspaceId);
  const verified = enabled ? await client(saved).verify() : null;
  const connection = await prisma.$transaction(async (tx) => {
    const result = await tx.qaseConnection.updateMany({
      where: { workspaceId, updatedAt: saved.updatedAt }, data: { enabled, title: verified?.title },
    });
    if (!result.count) throw new HTTPException(409, { message: changed });
    await audit(tx, workspaceId, c.get("userId"), enabled ? "enable" : "disable", saved.code);
    return tx.qaseConnection.findUniqueOrThrow({ where: { workspaceId }, select: publicFields });
  });
  return c.json({ connection });
});

qaseRoutes.delete("/connection", manage, async (c) => {
  const workspaceId = c.get("workspaceId");
  await prisma.$transaction(async (tx) => {
    const saved = await tx.qaseConnection.findUnique({ where: { workspaceId }, select: { code: true } });
    if (!saved) return;
    await tx.qaseConnection.delete({ where: { workspaceId } });
    await audit(tx, workspaceId, c.get("userId"), "disconnect", saved.code);
  });
  return c.json({ connection: null });
});

const searchText = z.string().trim().max(200).optional();
const connectionUpdatedAt = z.string().datetime();
const query = z.object({
  code, offset: z.coerce.number().int().min(0).max(100000).default(0),
  limit: z.coerce.number().int().min(1).max(maxPageSize).default(defaultLimit), search: searchText,
  workspaceId: localId.optional(), connectionUpdatedAt: connectionUpdatedAt.optional(),
});

qaseRoutes.get("/cases", write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const parsed = query.safeParse(c.req.query());
  if (!parsed.success) throw new HTTPException(400, { message: "Invalid project, connection, search text or page range." });
  const { code, offset, limit, search } = parsed.data;
  const saved = await connectionFor(workspaceId, code, parsed.data);
  const { total, cases } = await client(saved).listCases({ offset, limit, search });
  const local = await prisma.testCase.findMany({
    where: { workspaceId, externalId: { in: cases.map(({ id }) => `qase:${code}:${id}`) } },
    select: { externalId: true },
  });
  const matches = new Set(local.map((item) => item.externalId));
  await checkConnection(prisma, saved);
  return c.json({ total, offset, limit, cases: cases.map(({ id, data }) => ({
    id, title: data.title, priority: data.priority, steps: data.steps.length, existing: matches.has(data.externalId ?? null),
  })) });
});

async function saveCase(
  saved: QaseConnection, userId: string, qaseCaseId: number, item: QaseCase, replace: boolean,
) {
  const { workspaceId, code } = saved;
  const externalId = `qase:${code}:${qaseCaseId}`;
  return prisma.$transaction(async (tx) => {
    await checkConnection(tx, saved);
    const existing = await tx.testCase.findUnique({ where: { workspaceId_externalId: { workspaceId, externalId } }, select: { id: true } });
    if (existing && !replace) return "skipped";
    const data = {
      title: item.title, description: item.description, priority: item.priority, status: item.status,
      tags: JSON.stringify(item.tags), externalId, qaseCaseId, steps: { create: item.steps },
    };
    if (existing) {
      await captureTestCaseRevision(tx, workspaceId, existing.id, userId);
      await tx.testCaseStep.deleteMany({ where: { testCaseId: existing.id } });
      await tx.testCase.update({ where: { id: existing.id }, data });
    }
    const row = existing ?? await tx.testCase.create({ data: { ...data, workspaceId, userId } });
    await captureTestCaseRevision(tx, workspaceId, row.id, userId);
    await audit(tx, workspaceId, userId, existing ? "replace" : "import", code, row.id);
    return existing ? "replaced" : "created";
  });
}

const caseIds = (max: number) => z.array(remoteId).min(1).max(max)
  .refine((ids) => new Set(ids).size === ids.length, "Select distinct cases.");
const importCases = z.object({ code, caseIds: caseIds(defaultLimit), replaceMatching: z.boolean().default(false) }).strict();
const importPage = importCases.extend({
  workspaceId: localId, connectionUpdatedAt, caseIds: caseIds(maxPageSize),
  page: z.object({
    offset: z.number().int().min(0).max(100000), limit: z.number().int().min(1).max(maxPageSize), search: searchText,
  }).strict(),
}).refine(({ caseIds, page }) => caseIds.length <= page.limit, "Too many cases for this page.");

qaseRoutes.post("/import", write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const input = await readJsonWithSchema(c, z.union([importCases, importPage]));
  const saved = await connectionFor(workspaceId, input.code, "page" in input ? input : undefined);
  const provider = client(saved);
  const definitions = new Map<number, QaseCase>();
  if ("page" in input) {
    // Only trust provider data. Verify the whole selection before the first
    // write in case a search changed or cases shifted between pages.
    const { cases } = await provider.listImportCases(input.page);
    const present = new Set(cases.map(({ id }) => id));
    if (present.size !== cases.length || input.caseIds.some((id) => !present.has(id))) {
      throw new HTTPException(409, { message: "Qase results changed. Refresh and review your selection." });
    }
    await checkConnection(prisma, saved);
    for (const item of cases) if (item.complete) definitions.set(item.id, item.data);
  }
  const existing = input.replaceMatching ? [] : await prisma.testCase.findMany({
    where: { workspaceId, externalId: { in: input.caseIds.map((id) => `qase:${input.code}:${id}`) } },
    select: { externalId: true },
  });
  const skip = new Set(existing.map((item) => item.externalId));
  const counts = { created: 0, replaced: 0, skipped: 0 };
  const errors: Array<{ index: number; title: string; message: string }> = [];
  let stopped = false;
  for (const [index, id] of input.caseIds.entries()) {
    if (skip.has(`qase:${input.code}:${id}`)) {
      counts.skipped++;
      continue;
    }
    if (stopped) {
      counts.skipped++;
      errors.push({ index, title: `${input.code}-${id}`, message: "Not attempted because the import stopped." });
      continue;
    }
    try {
      const item = definitions.get(id) ?? await provider.getCase(id);
      const outcome = await saveCase(saved, c.get("userId"), id, item, input.replaceMatching);
      counts[outcome]++;
    } catch (error) {
      counts.skipped++;
      const message = error instanceof QaseError || error instanceof HTTPException ? error.message : "Could not save this case.";
      errors.push({ index, title: `${input.code}-${id}`, message });
      if (error instanceof HTTPException || (error instanceof QaseError && (!error.definite || error.stopBatch))) {
        stopped = true;
      }
    }
  }
  return c.json({ sourceType: "qase", total: input.caseIds.length, ...counts, errors, ...(stopped && { stopped }) });
});

qaseRoutes.post("/cases/:testCaseId/restore-nesting", write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("testCaseId");
  const item = await prisma.testCase.findFirst({
    where: { id, workspaceId }, select: { qaseCaseId: true, externalId: true },
  });
  if (!item) throw new HTTPException(404, { message: "Case not found." });
  const { qaseCaseId, externalId } = item;
  const project = externalId?.split(":")[1];
  if (!qaseCaseId || !project || externalId !== `qase:${project}:${qaseCaseId}`) {
    throw new HTTPException(409, { message: "This case has no verified Qase link." });
  }
  const saved = await connectionFor(workspaceId, project);
  const source = await client(saved).getCase(qaseCaseId);
  const steps = await prisma.$transaction(async (tx) => {
    await checkConnection(tx, saved);
    const linked = await tx.testCase.count({ where: { id, workspaceId, qaseCaseId, externalId } });
    if (!linked) throw new HTTPException(409, { message: "The Qase case link changed. Refresh and try again." });
    const updated = await restoreQaseNesting(tx, id, source.steps);
    await audit(tx, workspaceId, c.get("userId"), "restore-nesting", project, id);
    return updated;
  });
  return c.json({ steps });
});

qaseRoutes.get("/cases/:testCaseId/publications", async (c) => {
  const workspaceId = c.get("workspaceId");
  const testCaseId = c.req.param("testCaseId");
  const item = await prisma.testCase.findFirst({
    where: { workspaceId, id: testCaseId }, select: { externalId: true, qaseCaseId: true },
  });
  if (!item) throw new HTTPException(404, { message: "Case not found." });
  const code = item.externalId?.split(":")[1];
  const caseId = item.qaseCaseId;
  if (!caseId || !code || item.externalId !== `qase:${code}:${caseId}`) return c.json({ connected: false, publications: [] });
  const [connection, publications] = await Promise.all([
    prisma.qaseConnection.findFirst({ where: { workspaceId, code, enabled: true }, select: { code: true } }),
    prisma.qasePublication.findMany({
      where: { workspaceId, code, caseId, result: { testCaseId } },
      select: { resultId: true, runId: true, status: true }, orderBy: { createdAt: "desc" },
    }),
  ]);
  return c.json({ connected: !!connection, publications });
});

qaseRoutes.post("/publish", requireWorkspacePermission("runs:review"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const { testCaseId, resultId, runId, code: project } = await readJsonWithSchema(c, z.object({
    code, testCaseId: localId, resultId: localId, runId: remoteId,
  }).strict());
  const saved = await connectionFor(workspaceId, project);
  const provider = client(saved);
  const key = { workspaceId, resultId, code: project, runId };
  // Reserve first. Concurrent clicks, timeouts and a process exit during a POST
  // must never trigger another result submission for this run.
  const reservation = await prisma.$transaction(async (tx) => {
    const result = await tx.testCaseResult.findFirst({
      where: { workspaceId, testCaseId, id: resultId, testCase: { workspaceId } },
      select: { status: true, testCase: { select: { qaseCaseId: true, externalId: true } } },
    });
    if (!result) throw new HTTPException(404, { message: "Test result not found." });
    const caseId = result.testCase.qaseCaseId;
    if (!caseId || result.testCase.externalId !== `qase:${project}:${caseId}`) {
      throw new HTTPException(409, { message: "Import this case from the connected Qase project first." });
    }
    if (result.status !== "passed" && result.status !== "failed") {
      throw new HTTPException(400, { message: "Only passed and failed results can be published." });
    }
    const current = await tx.qaseConnection.count({ where: { workspaceId, updatedAt: saved.updatedAt, enabled: true } });
    if (!current) throw new HTTPException(409, { message: changed });
    const prior = await tx.qasePublication.findUnique({ where: { workspaceId_resultId_code_runId: key } });
    if (prior?.status === "sent") return null;
    if (prior) throw new HTTPException(409, { message: prior.status === "pending"
      ? "This publication is pending. Refresh to check its status." : uncertain });
    const { id } = await tx.qasePublication.create({ data: { ...key, caseId } });
    await audit(tx, workspaceId, c.get("userId"), "publish", project, id);
    return { id, caseId, status: result.status as "passed" | "failed" };
  });
  if (!reservation) return c.json({ status: "sent", duplicate: true });
  const where = { id: reservation.id };
  try {
    const { hash } = await provider.publishResult(runId, reservation.caseId, reservation.status);
    await prisma.qasePublication.update({ where, data: { status: "sent", hash } });
  } catch (error) {
    if (error instanceof QaseError && error.definite) {
      await prisma.qasePublication.delete({ where });
      throw error;
    }
    await prisma.qasePublication.update({ where, data: { status: "unknown" } });
    throw new HTTPException(502, { message: uncertain });
  }
  return c.json({ status: "sent", duplicate: false });
});
