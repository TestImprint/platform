import { inProject, type ProjectId } from "./projects";
import { queryOptions } from "@tanstack/react-query";
import { fetchJson } from "./fetch-json";
import type { RunHistoryData, RunHistoryFilters } from "./run-history";

export function historyQuery(workspaceId: string, filters: RunHistoryFilters, projectId?: ProjectId) {
  return queryOptions({
    queryKey: ["runs", "history", workspaceId, filters, { projectId }],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value != null) params.set(key, String(value));
      }
      return fetchJson<RunHistoryData>(inProject("/api/runs/history?" + params, projectId), {
        signal,
        headers: { "X-Workspace": workspaceId },
      });
    },
    staleTime: 4000,
    refetchInterval: (query) => {
      const counts = query.state.data?.counts;
      return counts && (counts.pending || counts.running || counts.preparing) ? 4000 : 30000;
    },
  });
}
