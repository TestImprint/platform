import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";

const ReleasesClient = lazy(() => import("@/components/release-planning/ReleasesClient"));

// The release list and independent plans can load and recover separately.
export const Route = createFileRoute("/dashboard/releases/")({
  component: () => (
    <Suspense fallback={<RouteLoader />}>
      <ReleasesClient />
    </Suspense>
  ),
});
