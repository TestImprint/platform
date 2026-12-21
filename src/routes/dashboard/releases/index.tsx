import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";

const ReleasesClient = lazy(() => import("@/components/release-planning/ReleasesClient"));

// The release list and independent plans can load and recover separately.
export const Route = createFileRoute("/dashboard/releases/")({
  validateSearch: (input: Record<string, unknown>): { tab?: "plans" | "templates"; template?: string } => ({
    tab: input.tab === "templates" || input.tab === "plans" ? input.tab : undefined,
    template: typeof input.template === "string" && /^[a-zA-Z0-9_-]{1,150}$/.test(input.template)
      ? input.template : undefined,
  }),
  component: () => (
    <Suspense fallback={<RouteLoader />}>
      <ReleasesClient />
    </Suspense>
  ),
});
