import { validLaunch } from "../../../verification.js";
import type { TestImprintClient } from "../client.js";
import type {
  Suite,
  SuiteDetail,
  Schedule,
  ScheduleCreate,
  ScheduleUpdate,
  RunDispatch,
} from "../types.js";

export class SuitesResource {
  constructor(private client: TestImprintClient) {}

  list(params?: { projectId?: string }): Promise<Suite[]> {
    return this.client.request("GET", "/api/suites", { query: params });
  }

  get(id: string): Promise<SuiteDetail> {
    return this.client.request("GET", `/api/suites/${encodeURIComponent(id)}`);
  }

  create(input: { projectId?: string | null; name: string; description?: string }): Promise<Suite> {
    return this.client.request("POST", "/api/suites", { body: input });
  }

  update(id: string, patch: { name?: string; description?: string | null }): Promise<Suite> {
    return this.client.request("PATCH", `/api/suites/${encodeURIComponent(id)}`, { body: patch });
  }

  delete(id: string): Promise<void> {
    return this.client.request("DELETE", `/api/suites/${encodeURIComponent(id)}`);
  }

  addFlows(id: string, flowIds: string[]): Promise<{ added: number }> {
    return this.client.request("POST", `/api/suites/${encodeURIComponent(id)}/flows`, {
      body: { flowIds },
    });
  }

  removeFlow(id: string, flowId: string): Promise<void> {
    return this.client.request(
      "DELETE",
      `/api/suites/${encodeURIComponent(id)}/flows/${encodeURIComponent(flowId)}`,
    );
  }

  /**
   * Dispatch a run for every flow in the suite. Returns the list of run ids;
   * use {@link RunsResource.waitFor} on each to block on completion.
   */
  async dispatch(id: string, dispatch: RunDispatch) {
    const result = await this.client.request<{
      suiteId: string; runs: { id: string; flowId: string; matrixKey: string | null }[];
    }>("POST", `/api/suites/${encodeURIComponent(id)}/run`, { body: dispatch });
    if (!validLaunch(id, result)) throw new Error("Suite dispatch did not confirm a nonempty list of distinct runs.");
    return result;
  }

  listSchedules(id: string): Promise<Schedule[]> {
    return this.client.request("GET", `/api/suites/${encodeURIComponent(id)}/schedules`);
  }

  createSchedule(id: string, schedule: ScheduleCreate): Promise<Schedule> {
    return this.client.request("POST", `/api/suites/${encodeURIComponent(id)}/schedules`, { body: schedule });
  }

  updateSchedule(id: string, scheduleId: string, patch: ScheduleUpdate): Promise<Schedule> {
    return this.client.request(
      "PATCH",
      `/api/suites/${encodeURIComponent(id)}/schedules/${encodeURIComponent(scheduleId)}`,
      { body: patch },
    );
  }

  deleteSchedule(id: string, scheduleId: string): Promise<void> {
    return this.client.request(
      "DELETE",
      `/api/suites/${encodeURIComponent(id)}/schedules/${encodeURIComponent(scheduleId)}`,
    );
  }
}
