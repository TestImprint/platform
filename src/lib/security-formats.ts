// Shared by the dashboard and server. Keep XML parsing out of the browser bundle.
// Older SARIF summaries lack the invocation evidence needed to re-evaluate a gate.
export const SARIF_PARSER_VERSION = 2;
export const SECURITY_REPORT_FORMATS = ["npm-audit", "sarif", "nessus", "har", "run-checks", "network"] as const;
export type SecurityReportFormat = typeof SECURITY_REPORT_FORMATS[number];
export const reportFormatNames: Record<SecurityReportFormat, string> = {
  "npm-audit": "npm audit",
  sarif: "SARIF",
  nessus: "Nessus",
  har: "HAR assessment",
  "run-checks": "Test run assessment",
  network: "Network scan",
};
