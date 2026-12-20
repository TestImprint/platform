import { useProjects } from "@/components/Projects";
import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { flowLibraryQueryOptions } from "@/lib/api";
import RouteLoader from "@/components/RouteLoader";

const FlowsListClient = lazy(() => import("@/components/FlowsListClient"));

export const Route = createFileRoute("/dashboard/flows/")({
  component: FlowsPage,
});

function FlowsPage() {
  const { projectId } = useProjects();
  const { user } = Route.useRouteContext();
  const workspaceId = user.activeWorkspace?.id;
  const query = useQuery(flowLibraryQueryOptions(workspaceId, projectId));
  if (!query.data && query.isError) throw query.error;
  if (!query.data) return <RouteLoader />;

  return (
    <Suspense fallback={<RouteLoader />}>
      {query.isError && (
        <p role="alert" className="mb-3 text-sm text-amber-300">
          Couldn’t refresh tests. Showing the last available results.
        </p>
      )}
      <FlowsListClient key={workspaceId + ":" + projectId} workspaceId={workspaceId} flows={query.data} />
    </Suspense>
  );
}
