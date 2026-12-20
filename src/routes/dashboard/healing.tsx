import { useProjects } from "@/components/Projects";
import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { healingQueryOptions } from "@/lib/api";
import RouteLoader from "@/components/RouteLoader";

const HealingQueueClient = lazy(() => import("@/components/HealingQueueClient"));

export const Route = createFileRoute("/dashboard/healing")({
  component: HealingPage,
});

function HealingPage() {
  const { projectId } = useProjects();
  const { data: suggestions = [] } = useQuery(healingQueryOptions(projectId));

  return (
    <Suspense fallback={<RouteLoader />}>
      <HealingQueueClient suggestions={suggestions} />
    </Suspense>
  );
}
