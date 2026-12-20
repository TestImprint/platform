import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";

const DashboardClient = lazy(() => import("@/components/DashboardClient"));

export const Route = createFileRoute("/dashboard/")({
  component: DashboardPage,
});

function DashboardPage() {
  return (
    <Suspense fallback={<RouteLoader />}>
      <DashboardClient />
    </Suspense>
  );
}
