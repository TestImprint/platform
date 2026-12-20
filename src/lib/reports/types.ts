export type ReportStatus = "passed" | "failed" | "error" | "skipped" | "timedOut";
export type ReportProperty = { name: string; value: string };
export type ReportIssue = { kind: "failure" | "error"; message?: string; type?: string; text?: string };
export type ReportAttempt = { status: "passed" | "failed" | "error"; duration?: number; message?: string; type?: string; text?: string };
export type ReportStep = { title?: string; status?: "passed" | "failed" | "skipped" | "pending"; duration?: number; errorMessage?: string; selector?: string; action?: string };
export type NormalizedReportTest = {
  testId: string; title: string; status: ReportStatus; suitePath: string[];
  classname?: string; file?: string; line?: number; assertions?: number; dataset?: string; duration?: number; timestamp?: string;
  properties?: ReportProperty[]; issues?: ReportIssue[]; stdout?: string; stderr?: string;
  attempts?: ReportAttempt[]; steps?: ReportStep[]; errorMessage?: string; errorStack?: string; retries?: number;
};
export type ReportSuite = { path: string[]; name: string; timestamp?: string; duration?: number; properties?: ReportProperty[]; stdout?: string; stderr?: string };
export type NormalizedReport = {
  projectId?: string; projectName?: string;
  schemaVersion: 1; format: "junit" | "json"; framework: string; reportId: string;
  generationId?: string; suiteName?: string; environment?: string; browser?: string; targetUrl?: string;
  metadata?: { name?: string; timestamp?: string; properties?: ReportProperty[]; suites?: ReportSuite[]; stdout?: string; stderr?: string };
  warnings?: string[]; results: NormalizedReportTest[];
};
export type JUnitParseOptions = { framework?: string; reportId?: string; generationId?: string; suiteName?: string; environment?: string; browser?: string; targetUrl?: string };
export type ReportSummary = { tests: number; passed: number; failures: number; errors: number; skipped: number; duration: number };
