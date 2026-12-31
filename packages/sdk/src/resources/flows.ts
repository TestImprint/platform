import { validRun } from "../../../verification.js";
import type { TestImprintClient } from "../client.js";
import type {
  FlowSummary,
  FlowDetail,
  FlowStep,
  RunDispatch,
} from "../types.js";

export class FlowsResource {
  constructor(private client: TestImprintClient) {}

  list(params?: { projectId?: string; status?: string; limit?: number }): Promise<FlowSummary[]> {
    return this.client.request("GET", "/api/flows", { query: params });
  }

  get(id: string): Promise<FlowDetail> {
    return this.client.request("GET", `/api/flows/${encodeURIComponent(id)}`);
  }

  create(input: { projectId?: string | null; name: string; steps: FlowStep[]; source?: string; suiteId?: string }): Promise<{ id: string; name: string }> {
    return this.client.request("POST", "/api/flows", { body: input });
  }

  update(id: string, patch: { name?: string; steps?: FlowStep[] }): Promise<{ id: string; name: string; stepCount: number }> {
    return this.client.request("PATCH", `/api/flows/${encodeURIComponent(id)}`, { body: patch });
  }

  delete(id: string): Promise<void> {
    return this.client.request("DELETE", `/api/flows/${encodeURIComponent(id)}`);
  }

  /**
   * Dispatch a run for a flow. Provide either `environmentId` (recommended)
   * or `targetUrl` (ad-hoc).
   */
  async dispatch(id: string, dispatch: RunDispatch): Promise<{ id: string; status: string }> {
    const run = await this.client.request<{ id: string; status: string }>(
      "POST", `/api/flows/${encodeURIComponent(id)}/run`, { body: dispatch },
    );
    if (!validRun(run)) throw new Error("Flow dispatch did not return a run ID.");
    return run;
  }
}
