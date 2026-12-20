import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { suiteQueryOptions, flowsQueryOptions, locationsQueryOptions } from "@/lib/api";
import RouteLoader from "@/components/RouteLoader";

const SuiteDetailClient = lazy(() => import("@/components/SuiteDetailClient"));

export const Route = createFileRoute("/dashboard/suites/$id")({
  loader: async ({ context, params }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(suiteQueryOptions(params.id)),
      context.queryClient.ensureQueryData(flowsQueryOptions()),
      context.queryClient.ensureQueryData(locationsQueryOptions()),
    ]);
  },
  component: SuiteDetailPage,
});

function SuiteDetailPage() {
  const { id } = Route.useParams();
  const { data: suite } = useQuery(suiteQueryOptions(id));
  const { data: allFlows = [] } = useQuery(flowsQueryOptions());
  const { data: locations = [] } = useQuery(locationsQueryOptions());

  if (!suite) return null;

  return (
    <Suspense fallback={<RouteLoader />}>
      <SuiteDetailClient
        suite={suite as any}
        availableFlows={allFlows as any}
        locations={locations}
      />
    </Suspense>
  );
}
