import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { prisma } from "../db";
import { requireAuth, requireConnector, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonWithSchema } from "../validation";
import { decryptSecret } from "../secret-crypto";
import { mobileAppStore, mobileOptionsSchema, parseObject } from "../device-lab";
import { assertStudioLease, finishStudio, claimStudioCommand, completeStudioCommand, enqueueStudio, heartbeatStudio, openStudio, publicStudio, pumpCloudStudio, reconcileStudioSessions, saveStudioFlow, scopedStudio, studioCompletionSchema } from "../device-studio";
import type { FrozenMobileTarget } from "../../lib/mobile/types";
import type { DeviceSetupDiagnostics, StudioAction } from "../../lib/mobile/studio-types";

export const deviceStudioRoutes = new Hono<AppEnv>();
export const deviceStudioConnectorRoutes = new Hono<AppEnv>();
for (const route of [deviceStudioRoutes, deviceStudioConnectorRoutes]) route.onError((error, c) => { if (error instanceof z.ZodError) return c.json({ error: error.issues[0]?.message || "Invalid Studio request." }, 400); throw error; });
deviceStudioRoutes.use("*", requireAuth);
deviceStudioConnectorRoutes.use("*", requireConnector);
const operate = requireWorkspacePermission("runs:execute"), setup = requireWorkspacePermission("integrations:manage");
const identifier = z.string().min(1).max(200), token = z.string().min(16).max(200), requestId = z.string().min(8).max(100);
const mobileAction = z.object({ type: z.literal("mobile"), mobile: z.record(z.string(), z.unknown()), record: z.boolean().optional(), variableName: z.string().max(64).optional() }).strict();
const actionSchema = z.union([mobileAction, z.object({ type: z.literal("navigate"), url: z.string().url().max(2000), record: z.boolean().optional() }).strict()]);
const wake = (id: string) => { void pumpCloudStudio(id).catch(() => undefined); };

deviceStudioRoutes.get("/sessions", async (c) => {
  await reconcileStudioSessions();
  const sessions = await prisma.deviceSession.findMany({ where: { workspaceId: c.get("workspaceId"), kind: "studio" }, orderBy: { startedAt: "desc" }, take: 30 });
  return c.json({ sessions: await Promise.all(sessions.map(async (session) => { const value = await publicStudio(session, c.get("userId"), c.get("workspaceRole"), c.get("workspacePermissions").includes("runs:execute")); return { ...value, recordedStepCount: value.state.steps.length, state: { ...value.state, snapshot: undefined, steps: [] } }; })) });
});
deviceStudioRoutes.post("/sessions", operate, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ deviceId: identifier, mode: z.enum(["native", "web"]), appBuildId: identifier.optional(), minutes: z.number().int().min(1).max(60).default(15), targetUrl: z.string().url().max(2000).optional(), requestId, options: mobileOptionsSchema.optional() }).strict());
  const session = await openStudio(c.get("workspaceId"), c.get("userId"), body); wake(session.id);
  return c.json({ session: await publicStudio(session, c.get("userId"), c.get("workspaceRole"), c.get("workspacePermissions").includes("runs:execute")) }, 201);
});
deviceStudioRoutes.get("/sessions/:id", async (c) => {
  await reconcileStudioSessions();
  const session = await scopedStudio(prisma, c.get("workspaceId"), c.req.param("id")); wake(session.id);
  return c.json({ session: await publicStudio(session, c.get("userId"), c.get("workspaceRole"), c.get("workspacePermissions").includes("runs:execute")) });
});
deviceStudioRoutes.post("/sessions/:id/heartbeat", operate, async (c) => { const session = await heartbeatStudio(c.get("workspaceId"), c.req.param("id"), { actorId: c.get("userId"), role: c.get("workspaceRole") }); wake(session.id); return c.json({ expiresAt: session.expiresAt }); });
deviceStudioRoutes.post("/sessions/:id/commands", operate, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ requestId, type: z.enum(["snapshot", "action", "stop"]), action: actionSchema.optional() }).strict());
  if (body.type === "action" && !body.action) throw new HTTPException(400, { message: "Choose a device action." });
  const command = await enqueueStudio(c.get("workspaceId"), c.get("userId"), c.get("workspaceRole"), c.req.param("id"), body.type, body.requestId, body.action as StudioAction | undefined); wake(command.sessionId);
  return c.json({ command: { id: command.id, status: command.status, sequence: command.sequence } }, 202);
});
deviceStudioRoutes.post("/sessions/:id/save", operate, requireWorkspacePermission("flows:write"), async (c) => { const body = await readJsonWithSchema(c, z.object({ name: z.string().trim().min(1).max(200) }).strict()); const flow = await saveStudioFlow(c.get("workspaceId"), c.get("userId"), c.get("workspaceRole"), c.req.param("id"), body.name); return c.json({ flow: { id: flow.id, name: flow.name } }, 201); });
deviceStudioRoutes.delete("/sessions/:id/recording", operate, async (c) => {
  await prisma.$transaction(async (tx) => { const session = await scopedStudio(tx, c.get("workspaceId"), c.req.param("id"), c.get("userId"), c.get("workspaceRole")); if (await tx.studioCommand.count({ where: { sessionId: session.id, status: { in: ["pending", "claimed"] } } })) throw new HTTPException(409, { message: "Wait for device commands before clearing a recording." }); const state = parseObject(session.studioState); const meta = parseObject(session.metadata); delete meta.savedFlowId; delete meta.savedRecordingHash; await tx.deviceSession.update({ where: { id: session.id }, data: { studioState: JSON.stringify({ ...state, steps: [] }), metadata: JSON.stringify(meta) } }); }); return c.body(null, 204);
});

deviceStudioRoutes.delete("/sessions/:id/recording/:stepId", operate, async (c) => { await prisma.$transaction(async (tx) => { const session = await scopedStudio(tx, c.get("workspaceId"), c.req.param("id"), c.get("userId"), c.get("workspaceRole")); if (await tx.studioCommand.count({ where: { sessionId: session.id, status: { in: ["pending", "claimed"] } } })) throw new HTTPException(409, { message: "Wait for queued actions before editing the recording." }); const state = parseObject(session.studioState); const steps = Array.isArray(state.steps) ? state.steps.filter((step: { id?: string }) => step.id !== c.req.param("stepId")) : []; await tx.deviceSession.update({ where: { id: session.id }, data: { studioState: JSON.stringify({ ...state, steps }) } }); }); return c.body(null, 204); });
deviceStudioRoutes.get("/setup/:locationId", setup, async (c) => {
  const location = await prisma.privateLocation.findFirst({ where: { id: c.req.param("locationId"), workspaceId: c.get("workspaceId") }, select: { id: true, name: true, status: true, lastSeenAt: true } }); if (!location) throw new HTTPException(404, { message: "Private location not found." });
  const report = await prisma.deviceSetupReport.findUnique({ where: { privateLocationId: location.id } });
  return c.json({ location, report: report?.reportedAt ? parseObject(report.report) : null, reportedAt: report?.reportedAt, pending: !!report?.requestedAt && (!report.reportedAt || report.requestedAt > report.reportedAt) });
});
deviceStudioRoutes.post("/setup/:locationId", setup, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ providerId: identifier.optional() }).strict());
  const workspaceId = c.get("workspaceId"), privateLocationId = c.req.param("locationId");
  if (!await prisma.privateLocation.findFirst({ where: { id: privateLocationId, workspaceId, active: true } })) throw new HTTPException(404, { message: "Active private location not found." });
  if (body.providerId && !await prisma.mobileProvider.findFirst({ where: { id: body.providerId, workspaceId, privateLocationId, provider: "appium" } })) throw new HTTPException(404, { message: "Appium provider not found at this location." });
  const old = await prisma.deviceSetupReport.findUnique({ where: { privateLocationId } });
  if (old?.claimedAt && old.claimedAt.getTime() > Date.now() - 120_000 && old.requestedAt && (!old.reportedAt || old.requestedAt > old.reportedAt)) return c.json({ queued: true }, 202);
  await prisma.deviceSetupReport.upsert({ where: { privateLocationId }, create: { workspaceId, privateLocationId, requestedById: c.get("userId"), requestedAt: new Date(), report: JSON.stringify({ providerId: body.providerId }) }, update: { requestedById: c.get("userId"), requestedAt: new Date(), claimToken: null, claimedAt: null, report: JSON.stringify({ providerId: body.providerId }), reportedAt: null } });
  return c.json({ queued: true }, 202);
});

deviceStudioConnectorRoutes.post("/claim", async (c) => { await reconcileStudioSessions(); return c.json({ job: await claimStudioCommand(c.get("connectorWorkspaceId"), c.get("connectorLocationId")) }); });
deviceStudioConnectorRoutes.post("/heartbeat", async (c) => { const body = await readJsonWithSchema(c, z.object({ sessionId: identifier, sessionToken: token }).strict()); const session = await heartbeatStudio(c.get("connectorWorkspaceId"), body.sessionId, { token: body.sessionToken, locationId: c.get("connectorLocationId"), worker: true }); return c.json({ expiresAt: session.expiresAt }); });
deviceStudioConnectorRoutes.post("/commands/:id/complete", async (c) => { const body = await readJsonWithSchema(c, z.object({ claimToken: token, sessionToken: token, result: studioCompletionSchema }).strict()); return c.json(await completeStudioCommand(c.get("connectorWorkspaceId"), c.req.param("id"), body.claimToken, body.sessionToken, body.result, c.get("connectorLocationId"))); });
deviceStudioConnectorRoutes.get("/sessions/:id/app", async (c) => {
  const sessionToken = c.req.header("X-Studio-Session-Token"), claimToken = c.req.header("X-Studio-Command-Token");
  const session = await scopedStudio(prisma, c.get("connectorWorkspaceId"), c.req.param("id")); await assertStudioLease(prisma, session, sessionToken);
  if (!sessionToken || !claimToken || !await prisma.studioCommand.findFirst({ where: { sessionId: session.id, claimToken, status: "claimed", type: "start" } }) || !await prisma.mobileDevice.findFirst({ where: { id: session.deviceId, privateLocationId: c.get("connectorLocationId") } })) throw new HTTPException(403, { message: "App download requires the current Studio start claim." });
  const target = JSON.parse(session.studioTarget!) as FrozenMobileTarget;
  const app = await prisma.mobileAppBuild.findFirst({ where: { id: target.appBuildId, workspaceId: session.workspaceId } }); if (!app?.storagePath) throw new HTTPException(404, { message: "Studio app file is unavailable." });
  const bytes = await mobileAppStore().get(app.storagePath); if (createHash("sha256").update(bytes).digest("hex") !== target.app?.checksum) throw new HTTPException(409, { message: "App checksum changed." });
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length), "X-Content-SHA256": target.app.checksum!, "Cache-Control": "no-store" } });
});
deviceStudioConnectorRoutes.post("/sessions/:id/disconnect", async (c) => { const body = await readJsonWithSchema(c, z.object({ sessionToken: token, cleanupRequired: z.boolean(), error: z.string().max(1000).optional() }).strict()); await prisma.$transaction(async (tx) => { const session = await scopedStudio(tx, c.get("connectorWorkspaceId"), c.req.param("id")); await assertStudioLease(tx, session, body.sessionToken); if (!await tx.mobileDevice.findFirst({ where: { id: session.deviceId, privateLocationId: c.get("connectorLocationId") } })) throw new HTTPException(403, { message: "Studio belongs to another connector." }); await finishStudio(tx, session, body.cleanupRequired, body.error); }); return c.json({ ok: true }); });
deviceStudioConnectorRoutes.post("/setup/claim", async (c) => {
  const report = await prisma.$transaction(async (tx) => { const item = await tx.deviceSetupReport.findFirst({ where: { workspaceId: c.get("connectorWorkspaceId"), privateLocationId: c.get("connectorLocationId"), requestedAt: { not: null }, claimedAt: null } }); if (!item || item.reportedAt && item.reportedAt >= item.requestedAt!) return null; const claimToken = randomUUID(); const result = await tx.deviceSetupReport.updateMany({ where: { id: item.id, claimedAt: null, requestedAt: item.requestedAt }, data: { claimedAt: new Date(), claimToken } }); return result.count ? { ...item, claimToken } : null; });
  if (!report) return c.json({ job: null });
  const providerId = parseObject(report.report).providerId;
  let connection;
  if (typeof providerId === "string") { const provider = await prisma.mobileProvider.findFirst({ where: { id: providerId, workspaceId: report.workspaceId, privateLocationId: report.privateLocationId, provider: "appium" } }); if (provider) { const config = parseObject(provider.config); let credentials = {}; if (provider.encryptedCredentials) credentials = JSON.parse(decryptSecret(provider.encryptedCredentials)); connection = { serverUrl: String(config.serverUrl), ...credentials }; } }
  return c.json({ job: { id: report.id, claimToken: report.claimToken, connection } });
});
const diagnosticSchema = z.object({ platform: z.string().max(100), checkedAt: z.string().datetime(), verifiedSession: z.literal(false), checks: z.array(z.object({ key: z.string().max(100), status: z.enum(["passed", "failed", "warning", "not_checked"]), summary: z.string().max(500), detail: z.string().max(1000).optional(), fix: z.string().max(1500).optional(), checkedAt: z.string().datetime() }).strict()).max(30), devices: z.array(z.object({ name: z.string().max(200), platform: z.string().max(20), kind: z.string().max(30), platformVersion: z.string().max(100) }).strict()).max(200) }).strict();
deviceStudioConnectorRoutes.post("/setup/:id/complete", async (c) => { const body = await readJsonWithSchema(c, z.object({ claimToken: token, report: diagnosticSchema }).strict()); const result = await prisma.deviceSetupReport.updateMany({ where: { id: c.req.param("id"), workspaceId: c.get("connectorWorkspaceId"), privateLocationId: c.get("connectorLocationId"), claimToken: body.claimToken, claimedAt: { not: null } }, data: { report: JSON.stringify(body.report satisfies DeviceSetupDiagnostics), reportedAt: new Date(), requestedAt: null, claimedAt: null, claimToken: null } }); if (!result.count) throw new HTTPException(409, { message: "Diagnostic request claim was lost." }); return c.json({ ok: true }); });
