import { useProjects } from "@/components/Projects";
import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { historyQuery } from "@/lib/run-history-query";
import { parseRunHistoryFilters } from "@/lib/run-history";
import RouteLoader from "@/components/RouteLoader";

const RunHistoryClient = lazy(() => import("@/components/RunHistoryClient"));

export const Route = createFileRoute("/dashboard/runs/")({
  validateSearch: parseRunHistoryFilters,
  component: RunsPage,
});

function RunsPage() {
  const { projectId } = useProjects();
  const { user } = Route.useRouteContext();
  const workspaceId = user.activeWorkspace?.id ?? "";
  // Retain the filter input during a search, never across scope changes.
  return <ScopedRuns key={workspaceId + ":" + projectId} workspaceId={workspaceId} projectId={projectId} />;
}

function ScopedRuns({ workspaceId, projectId }: { workspaceId: string; projectId?: string | null }) {
  const filters = Route.useSearch();
  const query = useQuery({ ...historyQuery(workspaceId, filters, projectId), placeholderData: keepPreviousData });
  if (!query.data && query.isError) throw query.error;
  if (!query.data) return <RouteLoader />;
  return (
    <Suspense fallback={<RouteLoader />}>
      {query.isError && (
        <p role="alert" className="mb-3 text-sm text-amber-300">
          Couldn’t refresh run history. Showing the last available results.
        </p>
      )}
      <RunHistoryClient workspaceId={workspaceId} data={query.data} filters={filters} />
    </Suspense>
  );
}
