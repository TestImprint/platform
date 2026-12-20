import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import QRCode from "qrcode";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonWithSchema } from "../validation";
import { createLabRecord, getLabRecord, listLabRecords, updateLabRecord } from "../lab-records";
import { TEAM_KINDS, anchorSchema, versionSchema, addThreadComment, validateAnchor, publicTeamRecord, draftDefinitionSchema, createFlowDraft, editFlowDraft, draftValidationSchema, validateFlowDraft, reviewFlowDraft, publishFlowDraft, createCompanion, getCompanion, publicCompanion, recordCompanionStep, completeCompanion, manualEvidenceSchema, saveManualEvidence, readManualEvidence, charterSchema, validateMembers, requireCharter, addCharterEvent, promoteFinding, safeTarget, cleanTeamText, createReleasePack } from "../team-lab";

export const teamLabRoutes = new Hono<AppEnv>();
let activePdfExports = 0;
const write = requireWorkspacePermission("runs:review"), manage = requireWorkspacePermission("quality:manage");
const versionBody = z.object({ version: versionSchema }).strict();
const id = z.string().min(1).max(200);
export const companionAppOriginSchema = z.string().trim().min(1).max(2000).refine((value) => {
  try { const url = new URL(value); return /^https?:\/\/[^/?#]+\/?$/i.test(value) && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash; } catch { return false; }
}, "Use only TestImprint's HTTP(S) origin, such as http://192.168.1.20:5173, without credentials, a path, query, or fragment.").transform((value) => new URL(value).origin);
const admin = (role: string) => role === "owner" || role === "admin";
const eventDto = (event: { data: string }) => ({ ...event, data: JSON.parse(event.data) as Record<string, unknown> });
const readEvents = (workspaceId: string, recordId: string) => prisma.labEvent.findMany({ where: { workspaceId, recordId }, orderBy: { createdAt: "asc" }, take: 1000 });
teamLabRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: "The request is invalid. Check its fields and try again." }, 400);
  console.error("[team-lab] request failed", error instanceof Error ? error.name : "UnknownError");
  return c.json({ error: "The team lab request could not be completed." }, 500);
});

// These are capability endpoints: the signed token grants access only to its
// frozen manual case. All other Team Lab endpoints require workspace auth.
teamLabRoutes.get("/companion/:token", async (c) => {
  const { record } = await getCompanion(c.req.param("token"));
  c.header("Cache-Control", "no-store"); c.header("Referrer-Policy", "no-referrer");
  const evidence = (await readEvents(record.workspaceId, record.id)).filter((event) => event.kind === "evidence").map((event) => { const data = eventDto(event).data; return { id: event.id, fileName: data.fileName, byteSize: data.byteSize, stepIndex: data.stepIndex }; });
  return c.json({ session: publicCompanion(record), evidence });
});
teamLabRoutes.post("/companion/:token/steps", async (c) => {
  const body = await readJsonWithSchema(c, z.object({ version: versionSchema, stepIndex: z.number().int().min(0).max(1000), status: z.enum(["passed", "failed", "blocked", "skipped"]), notes: z.string().max(8000).default("") }).strict());
  return c.json({ session: publicCompanion(await recordCompanionStep(c.req.param("token"), body)) });
});
teamLabRoutes.post("/companion/:token/evidence", async (c) => {
  const input = await readJsonWithSchema(c, manualEvidenceSchema), { record } = await getCompanion(c.req.param("token"), true);
  return c.json(await saveManualEvidence(record, input, undefined, c.req.param("token")), 201);
});
teamLabRoutes.post("/companion/:token/complete", async (c) => {
  const body = await readJsonWithSchema(c, z.object({ version: versionSchema, notes: z.string().max(8000).default("") }).strict());
  return c.json({ session: publicCompanion(await completeCompanion(c.req.param("token"), body.version, body.notes)) });
});

teamLabRoutes.use("*", requireAuth);
teamLabRoutes.get("/options", async (c) => {
  const workspaceId = c.get("workspaceId");
  const [flows, cases, releases, members, environments, locations] = await Promise.all([
    prisma.flow.findMany({ where: { workspaceId }, select: { id: true, name: true }, take: 200, orderBy: { name: "asc" } }),
    prisma.testCase.findMany({ where: { workspaceId, status: { not: "archived" } }, select: { id: true, title: true }, take: 200, orderBy: { title: "asc" } }),
    prisma.release.findMany({ where: { workspaceId }, select: { id: true, name: true, status: true }, take: 200, orderBy: { createdAt: "desc" } }),
    prisma.workspaceMember.findMany({ where: { workspaceId }, select: { user: { select: { id: true, name: true, email: true } } }, take: 200 }),
    prisma.environment.findMany({ where: { workspaceId }, select: { id: true, name: true }, take: 100 }),
    prisma.privateLocation.findMany({ where: { workspaceId, active: true }, select: { id: true, name: true }, take: 100 }),
  ]);
  return c.json({ flows, cases, releases, members: members.map((member) => member.user), environments, locations, role: c.get("workspaceRole"), userId: c.get("userId") });
});
teamLabRoutes.get("/evidence/:eventId", async (c) => {
  const { artifact, bytes, fileName } = await readManualEvidence(c.get("workspaceId"), c.req.param("eventId"));
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": artifact.mimeType, "Content-Disposition": `inline; filename="${fileName.replace(/["\r\n]/g, "_")}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } });
});
for (const [path, kind] of Object.entries({ threads: TEAM_KINDS.thread, drafts: TEAM_KINDS.draft, companions: TEAM_KINDS.companion, charters: TEAM_KINDS.charter, packs: TEAM_KINDS.pack, "defect-drafts": TEAM_KINDS.defect })) {
  teamLabRoutes.get(`/${path}`, async (c) => c.json({ records: await Promise.all((await listLabRecords(c.get("workspaceId"), kind)).map(publicTeamRecord)) }));
  teamLabRoutes.get(`/${path}/:id`, async (c) => {
    const record = await getLabRecord(c.get("workspaceId"), kind, c.req.param("id"));
    return c.json({ record: await publicTeamRecord(record), events: (await readEvents(c.get("workspaceId"), record.id)).map(eventDto) });
  });
}

teamLabRoutes.post("/threads", write, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ name: z.string().trim().min(1).max(200), anchor: anchorSchema, body: z.string().trim().min(1).max(8000), mentionIds: z.array(id).max(20).default([]) }).strict());
  const workspaceId = c.get("workspaceId"), userId = c.get("userId");
  await validateAnchor(workspaceId, body.anchor); await validateMembers(workspaceId, body.mentionIds);
  const name = await cleanTeamText(workspaceId, body.name);
  const record = await createLabRecord({ workspaceId, createdById: userId, kind: TEAM_KINDS.thread, name, status: "open", data: { anchor: body.anchor } });
  await addThreadComment(workspaceId, userId, record.id, body);
  return c.json({ record: await publicTeamRecord(record) }, 201);
});
teamLabRoutes.post("/threads/:id/comments", write, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ body: z.string().trim().min(1).max(8000), mentionIds: z.array(id).max(20).default([]), replyTo: id.optional() }).strict());
  return c.json({ event: eventDto(await addThreadComment(c.get("workspaceId"), c.get("userId"), c.req.param("id"), body)) }, 201);
});
teamLabRoutes.patch("/threads/:id/state", write, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ version: versionSchema, status: z.enum(["open", "resolved"]) }).strict());
  return c.json({ record: await publicTeamRecord(await updateLabRecord(c.get("workspaceId"), TEAM_KINDS.thread, c.req.param("id"), body.version, { status: body.status })) });
});

teamLabRoutes.post("/drafts", requireWorkspacePermission("flows:write"), async (c) => {
  const body = await readJsonWithSchema(c, z.object({ flowId: id, name: z.string().trim().min(1).max(200), definition: draftDefinitionSchema.optional() }).strict());
  return c.json({ record: await publicTeamRecord(await createFlowDraft(c.get("workspaceId"), c.get("userId"), body)) }, 201);
});
teamLabRoutes.patch("/drafts/:id", requireWorkspacePermission("flows:write"), async (c) => {
  const body = await readJsonWithSchema(c, z.object({ version: versionSchema, definition: draftDefinitionSchema }).strict());
  return c.json({ record: await publicTeamRecord(await editFlowDraft(c.get("workspaceId"), c.get("userId"), c.req.param("id"), body.version, body.definition)) });
});
teamLabRoutes.post("/drafts/:id/validate", requireWorkspacePermission("runs:execute"), async (c) => {
  const body = await readJsonWithSchema(c, draftValidationSchema), result = await validateFlowDraft(c.get("workspaceId"), c.get("userId"), c.req.param("id"), body);
  return c.json({ record: await publicTeamRecord(result.draft), runId: result.run.id }, 201);
});
teamLabRoutes.post("/drafts/:id/review", manage, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ version: versionSchema, approve: z.boolean(), note: z.string().max(8000).default("") }).strict());
  return c.json({ record: await publicTeamRecord(await reviewFlowDraft(c.get("workspaceId"), c.get("userId"), c.req.param("id"), body.version, body.approve, body.note)) });
});
teamLabRoutes.post("/drafts/:id/publish", requireWorkspacePermission("flows:write"), async (c) => {
  const body = await readJsonWithSchema(c, versionBody);
  return c.json({ record: await publicTeamRecord(await publishFlowDraft(c.get("workspaceId"), c.get("userId"), c.req.param("id"), body.version)) });
});

teamLabRoutes.post("/companions", write, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ caseId: id, targetUrl: z.string().min(1).max(2000), ttlMinutes: z.number().int().min(5).max(60).default(30), planCaseId: id.optional(), appOrigin: companionAppOriginSchema.optional() }).strict());
  const origin = companionAppOriginSchema.parse(body.appOrigin || process.env.PUBLIC_APP_URL || new URL(c.req.url).origin);
  const created = await createCompanion(c.get("workspaceId"), c.get("userId"), body);
  const url = new URL(`/companion/${created.token}`, origin).toString();
  c.header("Cache-Control", "no-store");
  return c.json({ record: await publicTeamRecord(created.record), url, qrDataUrl: await QRCode.toDataURL(url, { width: 240, margin: 1 }) }, 201);
});
teamLabRoutes.post("/companions/:id/revoke", write, async (c) => {
  const body = await readJsonWithSchema(c, versionBody), record = await getLabRecord(c.get("workspaceId"), TEAM_KINDS.companion, c.req.param("id"));
  if (record.createdById !== c.get("userId") && !admin(c.get("workspaceRole"))) throw new HTTPException(403, { message: "Only the session owner or an administrator can revoke this link." });
  return c.json({ record: await publicTeamRecord(await updateLabRecord(c.get("workspaceId"), TEAM_KINDS.companion, record.id, body.version, { status: "revoked" })) });
});

teamLabRoutes.post("/charters", write, async (c) => {
  const body = await readJsonWithSchema(c, charterSchema), workspaceId = c.get("workspaceId"); await validateMembers(workspaceId, body.assigneeIds);
  if (body.targetUrl) body.targetUrl = safeTarget(body.targetUrl);
  const clean = { ...body, mission: await cleanTeamText(workspaceId, body.mission), areas: await cleanTeamText(workspaceId, body.areas), risks: await cleanTeamText(workspaceId, body.risks) };
  return c.json({ record: await publicTeamRecord(await createLabRecord({ workspaceId, createdById: c.get("userId"), kind: TEAM_KINDS.charter, name: await cleanTeamText(workspaceId, body.name), data: clean, status: "planned" })) }, 201);
});
teamLabRoutes.post("/charters/:id/start", write, async (c) => {
  const body = await readJsonWithSchema(c, versionBody), { record, data } = await requireCharter(c.get("workspaceId"), c.req.param("id"), c.get("userId"), admin(c.get("workspaceRole")));
  if (record.status !== "planned") throw new HTTPException(409, { message: "Only a planned charter can start. Create a new timebox to continue." });
  return c.json({ record: await publicTeamRecord(await updateLabRecord(record.workspaceId, record.kind, record.id, body.version, { status: "active", expiresAt: new Date(Date.now() + data.minutes * 60000), data: { ...data, startedAt: new Date().toISOString() } })) });
});
teamLabRoutes.post("/charters/:id/notes", write, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ version: versionSchema, body: z.string().trim().min(1).max(8000) }).strict());
  return c.json({ event: eventDto(await addCharterEvent(c.get("workspaceId"), c.req.param("id"), c.get("userId"), admin(c.get("workspaceRole")), body.version, "explore_note", { body: body.body })) }, 201);
});
teamLabRoutes.post("/charters/:id/findings", write, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ version: versionSchema, title: z.string().trim().min(1).max(200), severity: z.enum(["low", "medium", "high", "critical"]), reproduction: z.array(z.string().trim().min(1).max(2000)).min(1).max(30), expected: z.string().min(1).max(4000), actual: z.string().min(1).max(4000), evidenceIds: z.array(id).max(20).default([]) }).strict());
  const { version, ...finding } = body;
  return c.json({ event: eventDto(await addCharterEvent(c.get("workspaceId"), c.req.param("id"), c.get("userId"), admin(c.get("workspaceRole")), version, "finding", finding)) }, 201);
});
teamLabRoutes.post("/charters/:id/evidence", write, async (c) => {
  const body = await readJsonWithSchema(c, manualEvidenceSchema), { record } = await requireCharter(c.get("workspaceId"), c.req.param("id"), c.get("userId"), admin(c.get("workspaceRole")));
  return c.json(await saveManualEvidence(record, body, c.get("userId")), 201);
});
teamLabRoutes.post("/charters/:id/promote", write, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ version: versionSchema, findingId: id, type: z.enum(["case", "defect"]) }).strict());
  const permission = body.type === "case" ? "cases:write" : "defects:manage";
  if (!c.get("workspacePermissions").includes(permission)) return c.json({ error: `This action requires ${permission} permission.` }, 403);
  return c.json({ promotion: await promoteFinding(c.get("workspaceId"), c.get("userId"), c.req.param("id"), admin(c.get("workspaceRole")), body.version, body.findingId, body.type) }, 201);
});
teamLabRoutes.post("/charters/:id/complete", write, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ version: versionSchema, summary: z.string().trim().min(1).max(8000) }).strict()), { record, data } = await requireCharter(c.get("workspaceId"), c.req.param("id"), c.get("userId"), admin(c.get("workspaceRole")));
  if (record.status !== "active") throw new HTTPException(409, { message: "Only an active charter can be completed." });
  return c.json({ record: await publicTeamRecord(await updateLabRecord(record.workspaceId, record.kind, record.id, body.version, { status: "completed", data: { ...data, summary: await cleanTeamText(record.workspaceId, body.summary), completedAt: new Date().toISOString() } })) });
});

teamLabRoutes.post("/packs", manage, async (c) => {
  const body = await readJsonWithSchema(c, z.object({ releaseId: id }).strict());
  return c.json({ record: await publicTeamRecord(await createReleasePack(c.get("workspaceId"), c.get("userId"), body.releaseId)) }, 201);
});
teamLabRoutes.get("/packs/:id/export", async (c) => {
  const record = await getLabRecord(c.get("workspaceId"), TEAM_KINDS.pack, c.req.param("id")), pack = JSON.parse(record.data) as { html: string; pdfBase64?: string }, { html } = pack;
  const format = c.req.query("format") || "html";
  if (!["html", "pdf"].includes(format)) return c.json({ error: "Choose HTML or PDF." }, 400);
  const headers = { "Content-Disposition": `attachment; filename="release-evidence-${record.id}.${format}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" };
  if (format === "html") return new Response(html, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
  if (pack.pdfBase64) return new Response(new Uint8Array(Buffer.from(pack.pdfBase64, "base64")), { headers: { ...headers, "Content-Type": "application/pdf" } });
  if (activePdfExports >= 2) throw new HTTPException(429, { message: "Two evidence PDFs are being prepared. Try again shortly." });
  activePdfExports++;
  let browser: import("playwright").Browser | undefined;
  try {
    const { chromium } = await import("playwright"); browser = await chromium.launch({ headless: true, timeout: 15000 });
    const page = await browser.newPage(); await page.route("**/*", (route) => route.abort());
    await page.setContent(html, { waitUntil: "domcontentloaded", timeout: 15000 });
    let pdf = await page.pdf({ format: "A4", printBackground: true });
    // Freeze the first rendered bytes, including PDF metadata. Concurrent first
    // exports all return the winning cache, never different PDF revisions.
    const encoded = JSON.stringify({ ...pack, pdfBase64: pdf.toString("base64") });
    if (Buffer.byteLength(encoded) > 12 * 1024 * 1024) throw new HTTPException(413, { message: "This PDF exceeds the evidence pack storage budget. Use the HTML export." });
    const saved = await prisma.labRecord.updateMany({ where: { id: record.id, workspaceId: record.workspaceId, kind: TEAM_KINDS.pack, data: record.data }, data: { data: encoded } });
    if (!saved.count) {
      const latest = await getLabRecord(record.workspaceId, TEAM_KINDS.pack, record.id), cache = JSON.parse(latest.data) as { pdfBase64?: string };
      if (!cache.pdfBase64) throw new HTTPException(409, { message: "The export changed. Retry the download." });
      pdf = Buffer.from(cache.pdfBase64, "base64");
    }
    return new Response(new Uint8Array(pdf), { headers: { ...headers, "Content-Type": "application/pdf" } });
  } finally { await browser?.close(); activePdfExports--; }
});
