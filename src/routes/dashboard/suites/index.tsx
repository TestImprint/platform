import { useProjects } from "@/components/Projects";
import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { suitesQueryOptions, flowsQueryOptions } from "@/lib/api";
import RouteLoader from "@/components/RouteLoader";

const SuitesListClient = lazy(() => import("@/components/SuitesListClient"));

export const Route = createFileRoute("/dashboard/suites/")({
  component: SuitesPage,
});

function SuitesPage() {
  const { projectId } = useProjects();
  const { data: suites = [] } = useQuery(suitesQueryOptions(projectId));
  const { data: flows = [] } = useQuery(flowsQueryOptions());

  return (
    <Suspense fallback={<RouteLoader />}>
      <SuitesListClient key={String(projectId)}
        suites={suites as any}
        flows={flows as any}
      />
    </Suspense>
  );
}
