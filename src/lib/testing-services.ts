export type ServiceRecord = {
  id: string; kind: string; name: string; status: string; version: number; parentId?: string | null;
  expiresAt?: string | null; createdAt: string; updatedAt: string;
  data: Record<string, unknown>;
};
export type StoryEntry = { id: string; title: string; name: string; tags: string[] };
export type ContractChange = { severity: "breaking" | "compatible" | "review"; path: string; message: string };
export type ContractDiff = { status: "passed" | "failed" | "review_required"; changes: ContractChange[]; breaking: number; review: number };
export type ServicesOverview = {
  inboxes: ServiceRecord[]; previews: ServiceRecord[]; contracts: ServiceRecord[]; contractChecks: ServiceRecord[];
  loadTests: ServiceRecord[]; loadRuns: ServiceRecord[]; components: ServiceRecord[]; componentRuns: ServiceRecord[];
};
export type InboxWaitInput = {
  runId?: string; channel?: "email" | "sms" | "webhook"; contains?: string; timeoutMs?: number;
  extract?: { kind: "otp" | "url" | "json"; path?: string };
};
export type InboxWaitResult = { messageId: string; channel: string; receivedAt: string; value?: string; secretValues: string[] };
export type LoadReport = {
  completed: number; passed: number; failed: number; errorRate: number; durationMs: number; requestsPerSecond: number;
  latency: { min: number; p50: number; p90: number; p95: number; p99: number; max: number };
  statusCounts: Record<string, number>; errors: string[];
  seconds: Array<{ second: number; completed: number; failed: number }>;
  budgets: Array<{ name: string; actual: number; maximum: number; passed: boolean }>;
};
