import type { LabRecord } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { getApprovedSecurityTargets } from "../lib/security-network-scan";
import { prisma } from "./db";
import { getLabRecord } from "./lab-records";
import { cancelQualityLabJob, createQualityLabJob, expireQualityLabJobs } from "./quality-lab";
import { decryptSecret } from "./secret-crypto";
import { approvedHash, revisionForTarget } from "./security-target-approval";

type ScanState = {
  jobKind?: string;
  encryptedInput?: string;
  reportId?: string;
  finishedAt?: string;
  result?: { summary?: { open?: number; filtered?: number; findings?: number }; gate?: { reasons?: string[] };
    observations?: Array<{ status?: string; tls?: { status?: string } }>; findings?: unknown[] };
};

function scanState(row: LabRecord) {
  const state = JSON.parse(row.data) as ScanState;
  if (state.jobKind !== "network-scan" || !state.encryptedInput) {
    throw new HTTPException(404, { message: "Network scan not found." });
  }
  const input = JSON.parse(decryptSecret(state.encryptedInput)) as { targetId: string };
  return { state, input };
}

function scanView(row: LabRecord, detail = false) {
  const { state, input } = scanState(row);
  const status = row.status === "error" || row.status === "interrupted" ? "failed"
    : row.status === "cancelled" ? "canceled"
    : row.status === "cancelling" ? "running" : row.status;
  return {
    id: row.id, version: row.version, targetId: input.targetId, targetName: row.name, status,
    createdAt: row.createdAt, ...(state.finishedAt && { completedAt: state.finishedAt }),
    ...(state.reportId && { reportId: state.reportId }),
    ...(state.result?.summary && { summary: {
      openPorts: state.result.summary.open ?? 0, findings: state.result.summary.findings ?? 0,
      coverageComplete: state.result.summary.filtered === 0 &&
        Array.isArray(state.result.observations) && state.result.observations.length > 0 &&
        state.result.observations.every(item => item.status !== "filtered" && item.tls?.status !== "unavailable"),
    } }),
    ...(status === "failed" && { error: state.result?.gate?.reasons?.[0] ?? "Scan did not complete." }),
    ...(detail && state.result?.observations && { observations: state.result.observations }),
    ...(detail && state.result?.findings && { findings: state.result.findings }),
  };
}

export function securityScanCapabilities(workspaceId: string) {
  const targets = getApprovedSecurityTargets(workspaceId, hash => revisionForTarget(workspaceId, hash));
  return { enabled: targets.length > 0, targets };
}

export async function listSecurityScans(workspaceId: string) {
  await expireQualityLabJobs(new Date(), workspaceId);
  const rows = await prisma.labRecord.findMany({ where: {
    workspaceId, kind: "quality-lab-job", data: { contains: '"jobKind":"network-scan"' },
  }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 });
  return { scans: rows.map(row => scanView(row)) };
}

export async function getSecurityScan(workspaceId: string, id: string) {
  await expireQualityLabJobs(new Date(), workspaceId);
  return { scan: scanView(await getLabRecord(workspaceId, "quality-lab-job", id), true) };
}

export async function createSecurityScan(workspaceId: string, actorId: string, targetId: string, targetConfigHash?: string) {
  const target = getApprovedSecurityTargets(workspaceId).find(item => item.id === targetId);
  if (!target) throw new HTTPException(404, { message: "Network scan target is not configured for this workspace." });
  approvedHash(workspaceId, targetId, targetConfigHash);
  const row = await createQualityLabJob(workspaceId, actorId, {
    kind: "network-scan", name: target.name, input: { targetId, authorized: true },
  });
  return { scan: { id: row.id, version: row.version, targetId, targetName: target.name, status: "queued" as const,
    createdAt: row.createdAt } };
}

export async function cancelSecurityScan(workspaceId: string, actorId: string, id: string, version: number) {
  const row = await getLabRecord(workspaceId, "quality-lab-job", id);
  scanState(row);
  await cancelQualityLabJob(workspaceId, actorId, id, version);
  return { scan: scanView(await getLabRecord(workspaceId, "quality-lab-job", id)) };
}
