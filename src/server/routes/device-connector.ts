import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { prisma } from "../db";
import { requireConnector, type AppEnv } from "../middleware";
import { readJsonWithSchema } from "../validation";
import { MOBILE_FILE_MAX_BYTES, MOBILE_RUN_MAX_BYTES, mobileAppStore, mobileCapabilitiesSchema, mobileEvidenceStore, mobileLeaseWhere, publicMobileDevice, renewMobileRunLease } from "../device-lab";
import { loadEnvironmentContext } from "../../lib/runner/environment-context";
import { maskSecrets } from "../secret-crypto";
import type { Prisma } from "@prisma/client";
import { readExecutionDefinition } from "../definitions";
import type { FrozenMobileTarget } from "../../lib/mobile/types";
import { persistRunObservation } from "../run-observations";
import { evidenceTimeMetadata, type EvidenceAttachment } from "../../lib/snapshots";
import { decodeManagedValue, refreshRunDataLease } from "../managed-data";

export const deviceConnectorRoutes = new Hono<AppEnv>();
deviceConnectorRoutes.use("*", requireConnector);
const claimToken = z.string().min(16).max(200);
const discoveredSchema = z.object({ udid: z.string().trim().min(1).max(200), name: z.string().trim().min(1).max(150), platform: z.enum(["android", "ios"]), platformVersion: z.string().trim().min(1).max(100), kind: z.enum(["physical", "emulator", "simulator"]), driver: z.enum(["playwright-android", "appium"]), capabilities: mobileCapabilitiesSchema }).strict();
async function ownedRun(tx: Prisma.TransactionClient, runId: string, token: string, workspaceId: string, locationId: string) {
  const run = await tx.run.findFirst({ where: { id: runId, workspaceId, privateLocationId: locationId, executionMode: "private", status: "running", deviceSessionToken: token, qualityFinalizedAt: null } });
  if (!run?.mobileDeviceId || !await tx.mobileDevice.findFirst({ where: { id: run.mobileDeviceId, workspaceId, privateLocationId: locationId, ...mobileLeaseWhere(runId, token) } }) || !await tx.deviceSession.findFirst({ where: { runId, token, status: "active", expiresAt: { gt: new Date() } } })) throw new HTTPException(409, { message: "Mobile device lease was lost." });
  return run;
}
deviceConnectorRoutes.post("/inventory", async (c) => {
  const body = await readJsonWithSchema(c, z.object({ devices: z.array(discoveredSchema).max(200) }).strict());
  if (new Set(body.devices.map((d) => d.udid)).size !== body.devices.length) throw new HTTPException(400, { message: "Inventory contains duplicate UDIDs." });
  const workspaceId = c.get("connectorWorkspaceId"), privateLocationId = c.get("connectorLocationId"), now = new Date();
  const devices = await prisma.$transaction(async (tx) => {
    const location = await tx.privateLocation.findFirst({ where: { id: privateLocationId, workspaceId, active: true } }); if (!location) throw new HTTPException(403, { message: "Connector location is unavailable." });
    const providers = await tx.mobileProvider.findMany({ where: { workspaceId, privateLocationId, provider: "appium", enabled: true } });
    const results = [];
    for (const input of body.devices) {
      if (input.driver === "playwright-android" && (input.platform !== "android" || input.capabilities.native) || input.kind === "simulator" && input.platform !== "ios" || input.kind === "emulator" && input.platform !== "android") throw new HTTPException(400, { message: "Discovered device has incompatible platform or driver capabilities." });
      if (await tx.mobileDevice.findFirst({ where: { workspaceId, udid: input.udid, privateLocationId: { not: privateLocationId } } })) throw new HTTPException(409, { message: "A device UDID is already assigned to another location. Release and remove that registration before moving it." });
      const old = await tx.mobileDevice.findUnique({ where: { privateLocationId_udid: { privateLocationId, udid: input.udid } } });
      if (old && old.workspaceId !== workspaceId) throw new HTTPException(409, { message: "Device registration does not belong to this connector." });
      const leased = !!old?.leaseToken && !!old.leaseExpiresAt && old.leaseExpiresAt > now;
      if (leased && (old.platform !== input.platform || old.driver !== input.driver || old.kind !== input.kind || old.platformVersion !== input.platformVersion)) throw new HTTPException(409, { message: "An in-use device identity cannot change." });
      const providerId = old?.providerId || (input.driver === "appium" && providers.length === 1 ? providers[0].id : null);
      const values = { ...input, capabilities: JSON.stringify(input.capabilities), browserName: input.platform === "ios" ? "Safari" : "Chrome", providerId, lastSeenAt: now, status: leased ? "busy" : old?.enabled === false ? "offline" : "available" };
      results.push(old ? await tx.mobileDevice.update({ where: { id: old.id }, data: values }) : await tx.mobileDevice.create({ data: { ...values, workspaceId, privateLocationId } }));
    }
    // Missing hardware becomes unavailable immediately, even if its worker has
    // not noticed the disconnect yet. Its token remains fenced until expiry.
    await tx.mobileDevice.updateMany({ where: { workspaceId, privateLocationId, ...(body.devices.length ? { udid: { notIn: body.devices.map((d) => d.udid) } } : {}) }, data: { status: "offline", lastSeenAt: null } });
    await tx.privateLocation.update({ where: { id: privateLocationId }, data: { status: "online", lastSeenAt: now } });
    return results;
  });
  return c.json({ devices: devices.map((d) => publicMobileDevice(d)) });
});
deviceConnectorRoutes.post("/heartbeat", async (c) => {
  const body = await readJsonWithSchema(c, z.object({ runId: z.string().min(1), claimToken }).strict());
  const renewed = await prisma.$transaction(async (tx) => {
    await ownedRun(tx, body.runId, body.claimToken, c.get("connectorWorkspaceId"), c.get("connectorLocationId"));
    if (!await renewMobileRunLease(tx, body.runId, body.claimToken)) return false;
    const managed = await tx.runDataLease.findUnique({ where: { runId: body.runId } });
    return !managed || managed.status !== "active" || await refreshRunDataLease(tx, body.runId, managed.token);
  });
  if (!renewed) throw new HTTPException(409, { message: "Mobile device lease was lost." });
  return c.json({ ok: true, expiresAt: (await prisma.deviceSession.findUnique({ where: { token: body.claimToken }, select: { expiresAt: true } }))?.expiresAt });
});
const evidenceSchema = z.object({ claimToken, stepIndex: z.number().int().min(0).max(10000).optional(), stepId: z.string().max(300).optional(), category: z.enum(["screenshot", "video", "device-log", "page-source", "dom-snapshot", "execution-events"]), mimeType: z.string().max(100), fileName: z.string().min(1).max(200), data: z.string().min(1).max(Math.ceil(MOBILE_FILE_MAX_BYTES * 4 / 3) + 8), encoding: z.enum(["base64", "utf8"]), redacted: z.boolean().optional(), metadata: z.record(z.string(), z.unknown()).optional() }).strict();
deviceConnectorRoutes.post("/jobs/:runId/evidence", async (c) => {
  const body = await readJsonWithSchema(c, evidenceSchema); const runId = c.req.param("runId");
  const run = await prisma.$transaction((tx) => ownedRun(tx, runId, body.claimToken, c.get("connectorWorkspaceId"), c.get("connectorLocationId")));
  if (body.category === "dom-snapshot" || body.category === "execution-events") {
    if (body.mimeType !== "application/json" || body.encoding !== "utf8") throw new HTTPException(400, { message: "Structured captures require JSON and UTF-8." });
    const environment = await loadEnvironmentContext(prisma, run.environmentId, run.environmentSnapshot);
    const lease = await prisma.runDataLease.findUnique({ where: { runId } });
    if (lease) environment.secretValues.push(...decodeManagedValue<{ secretValues: string[] }>(lease.encryptedContext).secretValues);
    const { claimToken: _token, ...attachment } = body;
    const artifact = await persistRunObservation(runId, run.workspaceId, body.claimToken, attachment as EvidenceAttachment, environment.secretValues, (write) => prisma.$transaction(async (tx) => {
      await tx.run.updateMany({ where: { id: runId, deviceSessionToken: body.claimToken, status: "running", qualityFinalizedAt: null }, data: { deviceSessionToken: body.claimToken } });
      await ownedRun(tx, runId, body.claimToken, c.get("connectorWorkspaceId"), c.get("connectorLocationId"));
      return write(tx);
    }));
    return c.json({ artifact: { id: artifact.id, category: artifact.category, mimeType: artifact.mimeType, byteSize: artifact.byteSize, downloadPath: `/api/runs/${runId}/artifacts/${artifact.id}/download` } }, 201);
  }
  const steps = readExecutionDefinition(run.executionDefinition)?.steps;
  if (body.stepIndex !== undefined && (!steps || !steps[body.stepIndex] || body.stepId !== undefined && steps[body.stepIndex].id !== body.stepId) || body.stepId !== undefined && body.stepIndex === undefined && !steps?.some((step) => step.id === body.stepId)) throw new HTTPException(400, { message: "Evidence step does not match the frozen run definition." });
  const text = ["device-log", "page-source"].includes(body.category);
  if (text && !body.redacted) throw new HTTPException(400, { message: "Logs and page source must be redacted by the connector before upload." });
  const mimeTypes = { screenshot: ["image/png", "image/jpeg"], video: ["video/mp4", "video/webm"], "device-log": ["text/plain"], "page-source": ["text/plain", "application/xml", "text/xml"] };
  if (!mimeTypes[body.category].includes(body.mimeType)) throw new HTTPException(400, { message: "Evidence MIME type does not match its category." });
  if (!text && body.encoding !== "base64") throw new HTTPException(400, { message: "Binary evidence must be base64 encoded." });
  if (body.encoding === "base64" && (!/^[A-Za-z0-9+/]*={0,2}$/.test(body.data) || body.data.length % 4 !== 0)) throw new HTTPException(400, { message: "Evidence contains invalid base64." });
  let bytes = Buffer.from(body.data, body.encoding === "base64" ? "base64" : "utf8");
  if (!bytes.length || bytes.length > MOBILE_FILE_MAX_BYTES) throw new HTTPException(413, { message: "Evidence files are limited to 8MB." });
  if (text) { const environment = await loadEnvironmentContext(prisma, run.environmentId, run.environmentSnapshot); bytes = Buffer.from(maskSecrets(bytes.toString("utf8"), environment.secretValues)); }
  if (body.category === "screenshot" && !(body.mimeType === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : bytes[0] === 0xff && bytes[1] === 0xd8)) throw new HTTPException(400, { message: "Screenshot bytes do not match their MIME type." });
  const fileName = body.fileName.replace(/[^A-Za-z0-9._-]/g, "_"); const claimTokenHash = createHash("sha256").update(body.claimToken).digest("hex"); const hash = claimTokenHash.slice(0, 16); const checksum = createHash("sha256").update(bytes).digest("hex");
  const key = `${run.workspaceId}/${runId}/mobile/${hash}/${body.category}-${body.stepIndex ?? "run"}-${checksum.slice(0, 20)}-${randomUUID()}-${fileName}`;
  const stored = await mobileEvidenceStore().put(key, bytes, body.mimeType);
  try {
    const artifact = await prisma.$transaction(async (tx) => {
      // Lock this run before reading its total. Concurrent uploads must consume
      // the final bytes serially, and only the current owner may take the lock.
      const fenced = await tx.run.updateMany({ where: { id: runId, workspaceId: run.workspaceId, privateLocationId: c.get("connectorLocationId"), status: "running", deviceSessionToken: body.claimToken, qualityFinalizedAt: null }, data: { deviceSessionToken: body.claimToken } });
      if (!fenced.count) throw new HTTPException(409, { message: "Mobile device lease was lost." });
      await ownedRun(tx, runId, body.claimToken, c.get("connectorWorkspaceId"), c.get("connectorLocationId"));
      const used = await tx.artifact.aggregate({ where: { runId, workspaceId: run.workspaceId, category: { in: ["screenshot", "video", "device-log", "page-source"] } }, _sum: { byteSize: true } });
      if ((used._sum.byteSize || 0) + stored.byteSize > MOBILE_RUN_MAX_BYTES) throw new HTTPException(413, { message: "Mobile run evidence is limited to 40MB in total." });
      return tx.artifact.upsert({ where: { provider_key: { provider: stored.provider, key: stored.key } }, update: {}, create: { workspaceId: run.workspaceId, runId, provider: stored.provider, key: stored.key, category: body.category, mimeType: body.mimeType, byteSize: stored.byteSize, checksum: stored.checksum, metadata: JSON.stringify({ reference: stored.reference, claimTokenHash, fileName, stepIndex: body.stepIndex, stepId: body.stepId, redacted: text ? true : !!body.redacted, ...evidenceTimeMetadata(body.metadata) }), expiresAt: new Date(Date.now() + 90 * 86_400_000) } });
    }); return c.json({ artifact: { id: artifact.id, category: artifact.category, mimeType: artifact.mimeType, byteSize: artifact.byteSize, checksum: artifact.checksum, downloadPath: `/api/runs/${runId}/artifacts/${artifact.id}/download`, ...(body.category === "screenshot" ? { screenshotPath: stored.reference } : {}) } }, 201);
  } catch (error) { await mobileEvidenceStore().delete(stored.reference); throw error; }
});
deviceConnectorRoutes.get("/jobs/:runId/app", async (c) => {
  const token = c.req.header("X-Mobile-Claim-Token") || c.req.query("claimToken"); if (!token) throw new HTTPException(400, { message: "A claim token is required." });
  const run = await prisma.$transaction((tx) => ownedRun(tx, c.req.param("runId"), token, c.get("connectorWorkspaceId"), c.get("connectorLocationId")));
  const target = JSON.parse(run.mobileTarget || "{}") as FrozenMobileTarget;
  const app = run.appBuildId ? await prisma.mobileAppBuild.findFirst({ where: { id: run.appBuildId, workspaceId: run.workspaceId } }) : null;
  if (!app?.storagePath || target.app?.kind !== "local" || !app.storagePath.startsWith(`${run.workspaceId}/`)) throw new HTTPException(404, { message: "Local app build not found." });
  const bytes = await mobileAppStore().get(app.storagePath);
  if (bytes.length > 200 * 1024 * 1024 || !target.app.checksum || createHash("sha256").update(bytes).digest("hex") !== target.app.checksum) throw new HTTPException(409, { message: "App build integrity check failed." });
  await prisma.$transaction((tx) => ownedRun(tx, run.id, token, c.get("connectorWorkspaceId"), c.get("connectorLocationId")));
  return c.body(bytes, 200, { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${(app.fileName || "application").replace(/[^A-Za-z0-9._-]/g, "_")}"`, "Cache-Control": "no-store", "X-Content-SHA256": target.app.checksum });
});
