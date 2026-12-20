import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";

const SchedulesClient = lazy(() => import("@/components/SchedulesClient"));

export const Route = createFileRoute("/dashboard/schedules")({
  component: () => (
    <Suspense fallback={<RouteLoader />}>
      <SchedulesClient />
    </Suspense>
  ),
});
