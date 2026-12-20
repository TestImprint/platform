import type { TestImprintClient } from "../client.js";
import type { QualityLabOverview, QualityLabJobInput, QualityLabJob, QualityPairwiseInput, QualityCoverageInput, QualityMutationImport, QualitySecurityImport, PlatformRecord } from "../types.js";
export class QualityLabResource {
  constructor(private client: TestImprintClient) {}
  overview(): Promise<QualityLabOverview> { return this.client.request("GET", "/api/quality-lab"); }
  pairwise(input: QualityPairwiseInput): Promise<PlatformRecord> { return this.client.request("POST", "/api/quality-lab/pairwise", { body: input }); }
  importCoverage(input: QualityCoverageInput): Promise<PlatformRecord> { return this.client.request("POST", "/api/quality-lab/coverage/import", { body: input }); }
  importMutations(input: QualityMutationImport): Promise<PlatformRecord> { return this.client.request("POST", "/api/quality-lab/mutations/import", { body: input }); }
  importSecurity(input: QualitySecurityImport): Promise<PlatformRecord> { return this.client.request("POST", "/api/quality-lab/security/import", { body: input }); }
  startJob(input: QualityLabJobInput): Promise<QualityLabJob> { return this.client.request("POST", "/api/quality-lab/jobs", { body: input }); }
  job(id: string): Promise<QualityLabJob> { return this.client.request("GET", `/api/quality-lab/jobs/${encodeURIComponent(id)}`); }
  cancelJob(id: string, version: number): Promise<QualityLabJob> { return this.client.request("POST", `/api/quality-lab/jobs/${encodeURIComponent(id)}/cancel`, { body: { version } }); }
  reproduce(id: string, failureIndex: number): Promise<QualityLabJob> { return this.client.request("POST", `/api/quality-lab/jobs/${encodeURIComponent(id)}/reproduce`, { body: { failureIndex } }); }
  pestMutationReporter(): Promise<string> { return this.client.request("GET", "/api/quality-lab/mutations/pest-reporter", { responseType: "text", maxBytes: 1024 * 1024, headers: { Accept: "text/plain" } }); }
}
