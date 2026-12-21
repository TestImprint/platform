import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonWithSchema } from "../validation";
import { encryptSecret } from "../secret-crypto";
import { mobileCredentialsSchema, normalizeMobileProviderConfig, verifyMobileProvider } from "../mobile-providers";
import { MOBILE_APP_MAX_BYTES, mobileAppStore, mobileCapabilitiesSchema, publicMobileApp, publicMobileDevice, publicMobileProvider, publicMobileSession, reserveMobileDevice } from "../device-lab";

export const deviceLabRoutes = new Hono<AppEnv>();
deviceLabRoutes.onError((error, c) => { if (error instanceof z.ZodError) return c.json({ error: error.issues[0]?.message || "Invalid mobile configuration." }, 400); throw error; });
deviceLabRoutes.use("*", requireAuth);
const setup = requireWorkspacePermission("integrations:manage");
const name = z.string().trim().min(1).max(150);
const optionalId = z.string().min(1).max(200).nullable().optional();
const deviceSchema = z.object({ name, platform: z.enum(["android", "ios"]), kind: z.enum(["physical", "emulator", "simulator", "cloud"]), driver: z.enum(["playwright-android", "appium"]), privateLocationId: optionalId, providerId: optionalId, udid: z.string().trim().min(1).max(200).nullable().optional(), platformVersion: z.string().trim().min(1).max(100).optional(), browserName: z.enum(["Chrome", "Safari"]).optional(), capabilities: mobileCapabilitiesSchema, enabled: z.boolean().optional() }).strict();
const providerSchema = z.object({ name, provider: z.enum(["appium", "browserstack", "saucelabs"]), privateLocationId: optionalId, config: z.record(z.string(), z.unknown()), credentials: mobileCredentialsSchema.optional(), enabled: z.boolean().optional() }).strict();
const appSchema = z.object({ name, platform: z.enum(["android", "ios"]), remoteRef: z.string().max(1000).regex(/^(bs:\/\/[A-Za-z0-9._-]+|storage:[A-Za-z0-9._=-]+)$/).optional(), appPackage: z.string().trim().min(1).max(300).regex(/^[A-Za-z0-9_.-]+$/).optional(), bundleId: z.string().trim().min(1).max(300).regex(/^[A-Za-z0-9_.-]+$/).optional() }).strict();
// During a device edit these reads must share the transaction that owns
// the lease check. A second client query would wait for that same connection.
type DeviceLookup = Pick<typeof prisma, "privateLocation" | "mobileProvider">;
async function validateLocation(workspaceId: string, id?: string | null, db: DeviceLookup = prisma) { if (id && !await db.privateLocation.findFirst({ where: { id, workspaceId, active: true } })) throw new HTTPException(404, { message: "Private location not found." }); }
async function validateDevice(workspaceId: string, input: z.infer<typeof deviceSchema>, db: DeviceLookup = prisma) {
  await validateLocation(workspaceId, input.privateLocationId, db);
  const provider = input.providerId ? await db.mobileProvider.findFirst({ where: { id: input.providerId, workspaceId } }) : null;
  if (input.providerId && !provider) throw new HTTPException(404, { message: "Mobile provider not found." });
  if (input.kind === "cloud") { if (!provider || provider.provider === "appium" || input.privateLocationId || input.driver !== "appium") throw new HTTPException(400, { message: "Cloud devices require a cloud Appium provider and no private location." }); }
  else { if (!input.privateLocationId || !input.udid) throw new HTTPException(400, { message: "Private devices require a location and UDID." }); if (provider && (provider.provider !== "appium" || provider.privateLocationId !== input.privateLocationId)) throw new HTTPException(400, { message: "Appium provider must belong to the same private location." }); }
  if (input.driver === "playwright-android" && (input.platform !== "android" || input.kind === "cloud" || input.capabilities.native)) throw new HTTPException(400, { message: "Playwright Android devices support Android web execution only." });
  if (input.kind === "simulator" && input.platform !== "ios" || input.kind === "emulator" && input.platform !== "android") throw new HTTPException(400, { message: "Device kind does not match its platform." });
  const browserName = input.browserName || (input.platform === "ios" ? "Safari" : "Chrome");
  if (browserName !== (input.platform === "ios" ? "Safari" : "Chrome")) throw new HTTPException(400, { message: "Browser does not match the mobile platform." });
  return browserName;
}
function conflict(error: unknown): never { if (error && typeof error === "object" && "code" in error && error.code === "P2002") throw new HTTPException(409, { message: "A device with this UDID already exists at this location." }); throw error; }
deviceLabRoutes.get("/devices", async (c) => c.json({ devices: (await prisma.mobileDevice.findMany({ where: { workspaceId: c.get("workspaceId") }, orderBy: { name: "asc" } })).map((d) => publicMobileDevice(d)) }));
deviceLabRoutes.post("/devices", setup, async (c) => {
  const body = await readJsonWithSchema(c, deviceSchema); const workspaceId = c.get("workspaceId"); const browserName = await validateDevice(workspaceId, body);
  const cloudReady = body.kind === "cloud" && body.enabled !== false && !!await prisma.mobileProvider.findFirst({ where: { id: body.providerId || "", workspaceId, enabled: true } });
  try { const device = await prisma.mobileDevice.create({ data: { ...body, workspaceId, browserName, capabilities: JSON.stringify(body.capabilities), status: cloudReady ? "available" : "offline", lastSeenAt: cloudReady ? new Date() : null } }); return c.json({ device: publicMobileDevice(device) }, 201); } catch (error) { return conflict(error); }
});
deviceLabRoutes.patch("/devices/:id", setup, async (c) => {
  const body = await readJsonWithSchema(c, deviceSchema.partial()); const workspaceId = c.get("workspaceId"); const id = c.req.param("id");
  const result = await prisma.$transaction(async (tx) => {
    const old = await tx.mobileDevice.findFirst({ where: { id, workspaceId } }); if (!old) throw new HTTPException(404, { message: "Mobile device not found." });
    if (old.leaseToken) throw new HTTPException(409, { message: "Release the device session before editing its configuration." });
    const merged = deviceSchema.parse({ ...body, capabilities: body.capabilities || JSON.parse(old.capabilities), platformVersion: body.platformVersion ?? old.platformVersion ?? undefined, privateLocationId: body.privateLocationId === undefined ? old.privateLocationId : body.privateLocationId, providerId: body.providerId === undefined ? old.providerId : body.providerId, udid: body.udid === undefined ? old.udid : body.udid, name: body.name || old.name, platform: body.platform || old.platform, kind: body.kind || old.kind, driver: body.driver || old.driver, browserName: body.browserName || old.browserName, enabled: body.enabled ?? old.enabled });
    const browserName = await validateDevice(workspaceId, merged, tx);
    const cloudReady = merged.kind === "cloud" && merged.enabled !== false && !!await tx.mobileProvider.findFirst({ where: { id: merged.providerId || "", workspaceId, enabled: true } });
    return tx.mobileDevice.update({ where: { id }, data: { ...body, browserName, capabilities: body.capabilities ? JSON.stringify(body.capabilities) : old.capabilities, status: cloudReady ? "available" : "offline", lastSeenAt: cloudReady ? new Date() : null } });
  }).catch(conflict);
  return c.json({ device: publicMobileDevice(result) });
});
deviceLabRoutes.delete("/devices/:id", setup, async (c) => {
  await prisma.$transaction(async (tx) => { const device = await tx.mobileDevice.findFirst({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") } }); if (!device) throw new HTTPException(404, { message: "Mobile device not found." }); if (device.leaseToken) throw new HTTPException(409, { message: "Release the device session before deleting it." }); if (await tx.run.count({ where: { mobileDeviceId: device.id, status: { in: ["pending", "running"] } } })) throw new HTTPException(409, { message: "Device is referenced by queued or running work." }); await tx.mobileDevice.delete({ where: { id: device.id } }); }); return c.body(null, 204);
});
deviceLabRoutes.get("/providers", async (c) => c.json({ providers: (await prisma.mobileProvider.findMany({ where: { workspaceId: c.get("workspaceId") }, orderBy: { name: "asc" } })).map(publicMobileProvider) }));
deviceLabRoutes.post("/providers", setup, async (c) => {
  const body = await readJsonWithSchema(c, providerSchema); const workspaceId = c.get("workspaceId"); await validateLocation(workspaceId, body.privateLocationId);
  if (body.provider === "appium" && !body.privateLocationId || body.provider !== "appium" && body.privateLocationId) throw new HTTPException(400, { message: "Appium requires a private location; cloud providers do not use one." });
  const config = normalizeMobileProviderConfig(body.provider, body.config);
  const provider = await prisma.mobileProvider.create({ data: { workspaceId, name: body.name, provider: body.provider, privateLocationId: body.privateLocationId, config: JSON.stringify(config), ...(body.credentials ? { encryptedCredentials: encryptSecret(JSON.stringify(body.credentials)) } : {}), enabled: body.provider === "appium" && !!body.enabled } });
  return c.json({ provider: publicMobileProvider(provider) }, 201);
});
deviceLabRoutes.patch("/providers/:id", setup, async (c) => {
  const body = await readJsonWithSchema(c, providerSchema.partial()); const workspaceId = c.get("workspaceId");
  const provider = await prisma.$transaction(async (tx) => {
    const old = await tx.mobileProvider.findFirst({ where: { id: c.req.param("id"), workspaceId } }); if (!old) throw new HTTPException(404, { message: "Mobile provider not found." });
    if (await tx.mobileDevice.count({ where: { providerId: old.id, leaseToken: { not: null } } })) throw new HTTPException(409, { message: "Release provider device sessions before editing." });
    if (body.provider && body.provider !== old.provider || body.privateLocationId !== undefined && body.privateLocationId !== old.privateLocationId) throw new HTTPException(400, { message: "Provider type and location are immutable; create another provider." });
    const config = normalizeMobileProviderConfig(old.provider, body.config || JSON.parse(old.config));
    const changed = !!body.credentials || !!body.config;
    const result = await tx.mobileProvider.update({ where: { id: old.id }, data: { ...(body.name ? { name: body.name } : {}), config: JSON.stringify(config), ...(body.credentials ? { encryptedCredentials: encryptSecret(JSON.stringify(body.credentials)) } : {}), enabled: old.provider !== "appium" && (changed || body.enabled === true && !old.enabled) ? false : body.enabled ?? old.enabled } });
    if (!result.enabled || changed) await tx.mobileDevice.updateMany({ where: { providerId: old.id }, data: { status: "offline", lastSeenAt: null } });
    return result;
  }); return c.json({ provider: publicMobileProvider(provider) });
});
deviceLabRoutes.delete("/providers/:id", setup, async (c) => {
  await prisma.$transaction(async (tx) => { const provider = await tx.mobileProvider.findFirst({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") } }); if (!provider) throw new HTTPException(404, { message: "Mobile provider not found." }); if (await tx.mobileDevice.count({ where: { providerId: provider.id } })) throw new HTTPException(409, { message: "Remove this provider's device registrations before deleting it." }); await tx.mobileProvider.delete({ where: { id: provider.id } }); }); return c.body(null, 204);
});
deviceLabRoutes.post("/providers/:id/verify", setup, async (c) => {
  const provider = await prisma.mobileProvider.findFirst({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") } }); if (!provider) throw new HTTPException(404, { message: "Mobile provider not found." });
  const result = await verifyMobileProvider(provider);
  if (result.ok) await prisma.$transaction(async (tx) => { const changed = await tx.mobileProvider.updateMany({ where: { id: provider.id, updatedAt: provider.updatedAt }, data: { enabled: true } }); if (changed.count && result.verified) await tx.mobileDevice.updateMany({ where: { providerId: provider.id, kind: "cloud", leaseToken: null }, data: { status: "available", lastSeenAt: new Date() } }); });
  return c.json(result);
});
deviceLabRoutes.get("/apps", async (c) => c.json({ apps: (await prisma.mobileAppBuild.findMany({ where: { workspaceId: c.get("workspaceId") }, orderBy: { createdAt: "desc" } })).map(publicMobileApp) }));
deviceLabRoutes.post("/apps", setup, async (c) => {
  let body: z.infer<typeof appSchema>; let file: File | undefined;
  if (c.req.header("Content-Type")?.startsWith("multipart/form-data")) {
    const form = await c.req.formData(); const raw: Record<string, unknown> = {};
    for (const key of ["name", "platform", "remoteRef", "appPackage", "bundleId"]) { const value = form.get(key); if (typeof value === "string" && value) raw[key] = value; }
    body = appSchema.parse(raw); const value = form.get("file"); if (value && typeof value !== "string") file = value;
  } else body = await readJsonWithSchema(c, appSchema);
  if (file && body.remoteRef) throw new HTTPException(400, { message: "Choose a file or remote app reference." });
  if (!file && !body.remoteRef && !(body.platform === "android" ? body.appPackage : body.bundleId)) throw new HTTPException(400, { message: "Provide an app file, remote reference, or matching preinstalled app identifier." });
  const workspaceId = c.get("workspaceId"); const id = randomUUID(); let stored: { reference: string; checksum: string; byteSize: number } | undefined; let fileName: string | undefined;
  if (file) {
    if (!file.size || file.size > MOBILE_APP_MAX_BYTES) throw new HTTPException(413, { message: "App files must be between 1 byte and 200MB." });
    fileName = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-200);
    if (!(body.platform === "android" ? /\.apk$/i : /\.(ipa|zip)$/i).test(fileName)) throw new HTTPException(400, { message: "Use an APK for Android, or IPA/ZIP for iOS." });
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new HTTPException(400, { message: "App files must be ZIP-based APK, IPA or simulator ZIP archives." });
    stored = await mobileAppStore().put(`${workspaceId}/${id}/${fileName}`, bytes);
  }
  try { const app = await prisma.mobileAppBuild.create({ data: { id, ...body, workspaceId, userId: c.get("userId"), ...(stored ? { fileName, storagePath: stored.reference, checksum: stored.checksum, byteSize: stored.byteSize } : {}) } }); return c.json({ app: publicMobileApp(app) }, 201); }
  catch (error) { if (stored) await mobileAppStore().delete(stored.reference); throw error; }
});
deviceLabRoutes.delete("/apps/:id", setup, async (c) => {
  const app = await prisma.$transaction(async (tx) => { const found = await tx.mobileAppBuild.findFirst({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") } }); if (!found) throw new HTTPException(404, { message: "App build not found." }); if (await tx.run.count({ where: { appBuildId: found.id } })) throw new HTTPException(409, { message: "App builds referenced by run history must be retained." }); await tx.mobileAppBuild.delete({ where: { id: found.id } }); return found; });
  if (app.storagePath) await mobileAppStore().delete(app.storagePath); return c.body(null, 204);
});
deviceLabRoutes.get("/sessions", async (c) => c.json({ sessions: (await prisma.deviceSession.findMany({ where: { workspaceId: c.get("workspaceId") }, orderBy: { startedAt: "desc" }, take: 200 })).map(publicMobileSession) }));
deviceLabRoutes.post("/sessions", requireWorkspacePermission("runs:execute"), async (c) => {
  const body = await readJsonWithSchema(c, z.object({ deviceId: z.string().min(1), durationMinutes: z.number().int().min(1).max(60).default(15) }).strict());
  const session = await prisma.$transaction((tx) => reserveMobileDevice(tx, c.get("workspaceId"), body.deviceId, c.get("userId"), body.durationMinutes)); return c.json({ session: publicMobileSession(session) }, 201);
});
deviceLabRoutes.delete("/sessions/:id", requireWorkspacePermission("runs:execute"), async (c) => {
  await prisma.$transaction(async (tx) => {
    const session = await tx.deviceSession.findFirst({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") } }); if (!session) throw new HTTPException(404, { message: "Device session not found." });
    if (session.kind !== "reservation") throw new HTTPException(409, { message: "Run sessions are released by their worker." });
    if (session.userId !== c.get("userId") && !["owner", "admin"].includes(c.get("workspaceRole"))) throw new HTTPException(403, { message: "Only its owner or an administrator can release this reservation." });
    const now = new Date(); await tx.deviceSession.updateMany({ where: { id: session.id, status: "active" }, data: { status: "released", endedAt: now } });
    const device = await tx.mobileDevice.findFirst({ where: { id: session.deviceId, leaseToken: session.token } });
    if (device) await tx.mobileDevice.updateMany({ where: { id: device.id, leaseToken: session.token }, data: { leaseToken: null, leaseRunId: null, leaseExpiresAt: null, status: device.enabled && device.lastSeenAt && (device.kind === "cloud" || device.lastSeenAt.getTime() > now.getTime() - 120000) ? "available" : "offline" } });
  }); return c.body(null, 204);
});
