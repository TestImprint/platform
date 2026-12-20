import type { TestImprintClient } from "../client.js";
import type {
  Artifact,
  ExecutionProfile,
  FailureClusterPage,
  FlowFragment,
  FlowFragmentInput,
  QualityOverview,
  QualityPolicy,
  TestDataSet,
  VisualReviewPage,
} from "../types.js";

export class QualityResource {
  constructor(private client: TestImprintClient) {}

  overview(): Promise<QualityOverview> {
    return this.client.request("GET", "/api/quality/overview");
  }

  getPolicy(): Promise<QualityPolicy> {
    return this.client.request("GET", "/api/quality/policy");
  }

  updatePolicy(policy: QualityPolicy): Promise<QualityPolicy> {
    return this.client.request("PUT", "/api/quality/policy", { body: policy });
  }

  listFailureClusters(query?: { cursor?: string; limit?: number }): Promise<FailureClusterPage> {
    return this.client.request("GET", "/api/quality/clusters", { query });
  }

  updateFailureCluster(id: string, status: "open" | "acknowledged" | "resolved" | "ignored") {
    return this.client.request("PATCH", `/api/quality/clusters/${encodeURIComponent(id)}`, {
      body: { status },
    });
  }

  compareRuns(left: string, right: string): Promise<Record<string, unknown>> {
    return this.client.request("GET", "/api/quality/compare", { query: { left, right } });
  }

  listVisualReviews(): Promise<VisualReviewPage> {
    return this.client.request("GET", "/api/quality/visual-reviews");
  }

  reviewVisualStep(
    runId: string,
    stepId: string,
    input: {
      decision: "approved" | "rejected";
      promoteBaseline?: boolean;
      ignoreRegions?: Array<{ x: number; y: number; width: number; height: number }>;
    },
  ): Promise<{ ok: boolean }> {
    return this.client.request(
      "POST",
      `/api/quality/visual-reviews/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepId)}`,
      { body: input },
    );
  }

  listFragments(): Promise<FlowFragment[]> {
    return this.client.request("GET", "/api/quality/fragments");
  }

  createFragment(fragment: FlowFragmentInput): Promise<FlowFragment> {
    return this.client.request("POST", "/api/quality/fragments", { body: fragment });
  }

  listDataSets(): Promise<TestDataSet[]> {
    return this.client.request("GET", "/api/quality/datasets");
  }

  createDataSet(input: { name: string; csv?: string; rows?: Array<Record<string, unknown>> }): Promise<TestDataSet> {
    return this.client.request("POST", "/api/quality/datasets", { body: input });
  }

  getExecutionProfile(suiteId: string): Promise<{ id: string; config: ExecutionProfile }> {
    return this.client.request("GET", `/api/quality/suites/${encodeURIComponent(suiteId)}/execution`);
  }

  updateExecutionProfile(suiteId: string, config: ExecutionProfile) {
    return this.client.request<{ id: string; config: ExecutionProfile }>(
      "PUT",
      `/api/quality/suites/${encodeURIComponent(suiteId)}/execution`,
      { body: config },
    );
  }

  listAuditEvents(query?: { cursor?: string; action?: string }) {
    return this.client.request<Record<string, unknown>>("GET", "/api/quality/admin/audit", { query });
  }
}

export type { Artifact };
