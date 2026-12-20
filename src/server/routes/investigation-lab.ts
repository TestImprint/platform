import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonWithSchema } from "../validation";
import { prisma } from "../db";
import { createLabRecord, getLabRecord, listLabRecords, serializeLabRecord } from "../lab-records";
import { buildSnapshotWorkbench, coverageReport, debugCommand, flakeExperimentReport, investigationRun, saveCoverageCatalog, startDebugSession, startFlakeExperiment, traceReport } from "../investigation-lab";
import type { DebugState } from "../../lib/runner/debug-control";
import { loadEnvironmentContext } from "../../lib/runner/environment-context";
import { decodeManagedValue } from "../managed-data";
import { redactSnapshotText } from "../../lib/snapshots";

export const investigationLabRoutes = new Hono<AppEnv>();
investigationLabRoutes.use("*", requireAuth);
investigationLabRoutes.use("*", async (c, next) => { c.header("Cache-Control", "private, no-store"); await next(); });
const id = z.string().min(1).max(200);
const safeDebug = (record: Awaited<ReturnType<typeof getLabRecord>>) => {
  const serialized = serializeLabRecord<DebugState>(record);
  const { workerClaimHash: _hash, ...data } = serialized.data;
  if (record.expiresAt && record.expiresAt <= new Date()) {
    const { screenshot: _screen, probe: _probe, command: _command, ...expired } = data;
    return { ...serialized, status: "expired", data: { ...expired, mode: "stopped" as const } };
  }
  return { ...serialized, data };
};

investigationLabRoutes.get("/sessions", async (c) => c.json({ items: (await listLabRecords(c.get("workspaceId"), "debug-session")).map(safeDebug) }));
investigationLabRoutes.post("/sessions", requireWorkspacePermission("runs:execute"), async (c) => {
  const body = await readJsonWithSchema(c, z.object({ flowId: id, targetUrl: z.url().max(2000).optional(), environmentId: id.optional(), deviceProfileId: id.optional(), browser: z.enum(["chromium", "firefox", "webkit"]).default("chromium"), breakpoints: z.array(id).max(100).default([]) }).strict());
  const result = await startDebugSession(c.get("workspaceId"), c.get("userId"), body);
  const { workerClaimHash: _hash, ...data } = result.session.data as unknown as DebugState;
  return c.json({ ...result, session: { ...result.session, data } }, 201);
});
investigationLabRoutes.get("/sessions/:id", async (c) => {
  const record = await getLabRecord(c.get("workspaceId"), "debug-session", c.req.param("id"));
  const run = await investigationRun(c.get("workspaceId"), (JSON.parse(record.data) as DebugState).runId);
  return c.json({ ...safeDebug(record), runStatus: run.status });
});
investigationLabRoutes.post("/sessions/:id/commands", requireWorkspacePermission("runs:execute"), async (c) => {
  const body = await readJsonWithSchema(c, z.object({ version: z.number().int().positive(), kind: z.enum(["pause", "resume", "step", "probe", "stop"]), selector: z.string().min(1).max(800).optional(), breakpoints: z.array(id).max(100).optional() }).strict().refine((value) => value.kind !== "probe" || Boolean(value.selector), "A selector is required for a probe."));
  return c.json(safeDebug(await debugCommand(c.get("workspaceId"), c.req.param("id"), body)));
});

investigationLabRoutes.get("/workbench/:runId", async (c) => c.json(await buildSnapshotWorkbench(c.get("workspaceId"), c.req.param("runId"))));
investigationLabRoutes.get("/experiments", async (c) => c.json({ items: (await listLabRecords(c.get("workspaceId"), "flake-experiment")).map(serializeLabRecord) }));
investigationLabRoutes.post("/experiments", requireWorkspacePermission("runs:execute"), async (c) => {
  const body = await readJsonWithSchema(c, z.object({ runId: id, repetitions: z.number().int().min(2).max(5).default(3), latencyMs: z.number().int().min(0).max(2000).default(250) }).strict());
  if (await prisma.run.count({ where: { workspaceId: c.get("workspaceId"), status: { in: ["running", "pending"] } } }) > 40) throw new HTTPException(409, { message: "Wait for queued runs to finish before starting another experiment." });
  return c.json(await startFlakeExperiment(c.get("workspaceId"), c.get("userId"), body), 201);
});
investigationLabRoutes.get("/experiments/:id", async (c) => c.json(await flakeExperimentReport(c.get("workspaceId"), c.req.param("id"))));
investigationLabRoutes.get("/coverage/:runId", async (c) => c.json(await coverageReport(c.get("workspaceId"), c.req.param("runId"))));
investigationLabRoutes.post("/coverage/catalog", requireWorkspacePermission("flows:write"), async (c) => {
  const body = await readJsonWithSchema(c, z.object({ flowId: id, routes: z.array(z.string().min(1).max(1000)).max(500).default([]), endpoints: z.array(z.string().min(1).max(1000)).max(500).default([]) }).strict());
  if (!await prisma.flow.findFirst({ where: { id: body.flowId, workspaceId: c.get("workspaceId") } })) throw new HTTPException(404, { message: "Flow not found." });
  return c.json(serializeLabRecord(await saveCoverageCatalog(c.get("workspaceId"), c.get("userId"), body)), 201);
});
investigationLabRoutes.get("/traces/:runId", async (c) => { await investigationRun(c.get("workspaceId"), c.req.param("runId")); return c.json(await traceReport(c.get("workspaceId"), c.req.param("runId"))); });
investigationLabRoutes.post("/traces/import", requireWorkspacePermission("runs:execute"), async (c) => {
  const hex = (length: number) => z.string().regex(new RegExp(`^[a-f0-9]{${length}}$`, "i")).refine((value) => !/^0+$/.test(value));
  const body = await readJsonWithSchema(c, z.object({ runId: id, spans: z.array(z.object({ traceId: hex(32), spanId: hex(16), parentSpanId: hex(16).optional(), service: z.string().min(1).max(100), operation: z.string().min(1).max(200), durationMs: z.number().nonnegative().max(86400_000), status: z.enum(["ok", "error", "unset"]), startedAt: z.iso.datetime().optional() }).strict()).min(1).max(1000) }).strict());
  const run = await investigationRun(c.get("workspaceId"), body.runId);
  const environment = await loadEnvironmentContext(prisma, run.environmentId, run.environmentSnapshot);
  const lease = await prisma.runDataLease.findUnique({ where: { runId: run.id } });
  if (lease) environment.secretValues.push(...decodeManagedValue<{ secretValues: string[] }>(lease.encryptedContext).secretValues);
  const record = await createLabRecord({ workspaceId: c.get("workspaceId"), kind: "application-traces", name: `Application traces · ${body.runId}`, data: { ...body, spans: body.spans.map((span) => ({ ...span, traceId: span.traceId.toLowerCase(), spanId: span.spanId.toLowerCase(), service: redactSnapshotText(span.service, environment.secretValues), operation: redactSnapshotText(span.operation, environment.secretValues) })) }, createdById: c.get("userId"), status: "complete", expiresAt: new Date(Date.now() + 30 * 86400_000) });
  return c.json({ id: record.id, count: body.spans.length }, 201);
});
