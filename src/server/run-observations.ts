import { createHash, randomUUID } from "node:crypto";
import type { Artifact, Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";
import { createArtifactStore } from "./artifact-storage";
import { prisma } from "./db";
import { readExecutionDefinition } from "./definitions";
import { isStepSnapshot, redactSnapshotText, type EvidenceAttachment, type StepSnapshot } from "../lib/snapshots";

export const OBSERVATION_MAX_BYTES = 2 * 1024 * 1024;
export const OBSERVATION_RUN_MAX_BYTES = 32 * 1024 * 1024;
const store = () => createArtifactStore({ namespace: "screenshots", localRoot: process.env.SCREENSHOT_DIR || `${process.cwd()}/var/screenshots`, localReference: "relative" });
const gzipAsync = promisify(gzip), gunzipAsync = promisify(gunzip);
export const executionEventSchema = z.object({
  id: z.string().min(1).max(200), elapsedMs: z.number().finite().nonnegative().max(7 * 86_400_000), timestamp: z.string().datetime(),
  kind: z.enum(["step", "console", "error", "request", "navigation", "quality", "capture", "device", "api"]),
  level: z.enum(["info", "warning", "error"]), message: z.string().max(5000), stepIndex: z.number().int().min(0).max(10000).optional(), stepId: z.string().max(300).optional(), phase: z.enum(["before", "after"]).optional(),
  data: z.record(z.string().max(100), z.union([z.string().max(5000), z.number().finite(), z.boolean(), z.null()])).refine((value) => Object.keys(value).length <= 40).optional(),
}).strict();
const eventChunkSchema = z.object({ schemaVersion: z.literal(1), startedAt: z.string().datetime(), events: z.array(executionEventSchema).max(3000) }).strict();
export const observationAttachmentSchema = z.object({ category: z.enum(["dom-snapshot", "execution-events"]), mimeType: z.literal("application/json"), fileName: z.string().min(1).max(200), data: z.string().max(OBSERVATION_MAX_BYTES), encoding: z.literal("utf8"), stepIndex: z.number().int().min(0).max(10000).optional(), stepId: z.string().max(300).optional(), metadata: z.record(z.string(), z.unknown()).optional(), redacted: z.boolean().optional() }).strict();
type OwnedWrite = <T>(action: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>;

export function publicObservationMetadata(artifact: Pick<Artifact, "id" | "category" | "metadata" | "byteSize" | "createdAt" | "expiresAt">): Record<string, unknown> & { id: string; category: string; byteSize: number; createdAt: Date; expiresAt: Date | null } {
  let metadata: Record<string, unknown> = {}; try { metadata = JSON.parse(artifact.metadata); } catch { /* Legacy metadata. */ }
  const { claimTokenHash: _claim, reference: _reference, ...safe } = metadata;
  return { id: artifact.id, category: artifact.category, byteSize: artifact.byteSize, createdAt: artifact.createdAt, expiresAt: artifact.expiresAt, ...safe };
}

/** Runtime-provided DOM is a passive tree; provenance and retention always come from the owned run. */
export async function persistRunObservation(runId: string, workspaceId: string, token: string, raw: EvidenceAttachment, secrets: string[], write: OwnedWrite) {
  const evidence = observationAttachmentSchema.parse(raw);
  if (Buffer.byteLength(evidence.data) > OBSERVATION_MAX_BYTES) throw new HTTPException(413, { message: "Snapshots and event chunks are limited to 2MB each." });
  let value: unknown;
  try { value = JSON.parse(evidence.data); } catch { throw new HTTPException(400, { message: "Observation content must be valid JSON." }); }
  const run = await prisma.run.findFirst({ where: { id: runId, workspaceId }, select: { id: true, attempt: true, flowId: true, executionDefinition: true, definitionRevisionId: true, deviceProfileKey: true, browser: true, environmentId: true, environment: true, mobileTarget: true, appBuildId: true } });
  if (!run) throw new HTTPException(404, { message: "Run not found." });
  const definition = readExecutionDefinition(run.executionDefinition);
  if (!definition) throw new HTTPException(400, { message: "Observation requires a captured execution definition." });
  const matchesStep = (stepIndex?: number, stepId?: string) => stepIndex === undefined && stepId === undefined || stepIndex !== undefined && definition.steps[stepIndex]?.id === stepId;
  if (!matchesStep(evidence.stepIndex, evidence.stepId)) throw new HTTPException(400, { message: "Observation step does not match the captured execution plan." });
  let specific: Record<string, unknown>;
  if (evidence.category === "dom-snapshot") {
    if (!isStepSnapshot(value) || !matchesStep(value.stepIndex, value.stepId) || value.stepIndex !== evidence.stepIndex || value.stepId !== evidence.stepId) throw new HTTPException(400, { message: "Snapshot tree or frozen step reference is invalid." });
    specific = { stepIndex: value.stepIndex, stepId: value.stepId, phase: value.phase, kind: value.kind, elapsedMs: value.elapsedMs, capturedAt: value.capturedAt, nodeCount: value.nodes.length, truncated: value.truncated };
  } else {
    const parsed = eventChunkSchema.safeParse(value);
    if (!parsed.success || parsed.data.events.some((event) => !matchesStep(event.stepIndex, event.stepId))) throw new HTTPException(400, { message: "Timeline event or frozen step reference is invalid." });
    value = parsed.data;
    specific = { eventCount: parsed.data.events.length, elapsedMs: parsed.data.events[0]?.elapsedMs ?? 0, endElapsedMs: parsed.data.events.at(-1)?.elapsedMs ?? 0 };
  }
  const scrub = (text: string) => redactSnapshotText(text, secrets);
  if (evidence.category === "dom-snapshot") {
    const snapshot = value as StepSnapshot;
    value = { ...snapshot, title: scrub(snapshot.title), url: scrub(snapshot.url), warnings: snapshot.warnings.map(scrub), nodes: snapshot.nodes.map((node) => ({ ...node, ...(node.text !== undefined ? { text: scrub(node.text) } : {}), ...(node.selector !== undefined ? { selector: scrub(node.selector) } : {}), attrs: Object.fromEntries(Object.entries(node.attrs).map(([key, text]) => [key, scrub(text)])), children: node.children.map((child) => typeof child === "string" ? scrub(child) : child) })) };
  } else {
    const chunk = eventChunkSchema.parse(value);
    value = { ...chunk, events: chunk.events.map((event) => ({ ...event, message: scrub(event.message), ...(event.data ? { data: Object.fromEntries(Object.entries(event.data).map(([key, entry]) => [key, typeof entry === "string" && !["action", "status", "method", "resourceType"].includes(key) ? scrub(entry) : entry])) } : {}) })) };
  }
  const json = JSON.stringify(value);
  const bytes = Buffer.from(json); if (bytes.length > OBSERVATION_MAX_BYTES) throw new HTTPException(413, { message: "Redacted observation exceeds its size limit." });
  const hash = createHash("sha256").update(token).digest("hex");
  const compressed = await gzipAsync(bytes);
  const stored = await store().put(`${workspaceId}/${runId}/inspector/${hash.slice(0, 16)}-${randomUUID()}-${evidence.category}.json.gz`, compressed, "application/gzip");
  try {
    return await write(async (tx) => {
      const budget = await tx.artifact.aggregate({ where: { workspaceId, runId, category: { in: ["dom-snapshot", "execution-events"] } }, _sum: { byteSize: true }, _count: true });
      if ((budget._sum.byteSize || 0) + stored.byteSize > OBSERVATION_RUN_MAX_BYTES || budget._count >= 1000) throw new HTTPException(413, { message: "This run reached its snapshot and timeline storage budget." });
      return tx.artifact.create({ data: { workspaceId, runId, provider: stored.provider, key: stored.key, byteSize: stored.byteSize, checksum: stored.checksum, category: evidence.category, mimeType: "application/gzip", metadata: JSON.stringify({ schemaVersion: 1, compression: "gzip", uncompressedBytes: bytes.length, reference: stored.reference, claimTokenHash: hash, ...specific, attempt: run.attempt, flowId: run.flowId, definitionRevisionId: run.definitionRevisionId, definitionHash: definition.flow.definitionHash, deviceProfileKey: run.deviceProfileKey, browser: run.browser, environmentId: run.environmentId, appBuildId: run.appBuildId, redacted: true }), expiresAt: new Date(Date.now() + Math.max(1, definition.qualityPolicy.retentionDays) * 86_400_000) } });
    });
  } catch (error) { await store().delete(stored.reference); throw error; }
}

export async function readRunObservation(artifact: Pick<Artifact, "provider" | "key" | "byteSize" | "expiresAt" | "checksum">): Promise<unknown> {
  if (artifact.expiresAt && artifact.expiresAt <= new Date()) throw new HTTPException(410, { message: "This capture has expired." });
  if (artifact.byteSize > OBSERVATION_MAX_BYTES) throw new HTTPException(413, { message: "Capture is too large." });
  let bytes: Buffer;
  try { bytes = await store().get(artifact.provider === "s3" ? `s3://${process.env.S3_BUCKET}/${artifact.key}` : artifact.key); } catch { throw new HTTPException(404, { message: "Capture object is unavailable." }); }
  if (bytes.length > OBSERVATION_MAX_BYTES || artifact.checksum && createHash("sha256").update(bytes).digest("hex") !== artifact.checksum) throw new HTTPException(409, { message: "Capture integrity check failed." });
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try { bytes = await gunzipAsync(bytes, { maxOutputLength: OBSERVATION_MAX_BYTES }); } catch { throw new HTTPException(409, { message: "Capture compression or expanded size is invalid." }); }
  }
  try { return JSON.parse(bytes.toString("utf8")); } catch { throw new HTTPException(409, { message: "Capture content is invalid." }); }
}

export async function readStepSnapshot(artifact: Parameters<typeof readRunObservation>[0]): Promise<StepSnapshot> {
  const value = await readRunObservation(artifact);
  if (!isStepSnapshot(value)) throw new HTTPException(409, { message: "Stored snapshot tree is invalid." });
  return value;
}

export const parseEventChunk = (raw: unknown) => eventChunkSchema.parse(raw);
