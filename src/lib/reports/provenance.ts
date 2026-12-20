import { canonicalReportIssueType, canonicalReportProperty, previousNamespace } from "../product-namespace";
import type { ReportAttempt, ReportIssue, ReportProperty } from "./types";

type ReportProvenance = {
  properties?: ReportProperty[];
  issues?: ReportIssue[];
  attempts?: ReportAttempt[];
};

export function canonicalizeReportProvenance<T extends ReportProvenance>(report: T): T {
  if (!previousNamespace()) return report;

  const result = { ...report };
  if (result.properties) {
    result.properties = result.properties.map((item) => ({ ...item, name: canonicalReportProperty(item.name) }));
  }
  if (result.issues) {
    result.issues = result.issues.map((item) => ({ ...item, type: canonicalReportIssueType(item.type) }));
  }
  if (result.attempts) {
    result.attempts = result.attempts.map((item) => ({ ...item, type: canonicalReportIssueType(item.type) }));
  }
  return result;
}
