import type { TestImprintClient } from "../client.js";
import type { PlatformHealth, PlatformSearch } from "../types.js";
export class PlatformResource {
  constructor(private client: TestImprintClient) {}
  health(): Promise<PlatformHealth> { return this.client.request("GET", "/api/platform-workbench/health"); }
  search(q: string): Promise<PlatformSearch> { return this.client.request("GET", "/api/platform-workbench/search", { query: { q } }); }
  recover(action: "execution-claims" | "data-jobs" | "device-leases"): Promise<{ reconciled: boolean; action: string; checkedAt: string }> { return this.client.request("POST", "/api/platform-workbench/recover", { body: { action } }); }
}
