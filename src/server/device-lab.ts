import { attachFailure } from "./failure-clusters";
import { createHash, randomUUID } from "node:crypto";
import { join, resolve, relative, isAbsolute } from "node:path";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { HTTPException } from "hono/http-exception";
import type { Prisma, PrismaClient, MobileDevice, MobileProvider, MobileAppBuild, DeviceSession } from "@prisma/client";
import { z } from "zod";
import type { FrozenMobileTarget } from "../lib/mobile/types";
import { prisma } from "./db";
import { createArtifactStore } from "./artifact-storage";
import { deviceConfigSchema } from "./device-profiles";
import { freezeBrowserStackMobileProvider } from "./browser-cloud";
import { mobileProviderConfigSchema } from "./mobile-providers";

export class MobileTargetChangedError extends HTTPException { constructor() { super(409, { message: "Mobile device configuration changed after this run was queued. Dispatch a new run." }); } }
export const MOBILE_LEASE_MS = 60_000;
export const MOBILE_INVENTORY_MAX_AGE_MS = 120_000;
export const MOBILE_FILE_MAX_BYTES = 8 * 1024 * 1024;
export const MOBILE_RUN_MAX_BYTES = 40 * 1024 * 1024;
export const MOBILE_APP_MAX_BYTES = 200 * 1024 * 1024;
export const mobileCapabilitiesSchema = z.object({ web: z.boolean(), native: z.boolean(), browsers: z.array(z.enum(["Chrome", "Safari"])).max(2) }).strict();
export const mobileOptionsSchema = z.object({ orientation: z.enum(["PORTRAIT", "LANDSCAPE"]).optional(), noReset: z.boolean().optional(), autoGrantPermissions: z.boolean().optional(), autoAcceptAlerts: z.boolean().optional() }).strict();
export function parseObject(raw: string): Record<string, unknown> { try { const value = JSON.parse(raw); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; } }
export function mobileAppStore() {
  const root = resolve(process.env.MOBILE_APP_DIR || join(process.cwd(), "var", "mobile-apps"));
  const localPath = (key: string) => { const target = resolve(root, key); const rel = relative(root, target); if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("App path is outside mobile storage."); return target; };
  return {
    async put(key: string, bytes: Buffer) { const path = localPath(key); await mkdir(resolve(path, ".."), { recursive: true }); await writeFile(path, bytes, { flag: "wx" }); return { reference: key, checksum: createHash("sha256").update(bytes).digest("hex"), byteSize: bytes.length }; },
    async get(key: string) { return readFile(localPath(key)); },
    async delete(key: string) { await unlink(localPath(key)).catch(() => undefined); },
  };
}
export function mobileEvidenceStore() { return createArtifactStore({ namespace: "screenshots", localRoot: process.env.SCREENSHOT_DIR || join(process.cwd(), "var", "screenshots"), localReference: "relative" }); }
export function publicMobileDevice(device: MobileDevice, now = new Date()) {
  const leased = !!device.leaseToken && !!device.leaseExpiresAt && device.leaseExpiresAt > now;
  const fresh = !!device.lastSeenAt && (device.kind === "cloud" || device.lastSeenAt.getTime() > now.getTime() - MOBILE_INVENTORY_MAX_AGE_MS);
  return { id: device.id, workspaceId: device.workspaceId, name: device.name, platform: device.platform, kind: device.kind, driver: device.driver, udid: device.udid, privateLocationId: device.privateLocationId, providerId: device.providerId, platformVersion: device.platformVersion, browserName: device.browserName, capabilities: parseObject(device.capabilities), status: leased ? "busy" : device.enabled && fresh && device.status === "available" ? "available" : "offline", enabled: device.enabled, lastSeenAt: device.lastSeenAt, leaseExpiresAt: leased ? device.leaseExpiresAt : null, createdAt: device.createdAt, updatedAt: device.updatedAt };
}
export function publicMobileProvider(provider: MobileProvider) { return { id: provider.id, name: provider.name, provider: provider.provider, privateLocationId: provider.privateLocationId, config: mobileProviderConfigSchema.parse(parseObject(provider.config)), enabled: provider.enabled, hasCredentials: !!provider.encryptedCredentials, createdAt: provider.createdAt, updatedAt: provider.updatedAt }; }
export function publicMobileApp(app: MobileAppBuild) { const { storagePath, ...safe } = app; return { ...safe, source: storagePath ? "local" : "remote" }; }
export function publicMobileSession(session: DeviceSession) { const { token: _token, studioTarget: _studioTarget, studioState: _studioState, studioUpdatedAt: _studioUpdatedAt, ...safe } = session; return { ...safe, metadata: session.kind === "studio" ? { kind: "studio", reason: parseObject(session.metadata).reason } : parseObject(session.metadata) }; }

export async function freezeMobileTarget(tx: Prisma.TransactionClient, workspaceId: string, input: { deviceId: string; mode: "web" | "native"; appBuildId?: string | null; options?: z.infer<typeof mobileOptionsSchema> }, _actor?: string) {
  const device = await tx.mobileDevice.findFirst({ where: { id: input.deviceId, workspaceId }, include: { provider: true, privateLocation: true } });
  if (!device) throw new HTTPException(404, { message: "Mobile device not found." });
  const now = new Date();
  if (!device.enabled || !device.lastSeenAt || (device.kind !== "cloud" && device.lastSeenAt.getTime() < now.getTime() - MOBILE_INVENTORY_MAX_AGE_MS) || device.status === "offline") throw new HTTPException(409, { message: "Mobile device is offline. Refresh its inventory or verify its provider." });
  if (!device.platformVersion) throw new HTTPException(400, { message: "Record the device platform version before dispatching." });
  const capabilities = mobileCapabilitiesSchema.parse(parseObject(device.capabilities));
  if (!capabilities[input.mode]) throw new HTTPException(400, { message: `Device does not support ${input.mode} execution.` });
  if (device.driver === "playwright-android" && (device.platform !== "android" || input.mode !== "web")) throw new HTTPException(400, { message: "Playwright Android supports Android web execution only." });
  const cloud = device.kind === "cloud";
  if (cloud && (!device.provider || !device.provider.enabled || device.provider.provider === "appium")) throw new HTTPException(409, { message: "Cloud device requires an enabled cloud provider." });
  if (!cloud && (!device.privateLocation || !device.privateLocation.active || device.privateLocation.status !== "online" || !device.privateLocation.lastSeenAt || device.privateLocation.lastSeenAt.getTime() < now.getTime() - MOBILE_INVENTORY_MAX_AGE_MS)) throw new HTTPException(409, { message: "Device connector is offline." });
  if (device.driver === "appium" && (!device.provider?.enabled || device.provider.workspaceId !== workspaceId || (!cloud && device.provider.privateLocationId !== device.privateLocationId))) throw new HTTPException(409, { message: "Device requires an enabled provider at its connector location." });
  if (input.mode === "web" && !capabilities.browsers.includes(device.browserName as "Chrome" | "Safari")) throw new HTTPException(400, { message: "Device browser is not available." });
  const app = input.appBuildId ? await tx.mobileAppBuild.findFirst({ where: { id: input.appBuildId, workspaceId } }) : null;
  if (input.appBuildId && !app) throw new HTTPException(404, { message: "Mobile app build not found." });
  if (app && app.platform !== device.platform) throw new HTTPException(400, { message: "App build platform does not match the device." });
  if (input.mode === "native" && !app) throw new HTTPException(400, { message: "Native execution requires an app build or registered app reference." });
  if (app?.fileName && device.platform === "ios" && (device.kind === "simulator" ? !/\.zip$/i.test(app.fileName) : !/\.ipa$/i.test(app.fileName))) throw new HTTPException(400, { message: "iOS simulators require a simulator ZIP; physical and cloud iOS devices require an IPA." });
  if (cloud && app && !app.storagePath && !app.remoteRef) throw new HTTPException(400, { message: "Cloud native runs require an uploaded build or provider app reference." });
  if (input.mode === "web" && app) throw new HTTPException(400, { message: "Web execution cannot select a native app build." });
  if (app?.remoteRef && device.provider?.provider === "browserstack" && !app.remoteRef.startsWith("bs://")) throw new HTTPException(400, { message: "BrowserStack requires a bs:// app reference." });
  if (app?.remoteRef && device.provider?.provider === "saucelabs" && !app.remoteRef.startsWith("storage:")) throw new HTTPException(400, { message: "Sauce Labs requires a storage: app reference." });
  if (app?.remoteRef && !cloud) throw new HTTPException(400, { message: "Private devices require a local app build or preinstalled app identifier." });
  const options = mobileOptionsSchema.parse(input.options || {});
  const connectionConfig = device.provider ? mobileProviderConfigSchema.parse(parseObject(device.provider.config)) : undefined;
  const cohortContent = { platform: device.platform, platformVersion: device.platformVersion, kind: device.kind, driver: device.driver, deviceName: device.name, udid: device.udid, deviceId: device.id, mode: input.mode, browserName: input.mode === "web" ? device.browserName : undefined, options, appPackage: app?.appPackage, bundleId: app?.bundleId };
  const cohortKey = `mobile:${createHash("sha256").update(JSON.stringify(cohortContent)).digest("hex").slice(0, 24)}`;
  const target: FrozenMobileTarget = { schemaVersion: 1, deviceId: device.id, deviceKind: device.kind as FrozenMobileTarget["deviceKind"], platform: device.platform as FrozenMobileTarget["platform"], platformVersion: device.platformVersion || "unknown", driver: device.driver as FrozenMobileTarget["driver"], mode: input.mode, deviceName: device.name, ...(device.udid ? { udid: device.udid } : {}), ...(input.mode === "web" ? { browserName: device.browserName as "Chrome" | "Safari" } : {}), ...(device.providerId ? { providerId: device.providerId, connectionConfig } : {}), ...(app ? { appBuildId: app.id, app: { kind: app.storagePath ? "local" as const : "remote" as const, ...(app.fileName ? { fileName: app.fileName } : {}), ...(app.storagePath ? { downloadPath: "" } : {}), ...(app.checksum ? { checksum: app.checksum } : {}), ...(app.remoteRef ? { remoteRef: app.remoteRef } : {}), ...(app.appPackage ? { appPackage: app.appPackage } : {}), ...(app.bundleId ? { bundleId: app.bundleId } : {}) } } : {}), options, cohortKey };
  return { ...(cloud&&device.provider?.provider==="browserstack"?{browserCloudTarget:freezeBrowserStackMobileProvider(device.provider,device.id)}:{}), mobileTarget: JSON.stringify(target), mobileDeviceId: device.id, appBuildId: app?.id || null, executionMode: cloud ? "cloud" as const : "private" as const, privateLocationId: cloud ? null : device.privateLocationId, deviceProfileKey: cohortKey, deviceConfig: JSON.stringify(deviceConfigSchema.parse({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })) };
}

export function mobileLeaseWhere(runId: string, token: string, now = new Date()): Prisma.MobileDeviceWhereInput { return { leaseRunId: runId, leaseToken: token, leaseExpiresAt: { gt: now }, enabled: true, status: "busy" }; }
export async function acquireMobileRunLease(tx: Prisma.TransactionClient, runId: string) {
  const run = await tx.run.findUnique({ where: { id: runId } });
  if (!run?.mobileDeviceId || !run.mobileTarget || !["pending", "running"].includes(run.status) || run.qualityFinalizedAt) throw new HTTPException(409, { message: "Run cannot acquire a mobile device." });
  const target = JSON.parse(run.mobileTarget) as FrozenMobileTarget;
  const device = await tx.mobileDevice.findFirst({ where: { id: run.mobileDeviceId, workspaceId: run.workspaceId }, include: { provider: true } });
  if (!device || device.platform !== target.platform || device.driver !== target.driver || device.kind !== target.deviceKind || (device.udid || undefined) !== target.udid || (device.providerId || undefined) !== target.providerId || (device.platformVersion || "unknown") !== target.platformVersion || device.privateLocationId !== run.privateLocationId) throw new MobileTargetChangedError();
  if (device.providerId && !device.provider?.enabled) throw new MobileTargetChangedError();
  const now = new Date(); const token = randomUUID(); const expiresAt = new Date(now.getTime() + MOBILE_LEASE_MS);
  const reserved = await tx.mobileDevice.updateMany({ where: { id: run.mobileDeviceId, workspaceId: run.workspaceId, enabled: true, status: { in: ["available", "busy"] }, AND: [{ OR: [{ kind: "cloud", lastSeenAt: { not: null } }, { lastSeenAt: { gt: new Date(now.getTime() - MOBILE_INVENTORY_MAX_AGE_MS) } }] }, { leaseToken: null }] }, data: { leaseToken: token, leaseRunId: runId, leaseExpiresAt: expiresAt, status: "busy" } });
  if (reserved.count !== 1) throw new HTTPException(409, { message: "Mobile device is busy or offline." });
  await tx.deviceSession.updateMany({ where: { deviceId: run.mobileDeviceId, status: "active", expiresAt: { lte: now } }, data: { status: "expired", endedAt: now } });
  await tx.deviceSession.create({ data: { workspaceId: run.workspaceId, deviceId: run.mobileDeviceId, runId, userId: run.userId, token, expiresAt, kind: "run" } });
  await tx.run.update({ where: { id: runId }, data: { deviceSessionToken: token } });
  return { token, expiresAt };
}
export async function renewMobileRunLease(tx: Prisma.TransactionClient, runId: string, token: string): Promise<boolean> {
  const now = new Date(); const expiresAt = new Date(now.getTime() + MOBILE_LEASE_MS);
  const run = await tx.run.findFirst({ where: { id: runId, deviceSessionToken: token, qualityFinalizedAt: null } });
  if (!run) return false;
  const active = await tx.deviceSession.findFirst({ where: { runId, token, status: "active", expiresAt: { gt: now } } });
  if (!active) return false;
  const device = await tx.mobileDevice.updateMany({ where: { id: active.deviceId, ...mobileLeaseWhere(runId, token, now) }, data: { leaseExpiresAt: expiresAt } });
  if (!device.count) return false;
  await tx.deviceSession.update({ where: { id: active.id }, data: { expiresAt } });
  return true;
}
export async function releaseMobileRunLease(tx: Prisma.TransactionClient, runId: string, token: string, status: "released" | "expired" = "released"): Promise<boolean> {
  const now = new Date();
  const device = await tx.mobileDevice.findFirst({ where: { leaseRunId: runId, leaseToken: token, ...(status === "released" ? { leaseExpiresAt: { gt: now } } : {}) } });
  if (!device) return false;
  const fresh = !!device.lastSeenAt && (device.kind === "cloud" || device.lastSeenAt.getTime() > now.getTime() - MOBILE_INVENTORY_MAX_AGE_MS);
  const changed = await tx.mobileDevice.updateMany({ where: { id: device.id, leaseRunId: runId, leaseToken: token }, data: { leaseToken: null, leaseRunId: null, leaseExpiresAt: null, status: device.enabled && fresh ? "available" : "offline" } });
  if (!changed.count) return false;
  await tx.deviceSession.updateMany({ where: { runId, token, status: "active" }, data: { status, endedAt: now } });
  await tx.run.updateMany({ where: { id: runId, deviceSessionToken: token }, data: { deviceSessionToken: null } });
  return true;
}
export async function reserveMobileDevice(tx: Prisma.TransactionClient, workspaceId: string, deviceId: string, userId: string, durationMinutes: number) {
  const now = new Date(); const token = randomUUID(); const expiresAt = new Date(now.getTime() + durationMinutes * 60_000);
  const changed = await tx.mobileDevice.updateMany({ where: { id: deviceId, workspaceId, enabled: true, status: { in: ["available", "busy"] }, AND: [{ OR: [{ kind: "cloud", lastSeenAt: { not: null } }, { lastSeenAt: { gt: new Date(now.getTime() - MOBILE_INVENTORY_MAX_AGE_MS) } }] }, { leaseToken: null }] }, data: { leaseToken: token, leaseRunId: null, leaseExpiresAt: expiresAt, status: "busy" } });
  if (!changed.count) throw new HTTPException(409, { message: "Mobile device is busy or offline." });
  await tx.deviceSession.updateMany({ where: { deviceId, status: "active", expiresAt: { lte: now } }, data: { status: "expired", endedAt: now } });
  return tx.deviceSession.create({ data: { workspaceId, deviceId, userId, token, kind: "reservation", expiresAt } });
}
export async function expireMobileLeases(client: PrismaClient = prisma, now = new Date(), workspaceId?: string): Promise<number> {
  const expired = await client.deviceSession.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), status: "active", expiresAt: { lte: now } }, take: 100 });
  const finalized: string[] = [];
  for (const session of expired) {
    await client.$transaction(async (tx) => {
      const changed = await tx.deviceSession.updateMany({ where: { id: session.id, status: "active", expiresAt: { lte: now } }, data: { status: "expired", endedAt: now, metadata: JSON.stringify({ reason: session.kind === "run" || session.kind === "studio" ? "Worker lease lost. Device disabled until an administrator cleans up the abandoned session, re-enables and refreshes inventory." : "Reservation expired." }) } });
      if (!changed.count) return;
      // Lost sessions never replay physical actions. A fresh inventory report is
      // required before a disconnected physical device becomes schedulable again.
      await tx.mobileDevice.updateMany({ where: { id: session.deviceId, leaseToken: session.token, leaseExpiresAt: { lte: now } }, data: { leaseToken: null, leaseRunId: null, leaseExpiresAt: null, status: session.kind === "run" || session.kind === "studio" ? "offline" : "available", ...(session.kind === "run" || session.kind === "studio" ? { lastSeenAt: null, enabled: false } : {}) } });
      if (session.kind === "studio") {
        await tx.deviceSession.update({ where: { id: session.id }, data: { studioState: JSON.stringify({ ...parseObject(session.studioState), snapshot: undefined, phase: "error", cleanupRequired: true, error: "Studio device lease expired. Confirm driver cleanup before re-enabling this device." }) } });
        await tx.studioCommand.updateMany({ where: { sessionId: session.id, status: { in: ["pending", "claimed"] } }, data: { status: "failed", error: "Studio lease expired; commands were not replayed.", completedAt: now } });
      }
      if (session.runId) {
        const result = await tx.run.updateMany({ where: { id: session.runId, deviceSessionToken: session.token, qualityFinalizedAt: null }, data: { status: "error", finishedAt: now, qualityFinalizedAt: now, deviceSessionToken: null, workerClaimToken: null, workerClaimedAt: null, workerHeartbeatAt: null, workerLeaseExpiresAt: null, metrics: JSON.stringify({ executionError: "Mobile device lease expired; device actions were not replayed." }) } });
        if (result.count) {
          await attachFailure(tx, session.runId);
          finalized.push(session.runId);
        }
        // Worker recovery may already have finalized the run. Clear only this
        // expired generation's token without changing that terminal verdict.
        await tx.run.updateMany({ where: { id: session.runId, deviceSessionToken: session.token }, data: { deviceSessionToken: null } });
      }
    });
  }
  // Stale inventories cannot keep devices online indefinitely.
  await client.mobileDevice.updateMany({ where: { ...(workspaceId ? { workspaceId } : {}), kind: { not: "cloud" }, leaseToken: null, lastSeenAt: { lte: new Date(now.getTime() - MOBILE_INVENTORY_MAX_AGE_MS) } }, data: { status: "offline" } });
  if (finalized.length) { const { emitRunCompleted } = await import("./events/hooks"); await Promise.all(finalized.map((runId) => emitRunCompleted(runId))); }
  return expired.length;
}
