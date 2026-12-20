import { createHmac } from "node:crypto";
import type { LabRecord } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import type { SecurityReportSummary } from "../lib/security-reports";
import { VULNERABILITY_THRESHOLDS } from "../lib/security-policy";
import type { SecurityNetworkScanResult } from "../lib/security-network-scan";
import { getAuthSecret } from "./config";
import { prisma } from "./db";
import { getQualityPolicy } from "./quality-intelligence";

function networkReport(workspaceId: string, configHash: string, result: SecurityNetworkScanResult): SecurityReportSummary {
  if (!Array.isArray(result.observations) || !Array.isArray(result.findings) ||
      result.observations.length < 1 || result.observations.length > 128 ||
      result.summary.addresses * result.summary.portsPerAddress !== result.observations.length ||
      result.summary.open + result.summary.closed + result.summary.filtered !== result.observations.length ||
      new Set(result.observations.map(item => `${item.address}:${item.port}`)).size !== result.observations.length ||
      result.summary.open !== result.observations.filter(item => item.status === "open").length ||
      result.summary.closed !== result.observations.filter(item => item.status === "closed").length ||
      result.summary.filtered !== result.observations.filter(item => item.status === "filtered").length ||
      result.summary.tlsChecked !== result.observations.filter(item => item.tls).length ||
      result.summary.findings !== result.findings.length) {
    throw new Error("Network scan coverage could not be verified.");
  }
  const key = createHmac("sha256", getAuthSecret()).update("security-reports/v1/" + workspaceId).digest();
  const identify = (...parts: string[]) => createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
  const coverageKey = identify("network-scope-v1", result.targetId, configHash);
  const addresses = [...new Set(result.observations.map(item => item.address))].sort();
  if (addresses.length !== result.summary.addresses) throw new Error("Network scan endpoint coverage is incomplete.");
  const severities = ["critical", "high", "moderate", "low", "info"] as const;
  const counts = { critical: 0, high: 0, moderate: 0, low: 0, info: 0 };
  const findings = result.findings.map(finding => {
    const endpoint = addresses.indexOf(finding.address) + 1;
    if (!endpoint || !Number.isInteger(finding.port) || finding.port < 1 || finding.port > 65535 ||
        !/^[A-Z0-9_-]{1,80}$/.test(finding.id) || !severities.includes(finding.severity)) {
      throw new Error("Network scan returned an invalid finding.");
    }
    counts[finding.severity]++;
    return {
      id: `${finding.id} · port ${finding.port} · endpoint ${endpoint}`,
      severity: finding.severity,
      fingerprint: identify("network-finding-v1", coverageKey, finding.id, finding.address, String(finding.port)),
      affectedHosts: 1,
    };
  });
  findings.sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity) || a.id.localeCompare(b.id));
  const coverageComplete = result.summary.filtered === 0 &&
    result.observations.every(item => item.status !== "filtered" && item.tls?.status !== "unavailable");
  return { format: "network", total: findings.length, counts, findings: findings.slice(0, 100),
    truncated: findings.length > 100, hostCount: addresses.length, coverageKey, coverageComplete };
}

export async function finalizeSecurityNetworkScanJob(
  job: LabRecord,
  current: LabRecord,
  operationId: string,
  configHash: string,
  result: SecurityNetworkScanResult,
  safeResult: unknown,
) {
  const summary = networkReport(job.workspaceId, configHash, result);
  const policy = await getQualityPolicy(job.workspaceId);
  const threshold = VULNERABILITY_THRESHOLDS.find(value => value === policy.vulnerabilityThreshold) ?? "high";
  const blocking = VULNERABILITY_THRESHOLDS.slice(1, VULNERABILITY_THRESHOLDS.indexOf(threshold) + 1)
    .reduce((count, severity) => severity === "report" ? count : count + summary.counts[severity], 0);
  const reportStatus = blocking ? "failed" : threshold === "report" || !summary.coverageComplete ? "reported" : "passed";
  const state = JSON.parse(current.data) as Record<string, unknown>;
  return prisma.$transaction(async tx => {
    const report = await tx.labRecord.create({ data: {
      workspaceId: job.workspaceId, kind: "security-report", parentId: job.id,
      name: `Network scan ${coverageAlias(summary.coverageKey)}`, status: reportStatus,
      createdById: job.createdById,
      data: JSON.stringify({ ...summary, commitSha: null, threshold, blocking }),
    } });
    const updated = await tx.labRecord.updateMany({
      where: { id: job.id, workspaceId: job.workspaceId, kind: "quality-lab-job", version: current.version,
        status: "running", expiresAt: { gt: new Date() }, data: { contains: operationId } },
      data: { status: "completed", expiresAt: null, version: { increment: 1 },
        data: JSON.stringify({ ...state, result: safeResult, reportId: report.id, finishedAt: new Date().toISOString() }) },
    });
    if (!updated.count) throw new HTTPException(409, { message: "Network scan execution ownership changed." });
    return tx.labRecord.findUniqueOrThrow({ where: { id: job.id } });
  });
}

function coverageAlias(key: string | undefined) {
  if (!key || !/^[a-f0-9]{64}$/.test(key)) throw new Error("Network scan coverage key is missing.");
  return key.slice(0, 12);
}
