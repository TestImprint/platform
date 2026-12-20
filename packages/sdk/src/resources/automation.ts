import type { TestImprintClient } from "../client.js";
import type { AutomationBundleInput, AutomationPreview, AutomationPreviewInput, AutomationTarget } from "../types.js";
export class AutomationResource {
  constructor(private client: TestImprintClient) {}
  targets(): Promise<{ targets: AutomationTarget[] }> { return this.client.request("GET", "/api/automation/targets"); }
  preview(flowId: string, input: AutomationPreviewInput): Promise<AutomationPreview> { return this.client.request("POST", `/api/automation/flows/${encodeURIComponent(flowId)}/preview`, { body: input }); }
  /** Binary ZIP bytes; file paths and the frozen definition are validated by the server. */
  bundle(flowId: string, input: AutomationBundleInput): Promise<Uint8Array> { return this.client.request("POST", `/api/automation/flows/${encodeURIComponent(flowId)}/bundle`, { body: input, headers: { Accept: "application/zip" }, responseType: "bytes", maxBytes: 32 * 1024 * 1024 }); }
}
