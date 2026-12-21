import { assessmentProfiles, assessmentRuleId, assessmentRules, type AssessmentProfile } from "./security-assessment";
import { HAR_SCOPE_VERSION, readSecurityReport, RESPONSE_SCOPE_VERSION, SECURITY_CHECKS, type SecurityCheck } from "./security-policy";
import type { SecurityReportSummary } from "./security-reports";

export function summarizeAssessment(
  format: "har" | "run-checks",
  raw: unknown,
  profile: AssessmentProfile | "run",
  scopeKey: string | null,
  identify: (...parts: string[]) => string,
): SecurityReportSummary {
  if (scopeKey !== null && !/^[a-f0-9]{64}$/.test(scopeKey)) throw new Error("Invalid assessment scope.");
  if (format === "har" && profile === "run" || format === "run-checks" && profile !== "run") {
    throw new Error("Assessment source and profile do not match.");
  }
  const report = readSecurityReport(raw);
  if (!report || report.documents + report.apiResponses === 0 ||
      report.documents + report.apiResponses > 20_000 ||
      report.checks.some(row => row.unavailable > 0)) {
    throw new Error("Complete response checks are required.");
  }
  const applicable = report.checks.filter(row =>
    report.documents > 0 || SECURITY_CHECKS.find(check => check.id === row.id)?.scope === "all");
  if (!applicable.length || applicable.some(row => row.passed + row.failed === 0)) {
    throw new Error("The selected checks need observed responses.");
  }
  if (profile !== "run") {
    const expected = assessmentProfiles[profile];
    if (!expected || expected.requiresDocument && report.documents === 0 ||
        profile === "api" && (report.documents !== 0 || report.apiResponses === 0) ||
        expected.checks.length !== report.checks.length ||
        !expected.checks.every(id => report.checks.some(row => row.id === id))) {
      throw new Error("Assessment checks do not match the selected profile.");
    }
  }
  const checkIds = report.checks.map(row => row.id).sort();
  let coverageKey: string | undefined;
  if (scopeKey && format === "har") {
    coverageKey = identify(`coverage-v${HAR_SCOPE_VERSION}`, format, profile, scopeKey,
      String(report.documents), String(report.apiResponses), ...checkIds);
  } else if (scopeKey && report.observedScope) {
    coverageKey = identify(`run-coverage-v${RESPONSE_SCOPE_VERSION}`, scopeKey, report.observedScope,
      String(report.documents), String(report.apiResponses), ...checkIds);
  }
  const counts: SecurityReportSummary["counts"] = { critical: 0, high: 0, moderate: 0, low: 0, info: 0 };
  const findings = applicable.filter(row => row.failed > 0).map(row => {
    const id = row.id as SecurityCheck;
    const severity = assessmentRules[id].severity;
    counts[severity]++;
    return {
      id: assessmentRuleId(id), severity, failedResponses: row.failed,
      ...(coverageKey && { fingerprint: identify(format, coverageKey, id) }),
    };
  });
  const order = ["critical", "high", "moderate", "low", "info"];
  findings.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
  return {
    format, total: findings.length, counts, findings, truncated: false, coverageKey,
    ...(format === "run-checks" && coverageKey ? { runScopeVersion: RESPONSE_SCOPE_VERSION } : {}),
    ...(format === "har" && coverageKey ? { harScopeVersion: HAR_SCOPE_VERSION } : {}),
    assessment: {
      profile, documents: report.documents, apiResponses: report.apiResponses,
      checkedRules: applicable.length, passedRules: applicable.length - findings.length,
    },
  };
}
