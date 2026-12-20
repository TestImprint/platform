import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";

const CloudRecorderClient = lazy(() => import("@/components/CloudRecorderClient"));

export const Route = createFileRoute("/dashboard/cloud-recorder")({
  component: CloudRecorderPage,
});

function CloudRecorderPage() {
  return (
    <Suspense fallback={<RouteLoader />}>
      <CloudRecorderClient />
    </Suspense>
  );
}
