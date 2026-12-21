import type { Prisma, Release } from "@prisma/client";
import { z } from "zod";
import type { ReleaseSecurityGate } from "../lib/release-api";
import { VULNERABILITY_THRESHOLDS } from "../lib/security-policy";
import { SARIF_PARSER_VERSION, SECURITY_REPORT_FORMATS } from "../lib/security-formats";
import { prisma } from "./db";

const commitSha = z.string().trim().regex(/^[a-f0-9]{7,64}$/i, "Enter the exact commit SHA used by CI.").toLowerCase();
export const releaseSecurityInput = z.object({
  commitSha,
  reportId: z.string().trim().min(1).max(128).nullable(),
}).strict().nullable();

const count = z.number().int().nonnegative().max(20_000);
const summary = z.object({
  format: z.enum(SECURITY_REPORT_FORMATS),
  sarifParserVersion: z.number().optional(),
  commitSha: commitSha.nullable(),
  threshold: z.enum(VULNERABILITY_THRESHOLDS),
  blocking: count,
  total: count,
  counts: z.object({ critical: count, high: count, moderate: count, low: count, info: count }),
});

// The pinned submission keeps its original threshold. Never silently replace it
// with the latest successful report, even for the same workspace and commit.
export async function readReleaseSecurity(
  release: Pick<Release, "workspaceId" | "securityCommitSha" | "securityReportId">,
  db: Prisma.TransactionClient = prisma,
): Promise<ReleaseSecurityGate | null> {
  const { workspaceId, securityCommitSha, securityReportId: reportId } = release;
  if (securityCommitSha === null && reportId === null) return null;
  const gate = { commitSha: securityCommitSha ?? "", reportId, report: null };
  if (!reportId) return { ...gate, status: "missing" };
  const row = await db.labRecord.findFirst({
    where: { id: reportId, workspaceId, kind: "security-report" },
    select: { name: true, status: true, data: true, createdAt: true },
  });
  if (!row) return { ...gate, status: "missing" };
  let value: unknown;
  try { value = JSON.parse(row.data); } catch { return { ...gate, status: "invalid" }; }
  const parsed = summary.safeParse(value);
  if (!parsed.success) return { ...gate, status: "invalid" };
  const { commitSha, threshold, blocking, total, counts, format } = parsed.data;
  if (format === "sarif" && parsed.data.sarifParserVersion !== SARIF_PARSER_VERSION) {
    return { ...gate, status: "invalid" };
  }
  if (!commitSha || commitSha !== securityCommitSha) return { ...gate, status: "mismatch" };

  // Counts describe every finding, even if only the first 100 labels are retained.
  const expected = VULNERABILITY_THRESHOLDS.slice(1, VULNERABILITY_THRESHOLDS.indexOf(threshold) + 1)
    .reduce((n, level) => level === "report" ? n : n + counts[level], 0);
  const status = threshold === "report" ? "reported" : blocking ? "failed" : "passed";
  if (Object.values(counts).reduce((n, value) => n + value, 0) !== total ||
      expected !== blocking || row.status !== status) return { ...gate, status: "invalid" };
  return {
    ...gate, status,
    report: { name: row.name, createdAt: row.createdAt.toISOString(), format, threshold, blocking, total },
  };
}
