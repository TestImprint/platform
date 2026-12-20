import type { TestImprintClient } from "../client.js";
import type { PlatformRecord, PlatformRecordPage, PlatformOpsCapabilities, PlatformOutboxItem, OpsGitProjectInput, OpsFleetPolicy, OpsBackupPolicy, OpsSyntheticInput } from "../types.js";
export type OpsRecordGroup = "git" | "fleet" | "backups" | "backup-policies" | "synthetics" | "incidents" | "maintenance";
export class PlatformOpsResource {
  constructor(private client: TestImprintClient) {}
  capabilities(): Promise<PlatformOpsCapabilities> { return this.client.request("GET", "/api/platform-ops/capabilities"); }
  options(): Promise<Record<string, unknown>> { return this.client.request("GET", "/api/platform-ops/options"); }
  list(group: OpsRecordGroup): Promise<PlatformRecordPage> { return this.client.request("GET", `/api/platform-ops/${group}`); }
  get(group: OpsRecordGroup, id: string): Promise<{ record: PlatformRecord; events: Record<string, unknown>[] }> { return this.client.request("GET", `/api/platform-ops/${group}/${encodeURIComponent(id)}`); }
  createGitProject(input: OpsGitProjectInput): Promise<{ record: PlatformRecord }> { return this.client.request("POST", "/api/platform-ops/git", { body: input }); }
  exportGit(id: string, version: number, push = false): Promise<Record<string, unknown>> { return this.client.request("POST", `/api/platform-ops/git/${encodeURIComponent(id)}/export`, { body: { version, push } }); }
  inspectGit(id: string, ref?: string): Promise<{ manifestHash: string; manifest: Record<string, unknown>; drift: Record<string, unknown>[] }> { return this.client.request("POST", `/api/platform-ops/git/${encodeURIComponent(id)}/inspect`, { body: { ref } }); }
  importGitDrafts(id: string, manifestHash: string, ref?: string): Promise<{ draftIds: string[]; requiresReview: boolean; nonFlowChanges: Record<string, unknown>[] }> { return this.client.request("POST", `/api/platform-ops/git/${encodeURIComponent(id)}/import`, { body: { manifestHash, ref } }); }
  outbox(): Promise<{ items: PlatformOutboxItem[] }> { return this.client.request("GET", "/api/platform-ops/outbox"); }
  replayDelivery(id: string): Promise<{ replayed: boolean }> { return this.client.request("POST", `/api/platform-ops/outbox/${encodeURIComponent(id)}/replay`, { body: {} }); }
  saveFleet(input: OpsFleetPolicy): Promise<{ record: PlatformRecord }> { return this.client.request("POST", "/api/platform-ops/fleet", { body: input }); }
  planFleet(flowIds: string[], workers: number): Promise<Record<string, unknown>> { return this.client.request("POST", "/api/platform-ops/fleet/plan", { body: { flowIds, workers } }); }
  rotateSecrets(limit = 100): Promise<{ currentKeyId: string; rotated: number; remaining: number; failures: string[] }> { return this.client.request("POST", "/api/platform-ops/secrets/rotate", { body: { limit } }); }
  createBackup(drill = true): Promise<{ record: PlatformRecord }> { return this.client.request("POST", "/api/platform-ops/backups", { body: { drill } }); }
  drillBackup(id: string): Promise<{ status: string; tableCount: number; liveDatabaseChanged: boolean }> { return this.client.request("POST", `/api/platform-ops/backups/${encodeURIComponent(id)}/drill`); }
  createBackupPolicy(input: OpsBackupPolicy): Promise<{ record: PlatformRecord }> { return this.client.request("POST", "/api/platform-ops/backup-policies", { body: input }); }
  createSynthetic(input: OpsSyntheticInput): Promise<{ record: PlatformRecord }> { return this.client.request("POST", "/api/platform-ops/synthetics", { body: input }); }
  runSynthetic(id: string, version: number): Promise<{ samples: PlatformRecord[] }> { return this.client.request("POST", `/api/platform-ops/synthetics/${encodeURIComponent(id)}/run`, { body: { version } }); }
  syntheticSlo(id: string): Promise<Record<string, unknown>> { return this.client.request("GET", `/api/platform-ops/synthetics/${encodeURIComponent(id)}/slo`); }
  maintenance(id: string, minutes: number, reason: string): Promise<{ record: PlatformRecord }> { return this.client.request("POST", `/api/platform-ops/synthetics/${encodeURIComponent(id)}/maintenance`, { body: { minutes, reason } }); }
  togglePolicy(id: string, version: number, enabled: boolean): Promise<{ record: PlatformRecord }> { return this.client.request("PATCH", `/api/platform-ops/policies/${encodeURIComponent(id)}`, { body: { version, enabled } }); }
}
