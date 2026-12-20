import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { runQueryOptions } from "@/lib/api";
import RouteLoader from "@/components/RouteLoader";

const RunDetailClient = lazy(() => import("@/components/RunDetailClient"));

export const Route = createFileRoute("/dashboard/runs/$id")({
  loader: async ({ context, params }) => {
    await context.queryClient.ensureQueryData(runQueryOptions(params.id));
  },
  component: RunDetailPage,
});

function RunDetailPage() {
  const { id } = Route.useParams();
  const { data: run } = useQuery(runQueryOptions(id));

  if (!run) return null;

  return (
    <Suspense fallback={<RouteLoader />}>
      <RunDetailClient key={id} run={run as any} />
    </Suspense>
  );
}
