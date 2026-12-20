import { waitForVerdict } from "../../../verification.js";
import type { TestImprintClient } from "../client.js";
import type {
  Run,
  RunDetail,
  RunAnalyticsBucket,
  RunShareLink,
  RunAnalysis,
  Artifact,
} from "../types.js";

export type RunListFilters = {
  projectId?: string;
  flowId?: string;
  suiteId?: string;
  status?: "pending" | "running" | "passed" | "failed" | "error";
  triggerSource?: "manual" | "schedule" | "import";
  executionMode?: "cloud" | "private" | "external";
  search?: string;
  limit?: number;
};

export class RunsResource {
  constructor(private client: TestImprintClient) {}

  list(filters?: RunListFilters): Promise<Run[]> {
    return this.client.request("GET", "/api/runs", { query: filters });
  }

  get(id: string): Promise<RunDetail> {
    return this.client.request("GET", `/api/runs/${encodeURIComponent(id)}`);
  }

  analytics(days: number = 30): Promise<RunAnalyticsBucket[]> {
    return this.client.request("GET", "/api/runs/analytics", { query: { days } });
  }

  /** Request AI failure analysis (cached on the run after first call). */
  analyze(id: string): Promise<RunAnalysis> {
    return this.client.request("POST", `/api/runs/${encodeURIComponent(id)}/analyze`);
  }

  /** Generate a public share link for the run. */
  createShareLink(id: string): Promise<RunShareLink> {
    return this.client.request("POST", `/api/runs/${encodeURIComponent(id)}/share`);
  }

  listShareLinks(id: string): Promise<RunShareLink[]> {
    return this.client.request("GET", `/api/runs/${encodeURIComponent(id)}/share`);
  }

  revokeShareLink(id: string, linkId: string): Promise<void> {
    return this.client.request(
      "DELETE",
      `/api/runs/${encodeURIComponent(id)}/share/${encodeURIComponent(linkId)}`,
    );
  }

  listArtifacts(id: string): Promise<Artifact[]> {
    return this.client.request("GET", `/api/runs/${encodeURIComponent(id)}/artifacts`);
  }

  /**
   * Poll the logical run until its quality gate is final, including retries and visual approval, or
   * the timeout elapses. Use this after `flows.dispatch()` to block on
   * completion in CI.
   *
   * @example
   * ```ts
   * const run = await client.flows.dispatch("flow_abc", { environmentId: "env_staging" });
   * const final = await client.runs.waitFor(run.id);
   * if (final.qualityVerdict.status !== "passed") process.exit(1);
   * ```
   */
  async waitFor(
    id: string,
    opts: { timeoutMs?: number; pollIntervalMs?: number; onUpdate?: (run: RunDetail) => void } = {},
  ): Promise<RunDetail> {
    return waitForVerdict<RunDetail>(
      id, opts.timeoutMs ?? 5 * 60_000, opts.pollIntervalMs ?? 2_000,
      remaining => this.client.request("GET", `/api/runs/${encodeURIComponent(id)}`, { timeoutMs: remaining }),
      opts.onUpdate,
    );
  }
}
