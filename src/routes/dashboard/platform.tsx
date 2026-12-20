import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";
const Workbench = lazy(() => import("@/components/platform-lab/PlatformWorkbench"));
export type PlatformTab = "health" | "data" | "quality" | "operations" | "cloud";
const tabs = new Set<string>(["health", "data", "quality", "operations", "cloud"]);

export const Route = createFileRoute("/dashboard/platform")({
  validateSearch: (search: Record<string, unknown>): { tab?: PlatformTab } =>
    typeof search.tab === "string" && tabs.has(search.tab) ? { tab: search.tab as PlatformTab } : {},
  component: PlatformPage,
});

function PlatformPage() {
  const { tab = "health" } = Route.useSearch();
  return <Suspense fallback={<RouteLoader />}><Workbench tab={tab} /></Suspense>;
}
