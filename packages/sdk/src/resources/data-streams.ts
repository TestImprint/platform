import type { TestImprintClient } from "../client.js";
import type { DataOverview, DataConnectionInput, DataCheckInput, DataJob, PlatformRecord } from "../types.js";
export class DataStreamsResource {
  constructor(private client: TestImprintClient) {}
  overview(): Promise<DataOverview> { return this.client.request("GET", "/api/data-streams"); }
  createConnection(input: DataConnectionInput): Promise<PlatformRecord> { return this.client.request("POST", "/api/data-streams/connections", { body: input }); }
  probeConnection(id: string): Promise<{ available: boolean; driver: string; checkedAt: string }> { return this.client.request("POST", `/api/data-streams/connections/${encodeURIComponent(id)}/probe`); }
  createCheck(input: DataCheckInput): Promise<PlatformRecord> { return this.client.request("POST", "/api/data-streams/checks", { body: input }); }
  startJob(checkId: string): Promise<DataJob> { return this.client.request("POST", "/api/data-streams/jobs", { body: { checkId } }); }
  job(id: string): Promise<DataJob> { return this.client.request("GET", `/api/data-streams/jobs/${encodeURIComponent(id)}`); }
  cancelJob(id: string): Promise<DataJob> { return this.client.request("POST", `/api/data-streams/jobs/${encodeURIComponent(id)}/cancel`); }
}
