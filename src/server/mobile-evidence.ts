import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { MobileEvidence } from "../lib/mobile/types";
import { redactMobileText } from "../lib/mobile/runtime";
import { mobileEvidenceStore, MOBILE_FILE_MAX_BYTES, MOBILE_RUN_MAX_BYTES } from "./device-lab";
import { prisma } from "./db";
import { findBaselineDetailsForStep, diffAgainstBaseline } from "./visual-diff";
import { readStoredImage, writeStepDiff } from "./screenshot-storage";
import { persistRunObservation } from "./run-observations";
import { evidenceTimeMetadata, type EvidenceAttachment } from "../lib/snapshots";

type OwnedWrite = <T>(write: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>;
export async function persistMobileEvidence(runId: string, workspaceId: string, token: string, evidence: MobileEvidence, secrets: string[], write: OwnedWrite) {
  if (evidence.category === "dom-snapshot" || evidence.category === "execution-events") {
    const artifact = await persistRunObservation(runId, workspaceId, token, evidence as EvidenceAttachment, secrets, write);
    return { artifactId: artifact.id, reference: artifact.key };
  }
  let bytes = Buffer.from(evidence.data, evidence.encoding === "base64" ? "base64" : "utf8");
  if (!bytes.length || bytes.length > MOBILE_FILE_MAX_BYTES) throw new Error("Mobile evidence is limited to 8MB per artifact.");
  if (["device-log", "page-source"].includes(evidence.category)) bytes = Buffer.from(redactMobileText(bytes.toString("utf8"), secrets));
  const hash = createHash("sha256").update(token).digest("hex");
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const fileName = evidence.fileName.replace(/[^A-Za-z0-9._-]/g, "_");
  const key = `${workspaceId}/${runId}/mobile/${hash.slice(0, 16)}/${evidence.category}-${evidence.stepIndex ?? "run"}-${checksum.slice(0, 20)}-${randomUUID()}-${fileName}`;
  const stored = await mobileEvidenceStore().put(key, bytes, evidence.mimeType);
  try {
    const artifact = await write(async (tx) => {
      const total = await tx.artifact.aggregate({ where: { runId, workspaceId, category: { in: ["screenshot", "video", "device-log", "page-source"] } }, _sum: { byteSize: true } });
      if ((total._sum.byteSize || 0) + stored.byteSize > MOBILE_RUN_MAX_BYTES) throw new Error("Mobile evidence is limited to 40MB per run.");
      return tx.artifact.upsert({ where: { provider_key: { provider: stored.provider, key: stored.key } }, update: {}, create: { runId, workspaceId, provider: stored.provider, key: stored.key, byteSize: stored.byteSize, checksum: stored.checksum, category: evidence.category, mimeType: evidence.mimeType, metadata: JSON.stringify({ fileName, stepIndex: evidence.stepIndex, stepId: evidence.stepId, reference: stored.reference, claimTokenHash: hash, redacted: evidence.redacted === true, ...evidenceTimeMetadata(evidence.metadata) }), expiresAt: new Date(Date.now() + 90 * 86_400_000) } });
    });
    return { artifactId: artifact.id, reference: stored.reference };
  } catch (error) { await mobileEvidenceStore().delete(stored.reference); throw error; }
}

/** Mobile screenshots use the same exact device/browser/environment baseline rules as browser runs. */
export async function mobileStepVisuals(run: { id: string; workspaceId: string; flowId: string; environment: string; browser: string; deviceProfileKey: string }, token: string, steps: Array<{ stepIndex: number; stepId: string }>, write: OwnedWrite) {
  const artifacts = await prisma.artifact.findMany({ where: { runId: run.id, workspaceId: run.workspaceId, category: "screenshot" }, orderBy: { createdAt: "desc" } });
  const hash = createHash("sha256").update(token).digest("hex");
  const visuals = new Map<number, { screenshotPath: string; diffPath?: string; diffPercent?: number; diffPixels?: number }>();
  for (const step of steps) {
    const artifact = artifacts.find((item) => { try { const metadata = JSON.parse(item.metadata); return metadata.stepIndex === step.stepIndex && metadata.stepId === step.stepId && metadata.claimTokenHash === hash; } catch { return false; } });
    if (!artifact) continue;
    const metadata = JSON.parse(artifact.metadata);
    const path = typeof metadata.reference === "string" ? metadata.reference : artifact.provider === "s3" ? `s3://${process.env.S3_BUCKET}/${artifact.key}` : artifact.key;
    const visual: { screenshotPath: string; diffPath?: string; diffPercent?: number; diffPixels?: number } = { screenshotPath: path };
    try {
      const baseline = await findBaselineDetailsForStep(run.flowId, run.workspaceId, run.id, step.stepId, step.stepIndex, run.environment, run.browser, run.deviceProfileKey);
      const diff = await diffAgainstBaseline(await readStoredImage(path), baseline?.path || null, baseline?.ignoreRegions || []);
      if (diff.kind === "ok") {
        const file = await writeStepDiff(run.workspaceId, run.id, step.stepIndex, diff.diffPng, token);
        await write(async (tx) => tx.artifact.upsert({ where: { provider_key: { provider: file.provider, key: file.key } }, update: {}, create: { runId: run.id, workspaceId: run.workspaceId, provider: file.provider, key: file.key, byteSize: file.byteSize, checksum: file.checksum, category: "visual-diff", mimeType: "image/png", metadata: JSON.stringify({ stepIndex: step.stepIndex, stepId: step.stepId, claimTokenHash: hash }), expiresAt: new Date(Date.now() + 90 * 86_400_000) } }));
        visual.diffPath = file.relPath; visual.diffPercent = diff.percentChanged; visual.diffPixels = diff.pixelsChanged;
      }
    } catch { /* Original evidence remains available if a historical baseline is missing. */ }
    visuals.set(step.stepIndex, visual);
  }
  return visuals;
}
