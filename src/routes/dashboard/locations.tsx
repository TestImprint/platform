import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { locationsQueryOptions } from "@/lib/api";
import RouteLoader from "@/components/RouteLoader";

const LocationsClient = lazy(() => import("@/components/LocationsClient"));

export const Route = createFileRoute("/dashboard/locations")({
  loader: async ({ context }) => {
    await context.queryClient.ensureQueryData(locationsQueryOptions());
  },
  component: LocationsPage,
});

function LocationsPage() {
  const { data: locations = [] } = useQuery(locationsQueryOptions());

  return (
    <Suspense fallback={<RouteLoader />}>
      <LocationsClient locations={locations} />
    </Suspense>
  );
}
