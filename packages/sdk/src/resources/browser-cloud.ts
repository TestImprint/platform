import type { TestImprintClient } from "../client.js";
import type { BrowserCloudOverview, BrowserCloudProviderInput, BrowserCloudProviderUpdate, BrowserCloudTargetInput, BrowserCloudTargetUpdate, BrowserCloudResult, PlatformRecord } from "../types.js";
export class BrowserCloudResource {
  constructor(private client: TestImprintClient) {}
  overview(): Promise<BrowserCloudOverview> { return this.client.request("GET", "/api/browser-cloud"); }
  createProvider(input: BrowserCloudProviderInput): Promise<PlatformRecord> { return this.client.request("POST", "/api/browser-cloud/providers", { body: input }); }
  updateProvider(id: string, input: BrowserCloudProviderUpdate): Promise<PlatformRecord> { return this.client.request("PATCH", `/api/browser-cloud/providers/${encodeURIComponent(id)}`, { body: input }); }
  verifyProvider(id: string): Promise<PlatformRecord> { return this.client.request("POST", `/api/browser-cloud/providers/${encodeURIComponent(id)}/verify`); }
  createTarget(input: BrowserCloudTargetInput): Promise<PlatformRecord> { return this.client.request("POST", "/api/browser-cloud/targets", { body: input }); }
  updateTarget(id: string, input: BrowserCloudTargetUpdate): Promise<PlatformRecord> { return this.client.request("PATCH", `/api/browser-cloud/targets/${encodeURIComponent(id)}`, { body: input }); }
  archive(id: string, version: number): Promise<PlatformRecord> { return this.client.request("DELETE", `/api/browser-cloud/records/${encodeURIComponent(id)}`, { body: { version } }); }
  verifyLocal(providerId: string, localIdentifier: string): Promise<PlatformRecord> { return this.client.request("POST", `/api/browser-cloud/providers/${encodeURIComponent(providerId)}/local/verify`, { body: { localIdentifier } }); }
  disconnectLocal(providerId: string, localId: string): Promise<PlatformRecord> { return this.client.request("POST", `/api/browser-cloud/providers/${encodeURIComponent(providerId)}/local/${encodeURIComponent(localId)}/disconnect`); }
  syncRun(runId: string): Promise<BrowserCloudResult | null> { return this.client.request("POST", `/api/browser-cloud/runs/${encodeURIComponent(runId)}/sync`); }
  /** Only authenticated same-service routes are requested; provider credentials never reach callers. */
  artifact(runId: string, kind: string): Promise<Uint8Array> { return this.client.request("GET", `/api/browser-cloud/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(kind)}`, { responseType: "bytes", maxBytes: 40 * 1024 * 1024, headers: { Accept: "application/octet-stream" } }); }
}
