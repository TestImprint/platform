import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { DeviceSession, Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./db";
import { freezeMobileTarget, mobileAppStore, MOBILE_INVENTORY_MAX_AGE_MS, parseObject } from "./device-lab";
import { decryptSecret, encryptSecret, maskSecrets } from "./secret-crypto";
import { getMobileConnection, uploadMobileCloudApp } from "./mobile-providers";
import { validateMobileStep } from "../lib/mobile/validation";
import { redactStudioSource, executeStudioJob } from "../lib/mobile/studio-driver";
import type { FrozenMobileTarget } from "../lib/mobile/types";
import type { FlowStep } from "../lib/runner/types";
import type { PublicStudioSession, StudioAction, StudioCompletion, StudioDriverState, StudioJob, StudioState } from "../lib/mobile/studio-types";

export const STUDIO_LEASE_MS = 60_000;
const clientFreshMs = 45_000;
const metadata = (session: DeviceSession) => parseObject(session.metadata);
export function studioState(session: DeviceSession): StudioState { const state = parseObject(session.studioState); return { phase: "starting", steps: [], ...state } as StudioState; }
function targetOf(session: DeviceSession) { if (!session.studioTarget) throw new HTTPException(409, { message: "Studio target snapshot is missing." }); return JSON.parse(session.studioTarget) as FrozenMobileTarget; }
export function canControlStudio(session: DeviceSession, actorId: string, role: string) { return session.userId === actorId || role === "owner" || role === "admin"; }
export async function scopedStudio(tx: Prisma.TransactionClient, workspaceId: string, sessionId: string, actorId?: string, role?: string) {
  const session = await tx.deviceSession.findFirst({ where: { id: sessionId, workspaceId, kind: "studio" } });
  if (!session) throw new HTTPException(404, { message: "Studio session not found." });
  if (actorId && !canControlStudio(session, actorId, role || "")) throw new HTTPException(403, { message: "Only the session owner or an administrator can control this device." });
  return session;
}
export async function publicStudio(session: DeviceSession, actorId: string, role: string, canExecute: boolean): Promise<PublicStudioSession> {
  return { id: session.id, deviceId: session.deviceId, userId: session.userId, status: session.status, expiresAt: session.expiresAt.toISOString(), startedAt: session.startedAt.toISOString(), endedAt: session.endedAt?.toISOString(), target: targetOf(session), state: studioState(session), canControl: canExecute && canControlStudio(session, actorId, role), pendingCommands: await prisma.studioCommand.count({ where: { sessionId: session.id, status: { in: ["pending", "claimed"] } } }) };
}
export async function assertStudioLease(tx: Prisma.TransactionClient, session: DeviceSession, token?: string) {
  const now = new Date();
  if (session.status !== "active" || session.expiresAt <= now || token && session.token !== token || !await tx.mobileDevice.findFirst({ where: { id: session.deviceId, workspaceId: session.workspaceId, leaseToken: session.token, leaseExpiresAt: { gt: now }, enabled: true, status: "busy" } })) throw new HTTPException(409, { message: "Studio device lease was lost. Commands are not replayed; start a new session after device cleanup." });
}
async function queue(tx: Prisma.TransactionClient, session: DeviceSession, type: StudioJob["type"], requestId: string, payload: unknown = {}) {
  const old = await tx.studioCommand.findUnique({ where: { sessionId_requestId: { sessionId: session.id, requestId } } });
  if (old) return old;
  if (await tx.studioCommand.count({ where: { sessionId: session.id, status: { in: ["pending", "claimed"] } } }) >= 20) throw new HTTPException(429, { message: "Wait for queued device commands before sending more." });
  const last = await tx.studioCommand.findFirst({ where: { sessionId: session.id }, orderBy: { sequence: "desc" }, select: { sequence: true } });
  return tx.studioCommand.create({ data: { workspaceId: session.workspaceId, sessionId: session.id, requestId, sequence: (last?.sequence ?? 0) + 1, type, payload: encryptSecret(JSON.stringify(payload)) } });
}
export async function openStudio(workspaceId: string, actorId: string, input: { deviceId: string; mode: "native" | "web"; appBuildId?: string; minutes: number; targetUrl?: string; requestId: string; options?: FrozenMobileTarget["options"] }) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.deviceSession.findFirst({ where: { workspaceId, userId: actorId, kind: "studio", metadata: { contains: input.requestId } } });
    if (existing && metadata(existing).openRequestId === input.requestId) return existing;
    const frozen = await freezeMobileTarget(tx, workspaceId, { deviceId: input.deviceId, mode: input.mode, appBuildId: input.appBuildId, options: input.options });
    const target = JSON.parse(frozen.mobileTarget) as FrozenMobileTarget;
    if (target.driver !== "appium") throw new HTTPException(400, { message: "Live Studio requires Appium. Register an Appium device/provider; Playwright Android remains available for automated mobile web runs." });
    if (input.targetUrl) validateStudioUrl(input.targetUrl);
    const now = new Date(), token = randomUUID(), expiresAt = new Date(now.getTime() + STUDIO_LEASE_MS);
    const changed = await tx.mobileDevice.updateMany({ where: { id: input.deviceId, workspaceId, status: "available", leaseToken: null, enabled: true }, data: { status: "busy", leaseToken: token, leaseRunId: null, leaseExpiresAt: expiresAt } });
    if (!changed.count) throw new HTTPException(409, { message: "Device is busy or offline. Release manual reservations before opening Studio." });
    const session = await tx.deviceSession.create({ data: { workspaceId, deviceId: input.deviceId, userId: actorId, token, kind: "studio", expiresAt, studioTarget: frozen.mobileTarget, studioState: JSON.stringify({ phase: "starting", steps: [] }), studioUpdatedAt: now, metadata: JSON.stringify({ clientSeenAt: now.toISOString(), deadline: new Date(now.getTime() + input.minutes * 60_000).toISOString(), openRequestId: input.requestId }) } });
    await queue(tx, session, "start", "start", { targetUrl: input.targetUrl });
    return session;
  });
}
export function validateStudioUrl(raw: string) { const url = new URL(raw); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || raw.length > 2000) throw new HTTPException(400, { message: "Use an HTTP(S) target URL without embedded credentials." }); return url.toString(); }
export function validateStudioAction(action: StudioAction) {
  if (action.type === "navigate") { validateStudioUrl(action.url); return; }
  const supported = new Set(["tap", "doubleTap", "longPress", "type", "clear", "swipe", "wait", "assert", "capture", "back", "home", "hideKeyboard", "rotate", "launchApp", "terminateApp", "switchContext", "acceptAlert", "dismissAlert"]);
  if (!supported.has(action.mobile.command)) throw new HTTPException(400, { message: "This command is available in automated native flows; Studio supports interactive inspection and recording commands." });
  try { validateMobileStep({ action: "mobile", mobile: action.mobile }); } catch (error) { throw new HTTPException(400, { message: error instanceof Error ? error.message : "Invalid native action." }); }
  if (action.variableName && !/^[A-Z][A-Z0-9_]{0,63}$/.test(action.variableName)) throw new HTTPException(400, { message: "Secret variable names use uppercase letters, digits and underscores." });
}
export async function enqueueStudio(workspaceId: string, actorId: string, role: string, sessionId: string, type: "snapshot" | "action" | "stop", requestId: string, action?: StudioAction) {
  if (action) validateStudioAction(action);
  return prisma.$transaction(async (tx) => {
    const session = await scopedStudio(tx, workspaceId, sessionId, actorId, role); await assertStudioLease(tx, session);
    if (studioState(session).phase === "stopping" && type !== "stop") throw new HTTPException(409, { message: "This Studio session is closing." });
    if (type === "snapshot") { const pending = await tx.studioCommand.findFirst({ where: { sessionId, type: "snapshot", status: { in: ["pending", "claimed"] } } }); if (pending) return pending; }
    if (type === "action" && studioState(session).phase !== "active") throw new HTTPException(409, { message: "Wait for the device session to become active." });
    if (action?.type === "navigate" && targetOf(session).mode !== "web") throw new HTTPException(400, { message: "Navigation requires mobile web mode." });
    if (type === "stop") { await tx.studioCommand.updateMany({ where: { sessionId, status: "pending", type: { not: "stop" } }, data: { status: "failed", error: "Cancelled while closing Studio.", completedAt: new Date() } }); await tx.deviceSession.update({ where: { id: sessionId }, data: { studioState: JSON.stringify({ ...studioState(session), phase: "stopping" }) } }); }
    return queue(tx, session, type, requestId, { action });
  });
}
export async function heartbeatStudio(workspaceId: string, sessionId: string, input: { actorId?: string; role?: string; token?: string; locationId?: string; worker?: boolean }) {
  return prisma.$transaction(async (tx) => {
    const session = await scopedStudio(tx, workspaceId, sessionId, input.actorId, input.role); await assertStudioLease(tx, session, input.token);
    const target = targetOf(session), meta = metadata(session), now = new Date();
    if (input.locationId && target.deviceKind !== "cloud" && !await tx.mobileDevice.findFirst({ where: { id: session.deviceId, privateLocationId: input.locationId } })) throw new HTTPException(403, { message: "Studio session belongs to another connector." });
    if (new Date(String(meta.deadline)).getTime() <= now.getTime()) throw new HTTPException(409, { message: "Studio session reached its time limit. Close it before starting another." });
    if (input.worker && now.getTime() - new Date(String(meta.clientSeenAt)).getTime() > clientFreshMs) {
      await queue(tx, session, "stop", "client-disconnected");
      await tx.deviceSession.update({ where: { id: sessionId }, data: { studioState: JSON.stringify({ ...studioState(session), phase: "stopping" }) } });
    }
    if (input.worker) meta.workerSeenAt = now.toISOString(); else meta.clientSeenAt = now.toISOString();
    const expiresAt = new Date(Math.min(now.getTime() + STUDIO_LEASE_MS, new Date(String(meta.deadline)).getTime()));
    await tx.mobileDevice.updateMany({ where: { id: session.deviceId, leaseToken: session.token }, data: { leaseExpiresAt: expiresAt } });
    return tx.deviceSession.update({ where: { id: sessionId }, data: { expiresAt, metadata: JSON.stringify(meta), ...(input.worker ? { studioUpdatedAt: now } : {}) } });
  });
}
export async function finishStudio(tx: Prisma.TransactionClient, session: DeviceSession, cleanupRequired: boolean, reason?: string) {
  const now = new Date(), state = studioState(session), target = targetOf(session);
  await tx.deviceSession.update({ where: { id: session.id }, data: { status: cleanupRequired ? "error" : "released", endedAt: now, studioState: JSON.stringify({ ...state, snapshot: undefined, phase: cleanupRequired ? "error" : "closed", cleanupRequired, ...(reason ? { error: reason } : {}) }), metadata: JSON.stringify({ reason: reason || "Studio closed; driver session deleted.", savedFlowId: metadata(session).savedFlowId, savedRecordingHash: metadata(session).savedRecordingHash, openRequestId: metadata(session).openRequestId }) } });
  await tx.mobileDevice.updateMany({ where: { id: session.deviceId, leaseToken: session.token }, data: { leaseToken: null, leaseExpiresAt: null, leaseRunId: null, status: cleanupRequired ? "offline" : target.deviceKind === "cloud" ? "available" : "offline", ...(cleanupRequired ? { enabled: false, lastSeenAt: null } : {}) } });
  if (!cleanupRequired && target.deviceKind !== "cloud") await tx.mobileDevice.updateMany({ where: { id: session.deviceId, enabled: true, lastSeenAt: { gt: new Date(now.getTime() - MOBILE_INVENTORY_MAX_AGE_MS) }, leaseToken: null }, data: { status: "available" } });
  await tx.studioCommand.updateMany({ where: { sessionId: session.id, status: "pending" }, data: { status: "failed", error: "Studio session closed.", completedAt: now } });
}
export async function claimStudioCommand(workspaceId: string, locationId?: string, sessionId?: string): Promise<StudioJob | null> {
  const command = await prisma.$transaction(async (tx) => {
    const candidates = await tx.studioCommand.findMany({ where: { workspaceId, status: "pending", ...(sessionId ? { sessionId } : {}), session: { status: "active", kind: "studio", expiresAt: { gt: new Date() }, device: locationId ? { privateLocationId: locationId } : { kind: "cloud" } } }, orderBy: [{ createdAt: "asc" }, { sequence: "asc" }], take: 20, include: { session: true } });
    for (const candidate of candidates) {
      if (await tx.studioCommand.count({ where: { sessionId: candidate.sessionId, status: "claimed" } })) continue;
      await assertStudioLease(tx, candidate.session);
      const token = randomUUID(); const changed = await tx.studioCommand.updateMany({ where: { id: candidate.id, status: "pending" }, data: { status: "claimed", claimToken: token, claimedAt: new Date() } });
      if (changed.count) return { ...candidate, claimToken: token };
    }
    return null;
  });
  if (!command) return null;
  const session = command.session, target = targetOf(session);
  let connection;
  try { connection = await getMobileConnection(prisma, workspaceId, target); }
  catch (error) { await completeStudioCommand(workspaceId, command.id, command.claimToken!, session.token, { error: error instanceof Error ? error.message : "Studio provider is unavailable." }, locationId); return null; }
  const meta = metadata(session);
  return { commandId: command.id, sessionId: session.id, sessionToken: session.token, claimToken: command.claimToken!, type: command.type as StudioJob["type"], target, connection, ...(typeof meta.driverState === "string" ? { driverState: JSON.parse(decryptSecret(meta.driverState)) as StudioDriverState } : {}), payload: JSON.parse(decryptSecret(command.payload)), ...(target.app?.kind === "local" ? { appDownloadUrl: `/api/connectors/studio/sessions/${session.id}/app` } : {}) };
}
export const studioCompletionSchema = z.object({ snapshot: z.object({ capturedAt: z.string().datetime(), screenshot: z.string().max(3 * 1024 * 1024).optional(), source: z.string().max(256 * 1024), width: z.number().min(1).max(10000), height: z.number().min(1).max(10000), screenshotWithheld: z.string().max(500).optional(), context: z.string().max(200).optional() }).strict().optional(), driverState: z.object({ sessionId: z.string().max(300), variables: z.record(z.string(), z.string().max(20000)), secretValues: z.array(z.string().max(20000)).max(200), sensitiveMedia: z.boolean(), creationUncertain: z.boolean().optional(), originalOrientation: z.enum(["PORTRAIT", "LANDSCAPE"]).optional() }).strict().optional(), sensitiveInput: z.boolean().optional(), actualDevice: z.record(z.string(), z.unknown()).optional(), error: z.string().max(2000).optional(), cleanupRequired: z.boolean().optional() }).strict();
export async function completeStudioCommand(workspaceId: string, commandId: string, claimToken: string, sessionToken: string, result: StudioCompletion & { sensitiveInput?: boolean }, locationId?: string) {
  return prisma.$transaction(async (tx) => {
    const command = await tx.studioCommand.findFirst({ where: { id: commandId, workspaceId }, include: { session: true } });
    if (!command || command.claimToken !== claimToken || command.session.token !== sessionToken) throw new HTTPException(409, { message: "Studio command claim was lost." });
    if (locationId && !await tx.mobileDevice.findFirst({ where: { id: command.session.deviceId, privateLocationId: locationId } })) throw new HTTPException(403, { message: "Studio belongs to another connector." });
    if (["completed", "failed"].includes(command.status)) { if (command.result) return { ok: true, duplicate: true }; throw new HTTPException(409, { message: "This command expired and was not replayed." }); }
    if (command.status !== "claimed") throw new HTTPException(409, { message: "Studio command is not owned." });
    const session = command.session; await assertStudioLease(tx, session, sessionToken);
    if (locationId && !await tx.mobileDevice.findFirst({ where: { id: session.deviceId, privateLocationId: locationId } })) throw new HTTPException(403, { message: "Studio belongs to another connector." });
    const old = studioState(session), meta = metadata(session), secrets = result.driverState?.secretValues ?? [], error = result.error ? maskSecrets(result.error, secrets) : undefined;
    if (result.snapshot) { result.snapshot.source = redactStudioSource(result.snapshot.source, secrets); if (result.driverState?.sensitiveMedia || result.sensitiveInput || /(?:password=["']true|SecureTextField)/i.test(result.snapshot.source)) { delete result.snapshot.screenshot; result.snapshot.screenshotWithheld = "Screen withheld because sensitive input could be visible."; } }
    const state: StudioState = { ...old, phase: command.type === "stop" || old.phase === "stopping" ? "stopping" : error && command.type === "start" ? "error" : "active", ...(result.snapshot ? { snapshot: result.snapshot } : {}), ...(result.actualDevice ? { actualDevice: Object.fromEntries(Object.entries(result.actualDevice).filter(([key]) => /^(platformName|platformVersion|deviceName|browserName|appium:(platformVersion|deviceName))$/.test(key)).slice(0, 15)) } : {}), error };
    const payload = JSON.parse(decryptSecret(command.payload)) as { action?: StudioAction };
    if (!error && command.type === "action" && payload.action && payload.action.record !== false && old.steps.length < 500) {
      const action = payload.action;
      const step: FlowStep = { id: randomUUID(), action: action.type === "mobile" ? "mobile" : "navigate", selector: "", value: action.type === "navigate" ? action.url : undefined, mobile: action.type === "mobile" ? { ...action.mobile } : undefined, timestamp: command.claimedAt?.getTime() ?? command.createdAt.getTime(), source: "mobile", tag_name: "", text_content: "", url: "" };
      if (step.mobile && (step.mobile.secret || result.sensitiveInput) && step.mobile.command === "type") { step.mobile.secret = true; step.mobile.value = `{{${action.type === "mobile" && action.variableName || `STUDIO_SECRET_${old.steps.length + 1}`}}}`; }
      state.steps = [...old.steps, step];
    }
    if (result.driverState) meta.driverState = encryptSecret(JSON.stringify(result.driverState));
    await tx.deviceSession.update({ where: { id: session.id }, data: { studioState: JSON.stringify(state), studioUpdatedAt: new Date(), metadata: JSON.stringify(meta) } });
    await tx.studioCommand.update({ where: { id: command.id }, data: { status: error ? "failed" : "completed", result: JSON.stringify({ ok: !error, capturedAt: result.snapshot?.capturedAt }), error, completedAt: new Date(), payload: encryptSecret(JSON.stringify({ redacted: true })) } });
    if (command.type === "stop" || command.type === "start" && error || result.cleanupRequired) await finishStudio(tx, { ...session, studioState: JSON.stringify(state) }, !!result.cleanupRequired, error);
    return { ok: !error };
  });
}
const cloudPumps = new Set<string>();
export async function pumpCloudStudio(sessionId: string, transport: typeof fetch = fetch): Promise<void> {
  if (cloudPumps.has(sessionId)) return;
  cloudPumps.add(sessionId);
  let directory: string | undefined;
  try {
    const session = await prisma.deviceSession.findFirst({ where: { id: sessionId, kind: "studio", status: "active", device: { kind: "cloud" } } }); if (!session) return;
    const job = await claimStudioCommand(session.workspaceId, undefined, session.id); if (!job) return;
    const controller = new AbortController();
    const timer = setInterval(() => { void heartbeatStudio(session.workspaceId, session.id, { token: session.token, worker: true }).catch(() => controller.abort()); }, 15_000);
    try {
      let appPath: string | undefined;
      if (job.type === "start" && job.target.app?.kind === "local") {
        const app = await prisma.mobileAppBuild.findFirst({ where: { id: job.target.appBuildId, workspaceId: session.workspaceId } });
        if (!app?.storagePath) throw new Error("Studio app build bytes are unavailable.");
        const bytes = await mobileAppStore().get(app.storagePath);
        if (createHash("sha256").update(bytes).digest("hex") !== job.target.app.checksum) throw new Error("Studio app checksum does not match its captured build.");
        directory = await mkdtemp(join(tmpdir(), "testimprint-studio-")); appPath = join(directory, basename(app.fileName || "application.apk")); await writeFile(appPath, bytes, { mode: 0o600 });
        const provider = await prisma.mobileProvider.findFirstOrThrow({ where: { id: job.target.providerId, workspaceId: session.workspaceId, enabled: true } });
        job.target = await uploadMobileCloudApp(provider, job.target, appPath, transport); appPath = undefined;
      }
      const result = await executeStudioJob(job, { appPath, fetcher: transport, signal: controller.signal });
      await completeStudioCommand(session.workspaceId, job.commandId, job.claimToken, job.sessionToken, result);
    } catch (error) { await completeStudioCommand(session.workspaceId, job.commandId, job.claimToken, job.sessionToken, { error: error instanceof Error ? error.message : "Studio cloud command failed.", cleanupRequired: job.type === "stop" }); }
    finally { clearInterval(timer); }
  } finally { cloudPumps.delete(sessionId); if (directory) await rm(directory, { recursive: true, force: true }); }
}
/** Best effort reconciliation; actions whose ownership is uncertain are never replayed. */
export async function reconcileStudioSessions(client: PrismaClient = prisma, now = new Date()) {
  const sessions = await client.deviceSession.findMany({ where: { kind: "studio", status: "active" }, take: 100 });
  for (const session of sessions) {
    try {
      const meta = metadata(session), stale = session.expiresAt <= now || (session.studioUpdatedAt && now.getTime() - session.studioUpdatedAt.getTime() > 150_000);
      if (stale) { await client.$transaction((tx) => finishStudio(tx, session, true, "Studio connection or device lease expired. Clean up the driver session before re-enabling this device.")); continue; }
      if (now.getTime() - new Date(String(meta.clientSeenAt)).getTime() > clientFreshMs || now.getTime() >= new Date(String(meta.deadline)).getTime()) await client.$transaction(async (tx) => { await queue(tx, session, "stop", "client-disconnected"); await tx.deviceSession.update({ where: { id: session.id }, data: { studioState: JSON.stringify({ ...studioState(session), phase: "stopping" }) } }); });
      if (targetOf(session).deviceKind === "cloud") void pumpCloudStudio(session.id).catch(() => undefined);
    } catch { /* One disconnected provider must not prevent other session cleanup. */ }
  }
}
export async function saveStudioFlow(workspaceId: string, actorId: string, role: string, sessionId: string, name: string) {
  return prisma.$transaction(async (tx) => {
    const session = await scopedStudio(tx, workspaceId, sessionId, actorId, role), state = studioState(session), meta = metadata(session);
    const recordingHash = createHash("sha256").update(JSON.stringify(state.steps)).digest("hex");
    if (typeof meta.savedFlowId === "string" && meta.savedRecordingHash === recordingHash) { const flow = await tx.flow.findFirst({ where: { id: meta.savedFlowId, workspaceId } }); if (flow) return flow; }
    if (!state.steps.length) throw new HTTPException(400, { message: "Record at least one successful action before saving a flow." });
    const flow = await tx.flow.create({ data: { workspaceId, userId: actorId, name, source: targetOf(session).mode === "native" ? "mobile" : "mobile-web", steps: JSON.stringify(state.steps) } });
    const { captureFlowRevision } = await import("./definitions"); await captureFlowRevision(tx, workspaceId, flow.id, actorId);
    await tx.deviceSession.update({ where: { id: sessionId }, data: { metadata: JSON.stringify({ ...meta, savedFlowId: flow.id, savedRecordingHash: recordingHash }) } });
    return flow;
  });
}
