import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { qualityOverviewQueryOptions } from "@/lib/api";
import RouteLoader from "@/components/RouteLoader";

const QualityCenterClient = lazy(() => import("@/components/QualityCenterClient"));

export type QualityTab = "overview" | "reviews" | "incidents" | "compare" | "policies" | "library" | "admin";
const tabs = new Set<string>(["overview", "reviews", "incidents", "compare", "policies", "library", "admin"]);

export const Route = createFileRoute("/dashboard/quality")({
  validateSearch: (search: Record<string, unknown>): { tab?: QualityTab; cluster?: string } => ({
    ...(typeof search.tab === "string" && tabs.has(search.tab) ? { tab: search.tab as QualityTab } : {}),
    ...(typeof search.cluster === "string" ? { cluster: search.cluster } : {}),
  }),
  // Failure triage can load even when the optional release signal is unavailable.
  loaderDeps: ({ search }) => ({ inbox: search.tab === "incidents" }),
  loader: ({ context, deps }) => deps.inbox ? undefined : context.queryClient.ensureQueryData(qualityOverviewQueryOptions()),
  component: QualityPage,
});

function QualityPage() {
  const { tab = "overview", cluster } = Route.useSearch();
  return (
    <Suspense fallback={<RouteLoader />}>
      <QualityCenterClient tab={tab} cluster={cluster} />
    </Suspense>
  );
}
