import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";
import { planningQuery, type ReleaseDetail } from "@/lib/release-api";

const ReleaseDetailClient = lazy(() => import("@/components/release-planning/ReleaseDetailClient"));

export const Route = createFileRoute("/dashboard/releases/$id")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(
      planningQuery<ReleaseDetail>(`/api/releases/${encodeURIComponent(params.id)}`),
    ),
  component: Page,
});

function Page() {
  const { id } = Route.useParams();
  return (
    <Suspense fallback={<RouteLoader />}>
      <ReleaseDetailClient key={id} id={id} />
    </Suspense>
  );
}
