import type { TestImprintClient } from "../client.js";
import type { ImportedReportSummary, ReportBatch } from "../types.js";
export class ReportsResource {
  constructor(private client: TestImprintClient) {}
  listImports(): Promise<{ items: ImportedReportSummary[] }> { return this.client.request("GET", "/api/reports/imports"); }
  batches(suiteId: string): Promise<{ items: ReportBatch[] }> { return this.client.request("GET", `/api/reports/suites/${encodeURIComponent(suiteId)}/batches`); }
  runJUnit(runId: string): Promise<string> { return this.client.request("GET", `/api/reports/runs/${encodeURIComponent(runId)}/junit`, { headers: { Accept: "application/xml" }, responseType: "text", maxBytes: 10 * 1024 * 1024 }); }
  suiteJUnit(suiteId: string, batchId: string): Promise<string> { if (!batchId) throw new Error("A suite batch ID is required; list it with reports.batches(suiteId)."); return this.client.request("GET", `/api/reports/suites/${encodeURIComponent(suiteId)}/junit`, { query: { batchId }, headers: { Accept: "application/xml" }, responseType: "text", maxBytes: 10 * 1024 * 1024 }); }
}
