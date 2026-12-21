import type { SecurityReportSummary } from "./security-reports";
import { HAR_SCOPE_VERSION, RESPONSE_SCOPE_VERSION, type SecurityReport, type VulnerabilityThreshold } from "./security-policy";
import { SARIF_PARSER_VERSION, SARIF_SCOPE_VERSION } from "./security-formats";

export const levels = ["critical", "high", "moderate", "low", "info"] as const;
export type ImportedReport = SecurityReportSummary & {
  id: string;
  name: string;
  createdAt: string;
  commitSha: string | null;
  threshold: VulnerabilityThreshold;
  blocking: number;
  status: "reported" | "passed" | "failed";
};
export type RunEvidence = { id: string; flowName: string; createdAt: string; security: SecurityReport; eligible?: boolean };
export type ReportList = { threshold: VulnerabilityThreshold; reports: ImportedReport[] };
export type Change = "new" | "recurring" | "resolved" | "uncompared";
type Finding = ImportedReport["findings"][number];
export type Compared = Finding & { index: number; change: Change; previous?: Finding["severity"] };

export function sameSeries(report: ImportedReport, other: ImportedReport) {
  return report.name === other.name && report.format === other.format;
}

export function complete(report: ImportedReport) {
  if (report.format === "har" && report.harScopeVersion !== HAR_SCOPE_VERSION) return false;
  if (report.format === "run-checks" && report.runScopeVersion !== RESPONSE_SCOPE_VERSION) return false;
  // Keep older release pins valid without assuming their occurrence IDs
  // distinguish jobs that used the same driver and configuration.
  if (report.format === "sarif" &&
      (report.sarifParserVersion !== SARIF_PARSER_VERSION || report.sarifScopeVersion !== SARIF_SCOPE_VERSION)) return false;
  return report.coverageComplete !== false && typeof report.coverageKey === "string" && /^[a-f0-9]{64}$/.test(report.coverageKey) && !report.truncated && report.findings.length === report.total &&
    report.findings.every(f => f.fingerprint && /^[a-f0-9]{64}$/.test(f.fingerprint)) &&
    new Set(report.findings.map(f => f.fingerprint)).size === report.total;
}

// Never infer identity from a redacted display label or a position in a list.
export function compareReports(current: ImportedReport, base?: ImportedReport) {
  const skip = (reason: string) => ({
    reason, items: current.findings.map((f, index): Compared => ({ ...f, index, change: "uncompared" })),
  });
  if (!current.coverageKey || !complete(current)) return skip("Incomplete coverage or older report. Changes are unavailable.");
  if (!base) return skip("No earlier report with this name and format in recent history.");
  if (!sameSeries(current, base) || base.id === current.id || !base.coverageKey || !complete(base)) {
    return skip("The baseline is incomplete or incompatible. Changes are unavailable.");
  }
  if (current.coverageKey !== base.coverageKey) return skip("The tools or comparison key changed. Start a new baseline.");
  const previous = new Map(base.findings.map((f, i) => [f.fingerprint, { ...f, index: i }]));
  const items = current.findings.map((f, index): Compared => {
    const old = previous.get(f.fingerprint);
    previous.delete(f.fingerprint);
    return old ? { ...f, index, change: "recurring", previous: old.severity } : { ...f, index, change: "new" };
  });
  for (const old of previous.values()) items.push({ ...old, change: "resolved" });
  return { items, reason: null };
}

function cleanReport(report: ImportedReport) {
  const { id, name, format, commitSha, createdAt, threshold, status, total, counts, blocking, truncated, hostCount, assessment, coverageComplete } = report;
  return { id, name, format, commitSha, createdAt, threshold, status, total, counts, blocking, truncated,
    ...(hostCount !== undefined && { hostCount }), ...(assessment && { assessment }),
    ...(coverageComplete !== undefined && { coverageComplete }) };
}

type SarifReference = Pick<Finding, "occurrence" | "sourceRun" | "sourceResult"> & { reportItem?: number };

function sarifReference({ occurrence, sourceRun, sourceResult, index }: Compared): SarifReference {
  if (typeof occurrence === "string" && /^[a-f0-9]{12}$/.test(occurrence) &&
      typeof sourceRun === "number" && Number.isInteger(sourceRun) && sourceRun >= 1 && sourceRun <= 100 &&
      typeof sourceResult === "number" && Number.isInteger(sourceResult) && sourceResult >= 1 && sourceResult <= 20_000) {
    return { occurrence, sourceRun, sourceResult };
  }
  // Older imports have no original source positions. Use the same one-based
  // item number as the dashboard, local to the saved report.
  return { reportItem: index + 1 };
}

// Evidence is deliberately restricted to the visible summaries, excluding raw
// tool results, fingerprints, AI text, user details and private report contents.
export function evidenceSnapshot(workspaceId: string, runs: RunEvidence[], report?: ImportedReport, base?: ImportedReport) {
  const comparison = report && compareReports(report, base);
  return {
    schema: "testimprint.security-evidence.v1", workspaceId, exportedAt: new Date().toISOString(),
    report: report && cleanReport(report), baseline: base && cleanReport(base),
    comparison: comparison ? comparison.reason ?? "Compared" : "No imported report selected",
    findings: comparison?.items.map(item => {
      const { id, severity, change, previous, affectedHosts, failedResponses } = item;
      return { id, severity, change, previous,
        ...(report?.format === "sarif" && sarifReference(item)),
        ...(affectedHosts !== undefined && { affectedHosts }),
        ...(failedResponses !== undefined && { failedResponses }) };
    }) ?? [],
    recentWorkspaceRuns: runs.map(({ id, createdAt, security }) => ({
      id, createdAt, mode: security.mode, status: security.status, documents: security.documents,
      apiResponses: security.apiResponses, checks: security.checks.map(({ id, passed, failed, unavailable }) =>
        ({ id, passed, failed, unavailable })),
    })),
    scope: "Findings are redacted summaries. Resolved means absent in a complete selected report. Recent workspace runs are independent evidence. This export does not certify compliance.",
  };
}

export function evidenceCsv(evidence: ReturnType<typeof evidenceSnapshot>) {
  const rows: (string | number | undefined)[][] = [
    ["Type", "Evidence ID", "Date UTC", "Commit", "Policy", "Result", "Item", "Severity", "Change", "Previous severity",
      "Passed", "Failed", "Unavailable", "Count", "Blocking", "Truncated", "Comparison", "Coverage complete",
      "Occurrence", "Source run", "Source result", "Report item"],
  ];
  for (const [label, r] of [["Report", evidence.report], ["Baseline", evidence.baseline]] as const) {
    if (!r) continue;
    rows.push([label, r.id, r.createdAt, r.commitSha ?? "", r.threshold, r.status, r.format, "", "", "", "", "", "",
      r.total, r.blocking, String(r.truncated), evidence.comparison,
      r.coverageComplete === undefined ? "" : String(r.coverageComplete)]);
    for (const level of levels) rows.push(["Severity", r.id, r.createdAt, r.commitSha ?? "", r.threshold, r.status, r.format, level,
      "", "", "", "", "", r.counts[level]]);
  }
  for (const f of evidence.findings) {
    const r = f.change === "resolved" ? evidence.baseline : evidence.report;
    rows.push(["Finding", r?.id, r?.createdAt, r?.commitSha ?? "", r?.threshold, r?.status, f.id, f.severity, f.change, f.previous,
      "", "", "", "", "", "", "", "", f.occurrence, f.sourceRun, f.sourceResult, f.reportItem]);
  }
  for (const run of evidence.recentWorkspaceRuns) {
    rows.push(["Run", run.id, run.createdAt, "", run.mode, run.status]);
    for (const c of run.checks) rows.push(["Check", run.id, run.createdAt, "", run.mode, run.status, c.id, "", "", "",
      c.passed, c.failed, c.unavailable]);
  }
  const escape = (value: string | number | undefined) => {
    const s = String(value ?? "");
    return '"' + (/^\s*[=+\-@]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
  };
  return rows.map(row => rows[0].map((_, i) => escape(row[i])).join(",")).join("\r\n") + "\r\n";
}
