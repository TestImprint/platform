import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { LabRecord, Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { prisma } from "./db";
import { getAuthSecret } from "./config";
import { encryptSecret, decryptSecret } from "./secret-crypto";
import { createArtifactStore } from "./artifact-storage";
import { getLabRecord, serializeLabRecord } from "./lab-records";
import { captureFlowRevision, captureTestCaseRevision, definitionHash, freezeRunEnvironment, readExecutionDefinition, stableJson, type ExecutionDefinition } from "./definitions";
import { buildRunnerPlan } from "../lib/runner/runner-plan";
import type { FlowStep } from "../lib/runner/types";
import { validateApiStep } from "../lib/runner/api-steps";
import { validateMobileStep } from "../lib/mobile/validation";
import { resolveDeviceProfile } from "./device-profiles";
import { contextOptions } from "./device-profiles";
import { freezeMobileTarget } from "./device-lab";
import { DEFAULT_QUALITY_POLICY } from "./quality-intelligence";
import { getQualityVerdict } from "./quality-verdict";
import { launchRunWorker } from "./run-launcher";
import { assertPlanEditable, getPlanDetail, getReleaseDetail, readCaseDefinition } from "./release-planning";
import { redactSnapshotText, redactDiagnosticReport as redactSnapshotValue } from "../lib/snapshots";
import { validateAdvancedStep } from "../lib/runner/advanced-types";
import { validateNetworkMocks, type NetworkMock } from "../lib/runner/advanced-network";
import { freezeRunnerLabResources } from "./runner-lab";
import { assertRunnerLabTarget } from "./advanced-execution";
import { decodeManagedValue } from "./managed-data";
import { memberAccess } from "./authorization";

export const TEAM_KINDS = { thread: "discussion_thread", draft: "flow_draft", companion: "companion_session", charter: "exploratory_charter", pack: "release_pack", defect: "defect_draft" } as const;
export const versionSchema = z.number().int().positive();
const id = z.string().min(1).max(200);
const text = z.string().trim().min(1).max(8000);
export const anchorSchema = z.object({ type: z.enum(["run", "snapshot", "failure", "release", "test-case", "draft"]), id, runId: id.optional(), stepId: id.optional(), artifactId: id.optional() }).strict().superRefine((value, context) => {
  if (value.type === "snapshot" && (!value.runId || value.artifactId && value.artifactId !== value.id)) context.addIssue({ code: "custom", message: "A snapshot must name its own artifact ID and run." });
  if (value.type !== "snapshot" && value.runId || !["run", "snapshot"].includes(value.type) && (value.stepId || value.artifactId)) context.addIssue({ code: "custom", message: "Run and artifact references are only supported on their matching run/snapshot anchors." });
});
export type EvidenceAnchor = z.infer<typeof anchorSchema>;
function fail(status: 400 | 403 | 404 | 409 | 410 | 413, message: string): never { throw new HTTPException(status, { message }); }
type Json = Record<string, unknown>;
const decode = <T>(record: { data: string }) => JSON.parse(record.data) as T;
const bounded = (value: unknown, max = 10 * 1024 * 1024) => { const encoded = JSON.stringify(value); if (Buffer.byteLength(encoded) > max) fail(413, "This record exceeds its storage budget."); return encoded; };
const store = () => createArtifactStore({ namespace: "screenshots", localRoot: process.env.SCREENSHOT_DIR || `${process.cwd()}/var/screenshots`, localReference: "relative" });

/** A write lock and optimistic version check precede every compound mutation. */
async function cas(tx: Prisma.TransactionClient, record: LabRecord, version: number, data: unknown, status = record.status) {
  const changed = await tx.labRecord.updateMany({ where: { id: record.id, workspaceId: record.workspaceId, kind: record.kind, version }, data: { data: bounded(data), status, version: { increment: 1 } } });
  if (!changed.count) fail(409, "This record changed. Refresh before trying again.");
  return tx.labRecord.findUniqueOrThrow({ where: { id: record.id } });
}

export async function validateMembers(workspaceId: string, ids: string[]) {
  if (new Set(ids).size !== ids.length || await prisma.workspaceMember.count({ where: { workspaceId, userId: { in: ids } } }) !== ids.length) fail(400, "Choose members of this workspace.");
}

export async function validateAnchor(workspaceId: string, anchor: EvidenceAnchor) {
  let found = false;
  if (anchor.type === "run" || anchor.type === "snapshot") {
    const runId = anchor.type === "run" ? anchor.id : anchor.runId;
    const run = runId ? await prisma.run.findFirst({ where: { id: runId, workspaceId } }) : null;
    if (run) {
      if (anchor.stepId && !readExecutionDefinition(run.executionDefinition)?.steps.some((step) => step.id === anchor.stepId)) fail(400, "The step is not part of this frozen run.");
      const artifactId = anchor.artifactId || (anchor.type === "snapshot" ? anchor.id : undefined);
      if (artifactId && !await prisma.artifact.findFirst({ where: { id: artifactId, workspaceId, runId: run.id, ...(anchor.type === "snapshot" ? { category: "dom-snapshot" } : {}) } })) fail(404, "Evidence artifact not found in this run.");
      found = true;
    }
  } else if (anchor.type === "failure") found = !!await prisma.failureCluster.findFirst({ where: { id: anchor.id, workspaceId } });
  else if (anchor.type === "release") found = !!await prisma.release.findFirst({ where: { id: anchor.id, workspaceId } });
  else if (anchor.type === "test-case") found = !!await prisma.testCase.findFirst({ where: { id: anchor.id, workspaceId } });
  else found = !!await prisma.labRecord.findFirst({ where: { id: anchor.id, workspaceId, kind: TEAM_KINDS.draft } });
  if (!found) fail(404, "Discussion anchor not found.");
}

async function workspaceSecrets(workspaceId: string): Promise<string[]> {
  const vars = await prisma.environmentVariable.findMany({ where: { environment: { workspaceId }, isSecret: true }, take: 2000, select: { value: true } });
  return vars.flatMap((variable) => { try { return [decryptSecret(variable.value)]; } catch { return []; } });
}
export async function cleanTeamText(workspaceId: string, value: string, runId?: string) {
  const secrets = await workspaceSecrets(workspaceId);
  if (runId) {
    const lease = await prisma.runDataLease.findFirst({ where: { runId, workspaceId }, select: { encryptedContext: true } });
    if (lease) { try { secrets.push(...decodeManagedValue<{ secretValues: string[] }>(lease.encryptedContext).secretValues); } catch { /* Invalid contexts are never displayed. */ } }
    const run = await prisma.run.findFirst({ where: { id: runId, workspaceId }, select: { environmentSnapshot: true } });
    if (run?.environmentSnapshot) { try { secrets.push(...(JSON.parse(decryptSecret(run.environmentSnapshot)) as { secretValues: string[] }).secretValues); } catch { /* Legacy snapshots. */ } }
  }
  return redactSnapshotText(value, secrets);
}

export async function addThreadComment(workspaceId: string, userId: string, threadId: string, input: { body: string; mentionIds: string[]; replyTo?: string }) {
  const thread = await getLabRecord(workspaceId, TEAM_KINDS.thread, threadId);
  const anchor = decode<{ anchor: EvidenceAnchor }>(thread).anchor;
  await validateAnchor(workspaceId, anchor);
  await validateMembers(workspaceId, input.mentionIds);
  const body = await cleanTeamText(workspaceId, input.body, anchor.type === "run" ? anchor.id : anchor.runId);
  return prisma.$transaction(async (tx) => {
    const current = await tx.labRecord.findFirst({ where: { id: threadId, workspaceId, kind: TEAM_KINDS.thread } });
    if (!current || current.status === "resolved") fail(409, "Reopen this discussion before replying.");
    if (input.replyTo && !await tx.labEvent.findFirst({ where: { id: input.replyTo, workspaceId, recordId: threadId, kind: "comment" } })) fail(400, "Reply must reference a comment in this thread.");
    return tx.labEvent.create({ data: { workspaceId, recordId: threadId, kind: "comment", authorId: userId, data: bounded({ ...input, body }) } });
  });
}

const flowStep = z.custom<FlowStep>((value) => !!value && typeof value === "object" && typeof (value as FlowStep).id === "string" && (value as FlowStep).id.length > 0 && (value as FlowStep).id.length <= 300 && typeof (value as FlowStep).action === "string", "Each step needs an id and action.");
export const draftDefinitionSchema = z.object({ name: z.string().trim().min(1).max(200), source: z.string().min(1).max(80).default("web"), steps: z.array(flowStep).min(1).max(1000), setupSteps: z.array(flowStep).max(500).default([]), teardownSteps: z.array(flowStep).max(500).default([]), dependencies: z.array(id).max(50).default([]), fragmentIds: z.array(id).max(100).default([]), networkMocks: z.array(z.record(z.string(), z.unknown())).max(100).default([]) }).strict();
type DraftDefinition = z.infer<typeof draftDefinitionSchema>;
type DraftData = { flowId: string; baseRevisionId: string; base: string; proposed: string; contentHash: string; lastEditedById: string; validation?: { runId: string; planHash: string; contentHash: string }; approval?: { userId: string; at: string; contentHash: string; planHash: string }; publishedRevisionId?: string };
const unpackDraft = (record: LabRecord) => { const data = decode<DraftData>(record); return { data, proposed: draftDefinitionSchema.parse(JSON.parse(decryptSecret(data.proposed))), base: draftDefinitionSchema.parse(JSON.parse(decryptSecret(data.base))) }; };
function draftFlow(flow: { id: string; workspaceId: string }, proposed: DraftDefinition) { return { ...flow, ...proposed, steps: JSON.stringify(proposed.steps), setupSteps: JSON.stringify(proposed.setupSteps), teardownSteps: JSON.stringify(proposed.teardownSteps), dependencies: JSON.stringify(proposed.dependencies), fragmentIds: JSON.stringify(proposed.fragmentIds), networkMocks: JSON.stringify(proposed.networkMocks) }; }
function validateDraftSteps(definition: DraftDefinition) {
  bounded(definition, 2 * 1024 * 1024);
  const steps = [...definition.setupSteps, ...definition.steps, ...definition.teardownSteps];
  if (new Set(steps.map((step) => step.id)).size !== steps.length) fail(400, "Draft step IDs must be unique.");
  try { for (const step of steps) { validateApiStep(step); validateMobileStep(step); validateAdvancedStep(step); } validateNetworkMocks(definition.networkMocks as NetworkMock[]); } catch (error) { fail(400, error instanceof Error ? error.message : "Invalid draft step."); }
}
async function expandedDraft(tx: Prisma.TransactionClient, workspaceId: string, flowId: string, definition: DraftDefinition) {
  const plan = await buildRunnerPlan(tx, draftFlow({ id: flowId, workspaceId }, definition));
  try { for (const step of plan.steps) { validateApiStep(step); validateMobileStep(step); validateAdvancedStep(step); } validateNetworkMocks(plan.networkMocks); } catch (error) { return fail(400, error instanceof Error ? error.message : "Invalid expanded draft plan."); }
  const runnerLab = await freezeRunnerLabResources(tx, workspaceId, plan.steps);
  return { ...plan, ...(runnerLab.fixtures.length ? { runnerLab } : {}) };
}
function safeDefinition(value: DraftDefinition, secrets: string[]) {
  const clean = redactSnapshotValue(value, secrets);
  const reference = (value: unknown) => typeof value === "string" && /^(?:(?:Bearer|Basic)\s+)?\{\{\s*[\w.-]+\s*\}\}$/i.test(value);
  for (const step of [...clean.steps, ...clean.setupSteps, ...clean.teardownSteps]) {
    if (step.sensitive && !reference(step.value)) step.value = "[REDACTED]";
    if (step.api?.headers) step.api.headers = Object.fromEntries(Object.entries(step.api.headers).map(([key, val]) => [key, /authorization|cookie|token|key|secret/i.test(key) && !reference(val) ? "[REDACTED]" : val]));
    if (step.api?.body) {
      const mask = (child: unknown): unknown => Array.isArray(child) ? child.map(mask) : child && typeof child === "object" ? Object.fromEntries(Object.entries(child).map(([key, val]) => [key, /password|secret|token|credential|cookie|authorization|api.?key/i.test(key) && !reference(val) ? "[REDACTED]" : mask(val)])) : child;
      try { step.api.body = JSON.stringify(mask(JSON.parse(step.api.body))); } catch { /* Plain text was already redacted above. */ }
    }
  }
  return clean;
}
export async function publicDraft(record: LabRecord) {
  const { data, proposed, base } = unpackDraft(record), secrets = await workspaceSecrets(record.workspaceId);
  const safeBase = safeDefinition(base, secrets), safeProposed = safeDefinition(proposed, secrets);
  return { ...serializeLabRecord(record), data: { ...data, base: safeBase, proposed: safeProposed, changedFields: Object.keys(proposed).filter((key) => stableJson(proposed[key as keyof DraftDefinition]) !== stableJson(base[key as keyof DraftDefinition])) } };
}

export async function createFlowDraft(workspaceId: string, userId: string, input: { flowId: string; name: string; definition?: DraftDefinition }) {
  return prisma.$transaction(async (tx) => {
    const flow = await tx.flow.findFirst({ where: { id: input.flowId, workspaceId } });
    if (!flow) fail(404, "Flow not found.");
    const baseRevision = await captureFlowRevision(tx, workspaceId, flow.id, userId);
    const base = draftDefinitionSchema.parse(JSON.parse(baseRevision.definition));
    const proposed = input.definition || base;
    validateDraftSteps(proposed);
    await expandedDraft(tx, workspaceId, flow.id, proposed);
    const data: DraftData = { flowId: flow.id, baseRevisionId: baseRevision.id, base: encryptSecret(JSON.stringify(base)), proposed: encryptSecret(JSON.stringify(proposed)), contentHash: definitionHash(proposed), lastEditedById: userId };
    return tx.labRecord.create({ data: { workspaceId, kind: TEAM_KINDS.draft, name: input.name, status: "draft", createdById: userId, data: bounded(data) } });
  });
}

export async function editFlowDraft(workspaceId: string, userId: string, draftId: string, version: number, proposed: DraftDefinition) {
  validateDraftSteps(proposed);
  return prisma.$transaction(async (tx) => {
    const record = await tx.labRecord.findFirst({ where: { id: draftId, workspaceId, kind: TEAM_KINDS.draft } });
    if (!record) fail(404, "Flow draft not found.");
    if (record.status === "published") fail(409, "Published drafts are immutable. Create a new branch.");
    const { data } = unpackDraft(record);
    await expandedDraft(tx, workspaceId, data.flowId, proposed);
    return cas(tx, record, version, { ...data, proposed: encryptSecret(JSON.stringify(proposed)), contentHash: definitionHash(proposed), lastEditedById: userId, validation: undefined, approval: undefined }, "draft");
  });
}

export const draftValidationSchema = z.object({ version: versionSchema, targetUrl: z.string().max(2000).optional(), environmentId: id.optional(), locationId: id.optional(), deviceProfileId: id.optional(), browser: z.enum(["chromium", "firefox", "webkit"]).default("chromium"), mobileDeviceId: id.optional(), mode: z.enum(["web", "native"]).default("web"), appBuildId: id.optional() }).strict();
export async function validateFlowDraft(workspaceId: string, userId: string, draftId: string, input: z.infer<typeof draftValidationSchema>) {
  const result = await prisma.$transaction(async (tx) => {
    const record = await tx.labRecord.findFirst({ where: { id: draftId, workspaceId, kind: TEAM_KINDS.draft } });
    if (!record) fail(404, "Flow draft not found.");
    if (record.status === "published") fail(409, "Published drafts cannot be validated again.");
    const { data, proposed } = unpackDraft(record);
    if (!await tx.flow.findFirst({ where: { id: data.flowId, workspaceId }, select: { id: true } })) fail(404, "The draft's source flow was deleted.");
    const plan = await expandedDraft(tx, workspaceId, data.flowId, proposed);
    const planHash = definitionHash({ definition: proposed, ...plan });
    const revision = await tx.definitionRevision.create({ data: { workspaceId, entityType: "flow-draft", entityId: record.id, version: record.version, contentHash: planHash, definition: JSON.stringify({ ...proposed, expandedSteps: plan.steps }), actorId: userId } });
    const definition: ExecutionDefinition = { schemaVersion: 1, flow: { id: data.flowId, name: proposed.name, revisionId: revision.id, revision: revision.version, definitionHash: planHash }, ...plan, testCases: [], dependencies: proposed.dependencies, fragments: proposed.fragmentIds, qualityPolicy: await tx.qualityPolicy.findUnique({ where: { workspaceId } }) ?? DEFAULT_QUALITY_POLICY };
    const env = input.environmentId ? await tx.environment.findFirst({ where: { id: input.environmentId, workspaceId } }) : null;
    if (input.environmentId && !env) fail(404, "Environment not found.");
    const targetUrl = input.targetUrl || env?.baseUrl || "";
    if (targetUrl) safeTarget(targetUrl);
    const location = input.locationId ? await tx.privateLocation.findFirst({ where: { id: input.locationId, workspaceId, active: true } }) : null;
    if (input.locationId && !location) fail(404, "Private location not found.");
    const mobile = input.mobileDeviceId ? await freezeMobileTarget(tx, workspaceId, { deviceId: input.mobileDeviceId, mode: input.mode, appBuildId: input.appBuildId }, userId) : null;
    if (!mobile && plan.steps.some((step) => step.action === "mobile")) fail(400, "Choose a mobile device to validate native steps.");
    if (!targetUrl && (!mobile || input.mode !== "native")) fail(400, "A target URL is required for web validation.");
    const profile = await resolveDeviceProfile(tx, workspaceId, input.deviceProfileId);
    if (!mobile && input.browser === "firefox" && contextOptions(profile.deviceConfig).isMobile) fail(400, "Firefox does not support mobile emulation profiles.");
    assertRunnerLabTarget(definition, { executionMode: mobile?.executionMode || (location ? "private" : "cloud"), mobile: !!mobile, source: proposed.source });
    const run = await tx.run.create({ data: { workspaceId, userId, flowId: data.flowId, targetUrl, environmentId: env?.id, environment: env?.name || "staging", browser: input.browser, executionMode: location ? "private" : "cloud", privateLocationId: location?.id, triggerSource: "draft_validation", executionDefinition: stableJson(definition), definitionRevisionId: revision.id, environmentSnapshot: await freezeRunEnvironment(tx, workspaceId, env?.id, targetUrl), ...profile, ...(mobile || {}), parameters: JSON.stringify({ __testimprint: { draftId: record.id, draftHash: data.contentHash } }) } });
    const draft = await cas(tx, record, input.version, { ...data, validation: { runId: run.id, planHash, contentHash: data.contentHash }, approval: undefined }, "validating");
    return { draft, run };
  }, { timeout: 15_000 });
  if (result.run.executionMode === "cloud") launchRunWorker(result.run.id);
  return result;
}

export async function reviewFlowDraft(workspaceId: string, userId: string, draftId: string, version: number, approve: boolean, note: string) {
  const record = await getLabRecord(workspaceId, TEAM_KINDS.draft, draftId), { data } = unpackDraft(record);
  if (record.createdById === userId || data.lastEditedById === userId) fail(403, "A reviewer other than the draft creator and latest editor must review this draft.");
  if (record.status === "published") fail(409, "Published drafts cannot be reviewed again.");
  const validation = data.validation;
  const verdict = validation ? await getQualityVerdict(workspaceId, validation.runId) : null;
  if (approve && (!validation || validation.contentHash !== data.contentHash || verdict?.status !== "passed" || !verdict.terminal || verdict.quarantined)) fail(409, "Approval requires a passing, finalized validation of the current draft.");
  const clean = await cleanTeamText(workspaceId, note);
  return prisma.$transaction(async (tx) => {
    const changed = await cas(tx, record, version, { ...data, approval: approve && validation ? { userId, at: new Date().toISOString(), contentHash: data.contentHash, planHash: validation.planHash } : undefined }, approve ? "approved" : "changes_requested");
    await tx.labEvent.create({ data: { workspaceId, recordId: record.id, kind: "draft_review", authorId: userId, data: bounded({ approve, note: clean, contentHash: data.contentHash }) } });
    return changed;
  });
}

export async function publishFlowDraft(workspaceId: string, userId: string, draftId: string, version: number) {
  const record = await getLabRecord(workspaceId, TEAM_KINDS.draft, draftId), { data, proposed } = unpackDraft(record);
  const verdict = data.validation ? await getQualityVerdict(workspaceId, data.validation.runId) : null;
  if (record.status !== "approved" || !data.approval || data.approval.contentHash !== data.contentHash || data.approval.userId === record.createdById || data.approval.userId === data.lastEditedById || verdict?.status !== "passed" || !verdict.terminal || verdict.quarantined) fail(409, "A passing validation and independent approval are required.");
  return prisma.$transaction(async (tx) => {
    // Lock the draft before reading or mutating the live definition.
    const changed = await cas(tx, record, version, data, "published");
    const current = await captureFlowRevision(tx, workspaceId, data.flowId, userId);
    if (current.id !== data.baseRevisionId) fail(409, "The live flow changed. Branch from its current revision and validate again.");
    const plan = await expandedDraft(tx, workspaceId, data.flowId, proposed);
    if (definitionHash({ definition: proposed, ...plan }) !== data.approval?.planHash) fail(409, "A dependency or fragment changed after validation. Validate again.");
    await tx.flow.update({ where: { id: data.flowId }, data: { ...draftFlow({ id: data.flowId, workspaceId }, proposed), stepCount: proposed.steps.length } });
    const revision = await captureFlowRevision(tx, workspaceId, data.flowId, userId);
    return tx.labRecord.update({ where: { id: changed.id }, data: { data: bounded({ ...data, publishedRevisionId: revision.id }) } });
  }, { timeout: 15_000 });
}

export function safeTarget(value: string) {
  try { const url = new URL(value); if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || [...url.searchParams.keys()].some((key) => /password|secret|token|credential|authorization|api.?key|signature/i.test(key)) || /(?:password|secret|token|credential|authorization|api.?key)\s*=/i.test(url.hash)) fail(400, "Use an HTTP or HTTPS target without credentials."); return url.toString(); } catch { return fail(400, "Use a valid HTTP or HTTPS target without credentials."); }
}
type CompanionData = { caseId: string; revisionId: string; definitionHash: string; definition: ReturnType<typeof readCaseDefinition>; targetUrl: string; tokenHash: string; stepResults: Record<string, { status: string; notes: string }>; planCaseId?: string; planCaseUpdatedAt?: string; resultId?: string; notes?: string };
function signedToken(record: LabRecord) {
  const payload = Buffer.from(JSON.stringify({ id: record.id, workspaceId: record.workspaceId, scope: "companion", expiresAt: record.expiresAt!.getTime(), nonce: randomBytes(24).toString("base64url") })).toString("base64url");
  return `${payload}.${createHmac("sha256", getAuthSecret()).update(payload).digest("base64url")}`;
}
export async function getCompanion(token: string, writable = false, tx: Prisma.TransactionClient = prisma) {
  if (token.length > 2000) fail(404, "Companion link not found.");
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) fail(404, "Companion link not found.");
  const expected = createHmac("sha256", getAuthSecret()).update(payload).digest(), supplied = Buffer.from(signature, "base64url");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) fail(404, "Companion link not found.");
  let parsed: { id: string; workspaceId: string; scope: string; expiresAt: number };
  try { parsed = JSON.parse(Buffer.from(payload, "base64url").toString()); } catch { return fail(404, "Companion link not found."); }
  if (parsed.scope !== "companion" || !Number.isFinite(parsed.expiresAt)) fail(404, "Companion link not found.");
  const record = await tx.labRecord.findFirst({ where: { id: parsed.id, workspaceId: parsed.workspaceId, kind: TEAM_KINDS.companion } });
  if (!record) fail(404, "Companion link not found.");
  const data = decode<CompanionData>(record);
  if (data.tokenHash !== createHash("sha256").update(token).digest("hex")) fail(404, "Companion link not found.");
  if (!record.expiresAt || record.expiresAt.getTime() !== parsed.expiresAt || parsed.expiresAt <= Date.now() || record.status === "revoked") fail(410, "This companion link expired or was revoked.");
  const member = record.createdById ? await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: record.workspaceId, userId: record.createdById } }, select: { role: true, permissionOverrides: true } }) : null;
  if (!member || !memberAccess(member).permissions.includes("runs:review")) fail(410, "The creator no longer has access to this companion session.");
  if (writable && record.status !== "active") fail(409, "This companion session is already complete.");
  return { record, data };
}
export function publicCompanion(record: LabRecord) {
  const data = decode<CompanionData>(record);
  return { id: record.id, name: record.name, version: record.version, status: record.status, expiresAt: record.expiresAt, case: data.definition, targetUrl: data.targetUrl, stepResults: data.stepResults, notes: data.notes || "" };
}
export async function createCompanion(workspaceId: string, userId: string, input: { caseId: string; targetUrl: string; ttlMinutes: number; planCaseId?: string }) {
  const secrets = await workspaceSecrets(workspaceId);
  const record = await prisma.$transaction(async (tx) => {
    const revision = await captureTestCaseRevision(tx, workspaceId, input.caseId, userId);
    const definition = redactSnapshotValue(readCaseDefinition(revision.definitionSnapshot), secrets);
    if (!definition.steps.length) fail(400, "Add manual case steps before creating a companion session.");
    let planCaseUpdatedAt: string | undefined;
    if (input.planCaseId) {
      const entry = await tx.testPlanCase.findFirst({ where: { id: input.planCaseId, testCaseId: input.caseId, testPlan: { workspaceId } }, include: { testPlan: { include: { release: true } } } });
      if (!entry) fail(404, "Plan case not found.");
      assertPlanEditable(entry.testPlan);
      if (entry.definitionHash !== revision.definitionHash) fail(409, "Refresh the plan case definition first.");
      planCaseUpdatedAt = entry.updatedAt.toISOString();
    }
    const row = await tx.labRecord.create({ data: { workspaceId, kind: TEAM_KINDS.companion, name: definition.title.slice(0, 200), status: "active", createdById: userId, expiresAt: new Date(Date.now() + input.ttlMinutes * 60000), data: "{}" } });
    const token = signedToken(row);
    const data: CompanionData = { caseId: input.caseId, revisionId: revision.id, definitionHash: revision.definitionHash, definition, targetUrl: redactSnapshotText(safeTarget(input.targetUrl), secrets), tokenHash: createHash("sha256").update(token).digest("hex"), stepResults: {}, planCaseId: input.planCaseId, planCaseUpdatedAt };
    return { record: await tx.labRecord.update({ where: { id: row.id }, data: { data: bounded(data) } }), token };
  });
  return record;
}
export async function recordCompanionStep(token: string, input: { version: number; stepIndex: number; status: "passed" | "failed" | "blocked" | "skipped"; notes: string }) {
  const owned = await getCompanion(token, true), notes = await cleanTeamText(owned.record.workspaceId, input.notes);
  return prisma.$transaction(async (tx) => {
    const { record, data } = await getCompanion(token, true, tx);
    if (!data.definition.steps[input.stepIndex]) fail(400, "Step index is outside this frozen case.");
    if (["blocked", "skipped", "failed"].includes(input.status) && !notes.trim()) fail(400, "Describe why this step did not pass.");
    return cas(tx, record, input.version, { ...data, stepResults: { ...data.stepResults, [input.stepIndex]: { status: input.status, notes } } });
  });
}
export async function completeCompanion(token: string, version: number, notes: string) {
  const owned = await getCompanion(token, true), clean = await cleanTeamText(owned.record.workspaceId, notes);
  return prisma.$transaction(async (tx) => {
    const { record, data } = await getCompanion(token, true, tx);
    const results = data.definition.steps.map((_, index) => data.stepResults[index] ? { index, ...data.stepResults[index] } : undefined);
    if (results.some((result) => !result)) fail(409, "Record every guided step before completing the session.");
    const status = results.some((result) => result?.status === "failed") ? "failed" : results.some((result) => result?.status === "blocked") ? "blocked" : results.some((result) => result?.status === "skipped") ? "skipped" : "passed";
    const changed = await cas(tx, record, version, { ...data, notes: clean }, "completed");
    const result = await tx.testCaseResult.create({ data: { workspaceId: record.workspaceId, userId: record.createdById!, testCaseId: data.caseId, status, notes: clean, definitionRevisionId: data.revisionId, definitionSnapshot: stableJson(data.definition) } });
    if (data.planCaseId) {
      const entry = await tx.testPlanCase.findFirst({ where: { id: data.planCaseId, testPlan: { workspaceId: record.workspaceId } }, include: { testPlan: { include: { release: true } } } });
      if (!entry) fail(409, "This plan case was removed.");
      assertPlanEditable(entry.testPlan);
      if (entry.definitionHash !== data.definitionHash || entry.updatedAt.toISOString() !== data.planCaseUpdatedAt) fail(409, "The plan case changed while this companion session was open.");
      const evidence = (await tx.labEvent.findMany({ where: { recordId: record.id, workspaceId: record.workspaceId, kind: "evidence" } })).map((event) => `/api/team-lab/evidence/${event.id}`);
      const updated = await tx.testPlanCase.updateMany({ where: { id: entry.id, updatedAt: entry.updatedAt }, data: { status, notes: clean, stepResults: JSON.stringify(results), evidence: JSON.stringify(evidence), completedAt: new Date(), runId: null } });
      if (!updated.count) fail(409, "The plan case changed. Refresh before completing.");
      await tx.testPlanCaseResult.create({ data: { testPlanCaseId: entry.id, userId: record.createdById!, status, notes: clean, stepResults: JSON.stringify(results), evidence: JSON.stringify(evidence), definitionHash: data.definitionHash } });
    }
    return tx.labRecord.update({ where: { id: changed.id }, data: { data: bounded({ ...data, notes: clean, resultId: result.id }) } });
  });
}

export const manualEvidenceSchema = z.object({ version: versionSchema, fileName: z.string().min(1).max(150), mimeType: z.enum(["image/png", "image/jpeg"]), data: z.string().min(1).max(12 * 1024 * 1024), stepIndex: z.number().int().min(0).max(1000).optional(), note: z.string().max(2000).default("") }).strict();
export async function saveManualEvidence(record: LabRecord, input: z.infer<typeof manualEvidenceSchema>, userId?: string, token?: string) {
  const bytes = Buffer.from(input.data, "base64");
  if (!bytes.length || bytes.length > 8 * 1024 * 1024 || bytes.toString("base64").replace(/=+$/, "") !== input.data.replace(/=+$/, "")) fail(413, "Evidence must be a valid PNG or JPEG up to 8MB.");
  const valid = input.mimeType === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!valid) fail(400, "Evidence bytes do not match the image type.");
  const note = await cleanTeamText(record.workspaceId, input.note);
  const stored = await store().put(`${record.workspaceId}/team-lab/${record.id}/${randomUUID()}.${input.mimeType === "image/png" ? "png" : "jpg"}`, bytes, input.mimeType);
  try {
    return await prisma.$transaction(async (tx) => {
      const current = token ? (await getCompanion(token, true, tx)).record : await tx.labRecord.findFirst({ where: { id: record.id, workspaceId: record.workspaceId, kind: TEAM_KINDS.charter, status: "active" } });
      if (!current || current.expiresAt && current.expiresAt.getTime() <= Date.now()) fail(409, "This field session is no longer active.");
      if (token && input.stepIndex !== undefined && !decode<CompanionData>(current).definition.steps[input.stepIndex]) fail(400, "Evidence must reference a frozen manual step.");
      await cas(tx, current, input.version, decode<Json>(current));
      const existing = await tx.labEvent.findMany({ where: { workspaceId: current.workspaceId, recordId: current.id, kind: "evidence" } });
      const total = existing.reduce((sum, event) => sum + (decode<{ byteSize: number }>(event).byteSize || 0), 0);
      if (existing.length >= 40 || total + bytes.length > 40 * 1024 * 1024) fail(413, "This field session reached its 40MB evidence budget.");
      const artifact = await tx.artifact.create({ data: { workspaceId: current.workspaceId, provider: stored.provider, key: stored.key, category: "manual-evidence", mimeType: input.mimeType, byteSize: bytes.length, checksum: stored.checksum, expiresAt: new Date(Date.now() + 90 * 86400000), metadata: bounded({ labRecordId: current.id, reference: stored.reference }) } });
      const event = await tx.labEvent.create({ data: { workspaceId: current.workspaceId, recordId: current.id, kind: "evidence", authorId: userId || current.createdById, data: bounded({ artifactId: artifact.id, fileName: input.fileName.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 150), mimeType: input.mimeType, byteSize: bytes.length, stepIndex: input.stepIndex, note }) } });
      return { event: { ...event, data: decode<Json>(event) }, version: current.version + 1 };
    });
  } catch (error) { await store().delete(stored.reference).catch(() => {}); throw error; }
}
export async function readManualEvidence(workspaceId: string, eventId: string) {
  const event = await prisma.labEvent.findFirst({ where: { id: eventId, workspaceId, kind: "evidence" } });
  if (!event) fail(404, "Evidence not found.");
  const data = decode<{ artifactId: string; fileName: string }>(event);
  const artifact = await prisma.artifact.findFirst({ where: { id: data.artifactId, workspaceId, category: "manual-evidence", OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } });
  if (!artifact) fail(410, "This evidence expired.");
  const metadata = JSON.parse(artifact.metadata) as { reference: string; labRecordId: string };
  if (metadata.labRecordId !== event.recordId) fail(404, "Evidence not found.");
  return { artifact, fileName: data.fileName, bytes: await store().get(metadata.reference) };
}

export const charterSchema = z.object({ name: z.string().trim().min(1).max(200), mission: text, areas: z.string().max(4000).default(""), risks: z.string().max(4000).default(""), targetUrl: z.string().max(2000).optional(), minutes: z.number().int().min(5).max(240), assigneeIds: z.array(id).max(20).default([]) }).strict();
type CharterData = z.infer<typeof charterSchema> & { startedAt?: string; completedAt?: string; summary?: string; promotions?: Record<string, { type: "case" | "defect"; id: string }> };
export async function requireCharter(workspaceId: string, charterId: string, userId?: string, admin = false) {
  const record = await getLabRecord(workspaceId, TEAM_KINDS.charter, charterId), data = decode<CharterData>(record);
  if (userId && !admin && record.createdById !== userId && !data.assigneeIds.includes(userId)) fail(403, "Only the charter owner, assignees, or an administrator can change this session.");
  return { record, data };
}
export async function addCharterEvent(workspaceId: string, charterId: string, userId: string, admin: boolean, version: number, kind: "explore_note" | "finding", data: Json) {
  const owned = await requireCharter(workspaceId, charterId, userId, admin);
  if (owned.record.status !== "active" || !owned.record.expiresAt || owned.record.expiresAt.getTime() <= Date.now()) fail(409, "Start a new timebox before adding observations.");
  const cleaned = redactSnapshotValue(data, await workspaceSecrets(workspaceId));
  return prisma.$transaction(async (tx) => {
    if (!owned.record.expiresAt || owned.record.expiresAt.getTime() <= Date.now()) fail(409, "This exploratory timebox expired.");
    await cas(tx, owned.record, version, owned.data);
    const evidenceIds = Array.isArray(cleaned.evidenceIds) ? cleaned.evidenceIds as string[] : [];
    if (evidenceIds.length && await tx.labEvent.count({ where: { id: { in: evidenceIds }, recordId: charterId, workspaceId, kind: "evidence" } }) !== new Set(evidenceIds).size) fail(400, "Finding evidence must belong to this charter.");
    return tx.labEvent.create({ data: { workspaceId, recordId: charterId, kind, authorId: userId, data: bounded(cleaned, 64 * 1024) } });
  });
}
export async function promoteFinding(workspaceId: string, userId: string, charterId: string, admin: boolean, version: number, findingId: string, type: "case" | "defect") {
  const owned = await requireCharter(workspaceId, charterId, userId, admin);
  return prisma.$transaction(async (tx) => {
    const current = await tx.labRecord.findUniqueOrThrow({ where: { id: owned.record.id } }), data = decode<CharterData>(current);
    const old = data.promotions?.[findingId];
    if (old) { if (old.type !== type) fail(409, `This finding was already promoted to a ${old.type}.`); return old; }
    const finding = await tx.labEvent.findFirst({ where: { id: findingId, recordId: charterId, workspaceId, kind: "finding" } });
    if (!finding) fail(404, "Finding not found in this charter.");
    const body = decode<{ title: string; severity: string; reproduction: string[]; expected: string; actual: string; evidenceIds: string[] }>(finding);
    const locked = await cas(tx, current, version, data);
    let promotedId: string;
    if (type === "case") {
      const testCase = await tx.testCase.create({ data: { workspaceId, userId, title: body.title.slice(0, 200), description: `Exploratory finding: ${body.actual}\nCharter: ${current.name}`, priority: ["critical", "high", "low"].includes(body.severity) ? body.severity : "medium", tags: JSON.stringify(["exploratory"]), preConditions: data.mission, steps: { create: body.reproduction.map((instruction, position) => ({ instruction, position, expectedResult: position === body.reproduction.length - 1 ? body.expected : null })) } } });
      await captureTestCaseRevision(tx, workspaceId, testCase.id, userId);
      promotedId = testCase.id;
    } else {
      const defect = await tx.labRecord.create({ data: { workspaceId, createdById: userId, kind: TEAM_KINDS.defect, name: body.title.slice(0, 200), parentId: charterId, data: bounded({ ...body, findingId, charterId, externalWrite: false }) } });
      promotedId = defect.id;
    }
    const promotion = { type, id: promotedId };
    await tx.labRecord.update({ where: { id: locked.id }, data: { data: bounded({ ...data, promotions: { ...data.promotions, [findingId]: promotion } }) } });
    return promotion;
  });
}

const escape = (input: unknown) => String(input ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
export function renderReleasePack(snapshot: { release: { name: string; status: string }; capturedAt: string; hash: string; plans: unknown[]; requirements: unknown[]; runs: unknown[]; artifacts: unknown[]; readiness: unknown }) {
  const section = (name: string, value: unknown) => `<section><h2>${escape(name)}</h2><pre>${escape(JSON.stringify(value, null, 2))}</pre></section>`;
  const table = (head: string[], rows: string[][]) => `<table><thead><tr>${head.map((name) => `<th>${escape(name)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const plans = snapshot.plans as Array<{ name: string; cases: Array<{ definition: { title: string }; definitionHash: string; testCaseRevisionId?: string; effectiveStatus: string; runEvidence: Array<{ id: string; status: string }> }> }>;
  const runRows = snapshot.runs as Array<{ id: string; definitionRevisionId: string | null; deviceProfileKey: string; status: string; verdict: { status: string; reasons: string[] } | null }>;
  const refs = snapshot.artifacts as Array<{ id: string; url: string; category: string; checksum: string | null; expiresAt: string | Date | null }>;
  const artifacts = `<section><h2>Artifact references and retention</h2>${table(["Artifact", "Category", "Checksum", "Expires"], refs.map((artifact) => [`<a href="${escape(new URL(artifact.url, process.env.PUBLIC_APP_URL || "http://localhost:5173").toString())}">${escape(artifact.id)}</a>`, escape(artifact.category), escape(artifact.checksum || "unavailable"), escape(artifact.expiresAt || "retention policy")] ))}</section>`;
  const planTables = plans.map((plan) => `<section><h2>${escape(plan.name)}</h2>${table(["Frozen case", "Canonical result", "Revision / definition hash", "Logical runs"], plan.cases.map((entry) => [escape(entry.definition.title), escape(entry.effectiveStatus), `${escape(entry.testCaseRevisionId || "manual snapshot")}<br><small>${escape(entry.definitionHash)}</small>`, entry.runEvidence.map((run) => `${escape(run.id)} (${escape(run.status)})`).join("<br>")]))}</section>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><title>${escape(snapshot.release.name)} · evidence pack</title><style>@page{size:A4;margin:18mm}body{font:12px/1.6 system-ui;color:#163047;max-width:1000px;margin:40px auto;padding:0 24px}h1{font-size:30px;line-height:1.2}h2{font-size:18px;border-bottom:1px solid #ccd8e0;padding-bottom:8px}small{color:#526775}pre{font:10px/1.6 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere}section{break-inside:auto;margin:30px 0}.seal{padding:14px;background:#edf7f4;border-left:4px solid #16735c}header{border-top:6px solid #16735c;padding-top:20px}table{width:100%;border-collapse:collapse;font-size:10px;table-layout:fixed}th{text-align:left;background:#eaf0f3}td,th{padding:9px 7px;border-bottom:1px solid #dbe3e8;vertical-align:top;overflow-wrap:anywhere}tr{break-inside:avoid}a{color:#16735c}details{margin-top:32px}</style></head><body><header><small>TESTIMPRINT / IMMUTABLE RELEASE EVIDENCE</small><h1>${escape(snapshot.release.name)}</h1><p>${escape(snapshot.release.status)} · captured ${escape(snapshot.capturedAt)}</p></header><div class="seal">Snapshot SHA-256: ${escape(snapshot.hash)}<br>Artifact references require workspace authentication. Export contains no raw screenshots, credentials, or public share links.</div>${section("Canonical release readiness", snapshot.readiness)}${planTables}<section><h2>Logical run verdicts</h2>${table(["Run", "Execution", "Quality verdict", "Device cohort"], runRows.map((run) => [escape(run.id), escape(run.status), `${escape(run.verdict?.status || "unavailable")}<br>${escape(run.verdict?.reasons.join(", ") || "")}`, escape(run.deviceProfileKey)]))}</section>${section("Requirement coverage", snapshot.requirements)}${artifacts}<details open><summary>Frozen definitions and execution provenance</summary>${section("Case definitions", snapshot.plans)}${section("Run attempts", snapshot.runs)}</details></body></html>`;
}
export async function createReleasePack(workspaceId: string, userId: string, releaseId: string) {
  const release = await getReleaseDetail(workspaceId, releaseId);
  if (!["released", "archived"].includes(release.status)) fail(409, "Lock the release before sealing its evidence pack.");
  const details = await Promise.all(release.plans.filter((plan) => plan.status !== "archived").map((plan) => getPlanDetail(workspaceId, plan.id)));
  const roots = [...new Set(details.flatMap((plan) => plan.cases.flatMap((entry) => entry.runEvidence.flatMap((row) => [row.id, row.effectiveRunId]))).filter((value): value is string => !!value))];
  const attempts = await prisma.run.findMany({ where: { workspaceId, id: { in: roots } }, take: 2001 });
  let frontier = roots;
  const seen = new Set(roots);
  while (frontier.length && attempts.length <= 2000) {
    const next = await prisma.run.findMany({ where: { workspaceId, retryOfId: { in: frontier }, id: { notIn: [...seen] } }, take: 2001 });
    attempts.push(...next); frontier = next.map((run) => run.id); frontier.forEach((runId) => seen.add(runId));
  }
  if (attempts.length > 2000 || details.reduce((sum, plan) => sum + plan.cases.length, 0) > 5000) fail(413, "This release is too large for one pack. Split its test plans.");
  const secrets = await workspaceSecrets(workspaceId);
  const runs = await Promise.all(attempts.map(async (run) => {
    const verdict = await getQualityVerdict(workspaceId, run.id);
    return { id: run.id, rootRunId: verdict?.rootRunId || run.id, retryOfId: run.retryOfId, attempt: run.attempt, flowId: run.flowId, definitionRevisionId: run.definitionRevisionId, definitionHash: readExecutionDefinition(run.executionDefinition)?.flow.definitionHash || null, status: run.status, qualityFinalizedAt: run.qualityFinalizedAt, verdict, deviceProfileKey: run.deviceProfileKey, browser: run.browser, createdAt: run.createdAt, finishedAt: run.finishedAt };
  }));
  const manualEventIds = [...new Set(details.flatMap((plan) => plan.cases.flatMap((entry) => entry.evidence.flatMap((url) => { const match = /^\/api\/team-lab\/evidence\/([A-Za-z0-9_-]+)$/.exec(url); return match ? [match[1]] : []; }))))];
  const manualEvents = manualEventIds.length ? await prisma.labEvent.findMany({ where: { id: { in: manualEventIds }, workspaceId, kind: "evidence" } }) : [];
  const manualArtifacts = new Map(manualEvents.map((event) => [decode<{ artifactId: string }>(event).artifactId, event.id]));
  const artifacts = (await prisma.artifact.findMany({ where: { workspaceId, OR: [{ runId: { in: attempts.map((run) => run.id) } }, { id: { in: [...manualArtifacts.keys()] }, category: "manual-evidence" }] }, take: 5001 })).map((artifact) => ({ id: artifact.id, runId: artifact.runId, category: artifact.category, checksum: artifact.checksum, byteSize: artifact.byteSize, expiresAt: artifact.expiresAt, url: manualArtifacts.has(artifact.id) ? `/api/team-lab/evidence/${manualArtifacts.get(artifact.id)}` : `/api/runs/${artifact.runId}/artifacts/${artifact.id}/download` }));
  if (artifacts.length > 5000) fail(413, "This release has too many artifacts for one pack.");
  const raw = { schemaVersion: 1, release: { id: release.id, name: release.name, status: release.status, updatedAt: release.updatedAt }, capturedAt: new Date().toISOString(),
    readiness: release.securityGate ? { ...release.readiness, securityGate: release.securityGate } : release.readiness,
    plans: details.map((plan) => ({ id: plan.id, name: plan.name, readiness: plan.readiness, cases: plan.cases.map((entry) => ({ id: entry.id, testCaseId: entry.testCaseId, definitionHash: entry.definitionHash, testCaseRevisionId: entry.testCaseRevisionId, definition: entry.definition, effectiveStatus: entry.effectiveStatus, evidence: entry.evidence.filter((url) => /^\/api\/team-lab\/evidence\/[A-Za-z0-9_-]+$/.test(url)), stepResults: entry.stepResults, runEvidence: entry.runEvidence, completedAt: entry.completedAt })) })), requirements: release.requirements.map((requirement) => ({ id: requirement.id, key: requirement.key, title: requirement.title, coverage: requirement.coverage, cases: requirement.cases.map((entry) => ({ testCaseId: entry.testCaseId, definitionHash: entry.definitionHash, status: entry.status, planEvidence: entry.planEvidence })) })), runs, artifacts };
  // Normalize Date instances before the recursive text redactor.
  const body = redactSnapshotValue(JSON.parse(JSON.stringify(raw)) as typeof raw, secrets);
  const snapshot = { ...body, hash: definitionHash(body) }, html = renderReleasePack({ ...snapshot, requirements: snapshot.requirements, plans: snapshot.plans });
  return prisma.$transaction(async (tx) => {
    const current = await tx.release.findFirst({ where: { id: releaseId, workspaceId, updatedAt: release.updatedAt, status: release.status } });
    if (!current) fail(409, "The release changed while the evidence pack was being built.");
    return tx.labRecord.create({ data: { workspaceId, createdById: userId, kind: TEAM_KINDS.pack, name: release.name, status: "sealed", data: bounded({ snapshot, html, htmlHash: createHash("sha256").update(html).digest("hex") }) } });
  });
}

export async function publicTeamRecord(record: LabRecord) {
  if (record.kind === TEAM_KINDS.draft) return publicDraft(record);
  const data = decode<Json>(record);
  if (record.kind === TEAM_KINDS.companion) return { ...record, data: { ...publicCompanion(record), tokenHash: undefined } };
  if (record.kind === TEAM_KINDS.pack) return { ...record, data: { snapshot: data.snapshot, htmlHash: data.htmlHash } };
  return serializeLabRecord(record);
}
