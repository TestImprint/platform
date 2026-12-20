import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { mockMethods, type Mock } from "../../lib/automation-studio";
import { requireWorkspacePermission } from "../authorization";
import { compareRuns, dependencies, listFlows, listRuns } from "../automation-studio/analysis";
import { reviewSnapshot, snapshotSchema } from "../automation-studio/snapshot";
import { prisma } from "../db";
import { LocalSyncError } from "../integrations/local-sync";
import { getLabRecord } from "../lab-records";
import { requireAuth, type AppEnv } from "../middleware";
import { decryptSecret, encryptSecret } from "../secret-crypto";
import { deliverLocalServiceMessage, diffServiceContracts, SERVICE_KINDS, waitForInboxMessage } from "../testing-services";
import { readJsonWithSchema } from "../validation";

export const automationStudioRoutes = new Hono<AppEnv>();
const routes = automationStudioRoutes;
const edit = requireWorkspacePermission("flows:write");
const operate = requireWorkspacePermission("runs:execute");
const sync = requireWorkspacePermission("cases:write", "suites:write");
routes.use("*", requireAuth);
routes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});
routes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof LocalSyncError) return c.json({ error: error.message }, 400);
  if ("code" in error && error.code === "P2002") return c.json({ error: "Baseline changed. Refresh the preview." }, 409);
  console.error("[automation-studio]", error.name);
  return c.json({ error: "Unable to complete the automation request." }, 500);
});

routes.post("/repositories/preview", sync, async c => {
  const input = await readJsonWithSchema(c, snapshotSchema);
  return c.json(await reviewSnapshot(c.get("workspaceId"), input));
});
routes.post("/repositories/accept", sync, async c => {
  const { revision, ...input } = await readJsonWithSchema(c, snapshotSchema.extend({ revision: z.string().regex(/^[a-f0-9]{64}$/) }));
  const review = await reviewSnapshot(c.get("workspaceId"), input, { revision, userId: c.get("userId") });
  return c.json({ version: review.version + 1 });
});

const document = z.record(z.string(), z.unknown());
routes.post("/contracts/compare", async c => {
  const input = await readJsonWithSchema(c, z.object({ before: document, after: document }).strict());
  try { return c.json(diffServiceContracts(input.before, input.after)); }
  catch (error) {
    if (error instanceof HTTPException) throw error;
    throw new HTTPException(400, { message: "Check schema nesting and local references in both OpenAPI documents." });
  }
});

const testMessage = z.object({
  inboxId: z.string().min(1).max(128), channel: z.enum(["email", "sms"]),
  text: z.string().trim().min(1).max(8192), kind: z.enum(["otp", "url"]), expected: z.string().trim().min(1).max(2048),
}).strict();
routes.post("/messages/check", operate, async c => {
  const workspaceId = c.get("workspaceId");
  const { inboxId, channel, text, kind, expected } = await readJsonWithSchema(c, testMessage);
  const inbox = await getLabRecord(workspaceId, SERVICE_KINDS.inbox, inboxId);
  if (JSON.parse(inbox.data).runId) throw new HTTPException(403, { message: "Use a test inbox without a run binding." });
  if (kind === "otp" && !/^\d{6}$/.test(expected)) throw new HTTPException(400, { message: "Use a six-digit test code." });
  if (kind === "url") {
    let url;
    try { url = new URL(expected); } catch { /* checked below */ }
    if (!url || url.protocol !== "https:" || url.username || url.password || !url.hostname.endsWith(".test")) {
      throw new HTTPException(400, { message: "Use an HTTPS test link on a .test domain without credentials." });
    }
  }
  // Correlate only our own delivery. The suffix cannot contain six digits.
  const marker = "studio-" + randomUUID().replace(/(\d)/g, "$1_");
  const delivery = await deliverLocalServiceMessage(workspaceId, inboxId, { channel, text: text + "\n" + marker });
  try {
    const result = await waitForInboxMessage(workspaceId, inboxId, {
      channel, timeoutMs: 0, contains: marker, extract: { kind },
    });
    return c.json({ matched: result.messageId === delivery.id && result.value === expected, found: result.messageId === delivery.id });
  } catch (error) {
    if (error instanceof HTTPException && error.status === 408) return c.json({ matched: false, found: false });
    throw error;
  }
});

const mockKind = "automation.mock";
const mockSchema = z.object({
  name: z.string().trim().min(1).max(100), method: z.enum(mockMethods),
  status: z.number().int().min(200).max(599).refine(n => n < 300 || n >= 400, "Redirects are unsupported."),
  delay: z.number().int().min(0).max(3000), body: z.string().max(16384),
}).strict();
type SavedMock = Pick<Mock, "method" | "status" | "delay"> & { encrypted: string };
function describeMock(record: { id: string; name: string; data: string; expiresAt: Date | null }) {
  const { method, status, delay } = JSON.parse(record.data) as SavedMock;
  return { id: record.id, name: record.name, expiresAt: record.expiresAt, method, status, delay };
}
routes.get("/mocks", async c => {
  const records = await prisma.labRecord.findMany({
    where: { workspaceId: c.get("workspaceId"), kind: mockKind, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" },
  });
  return c.json(records.map(describeMock));
});
routes.post("/mocks", edit, async c => {
  const workspaceId = c.get("workspaceId");
  const { name, method, status, delay, body } = await readJsonWithSchema(c, mockSchema);
  const empty = status === 204 || status === 205;
  if (empty && body.trim()) throw new HTTPException(400, { message: "Use an empty body for 204 and 205 responses." });
  try { if (!empty) JSON.parse(body); }
  catch { throw new HTTPException(400, { message: "Enter a valid JSON response body." }); }
  const data: SavedMock = { method, status, delay, encrypted: encryptSecret(empty ? " " : body) };
  const where = { workspaceId, kind: mockKind };
  const record = await prisma.$transaction(async tx => {
    await tx.labRecord.deleteMany({ where: { ...where, expiresAt: { lte: new Date() } } });
    if (await tx.labRecord.count({ where }) >= 25) throw new HTTPException(409, { message: "Remove a mock before adding another. Limit 25 per workspace." });
    return tx.labRecord.create({ data: {
      ...where, name, data: JSON.stringify(data), status: "active", createdById: c.get("userId"),
      expiresAt: new Date(Date.now() + 86400000),
    } });
  });
  return c.json(describeMock(record), 201);
});
routes.delete("/mocks/:id", edit, async c => {
  const removed = await prisma.labRecord.deleteMany({ where: { workspaceId: c.get("workspaceId"), kind: mockKind, id: c.req.param("id") } });
  if (!removed.count) throw new HTTPException(404, { message: "Mock not found." });
  return c.json({ removed: true });
});

const waiting = new Map<string, number>();
routes.on([...mockMethods], "/reply/:id", operate, async c => {
  const workspaceId = c.get("workspaceId");
  const record = await getLabRecord(workspaceId, mockKind, c.req.param("id"));
  if (!record.expiresAt || record.expiresAt <= new Date()) throw new HTTPException(410, { message: "Mock expired." });
  const { method, status, delay, encrypted } = JSON.parse(record.data) as SavedMock;
  if (method !== c.req.method) throw new HTTPException(405, { message: "Method does not match this mock." });
  if (delay) {
    const count = waiting.get(workspaceId) ?? 0;
    if (count >= 10) throw new HTTPException(429, { message: "Too many delayed mock calls. Try again later." });
    waiting.set(workspaceId, count + 1);
    try { await new Promise(resolve => setTimeout(resolve, delay)); }
    finally {
      const left = (waiting.get(workspaceId) ?? 1) - 1;
      if (left) waiting.set(workspaceId, left);
      else waiting.delete(workspaceId);
    }
  }
  return new Response(status === 204 || status === 205 ? null : decryptSecret(encrypted), {
    status, headers: {
      "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store", "X-TestImprint-Mock": record.id,
    },
  });
});

routes.get("/runs", async c => c.json(await listRuns(c.get("workspaceId"))));
routes.get("/runs/:before/compare/:after", async c =>
  c.json(await compareRuns(c.get("workspaceId"), c.req.param("before"), c.req.param("after"))));
routes.get("/flows", async c => c.json(await listFlows(c.get("workspaceId"))));
routes.get("/flows/:id/dependencies", async c => c.json(await dependencies(c.get("workspaceId"), c.req.param("id"))));
