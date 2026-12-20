import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import WorkspacePage from "@/components/WorkspacePage";
import "@/components/studio/studio.css";
import RouteLoader from "@/components/RouteLoader";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";

const pages = {
  board: "QA board",
  overview: "My dashboard",
  reports: "Release reports",
  ai: "AI Studio",
  automation: "Automation Studio",
  admin: "Workspace controls",
};
export type StudioTab = keyof typeof pages;
const Team = lazy(() => import("@/components/studio/TeamStudio"));
const AI = lazy(() => import("@/components/ai-studio/AIStudio"));
const Automation = lazy(
  () => import("@/components/automation-studio/AutomationStudio"),
);
const Admin = lazy(() => import("@/components/studio/Governance"));

export const Route = createFileRoute("/dashboard/studio")({
  validateSearch: (s: Record<string, unknown>): { tab?: StudioTab; panel?: "updates" } =>
    typeof s.tab === "string" && Object.hasOwn(pages, s.tab)
      ? { tab: s.tab as StudioTab, ...(s.tab === "admin" && s.panel === "updates" && { panel: "updates" }) }
      : {},
  component: Studio,
});
function Studio() {
  const { tab = "board" } = Route.useSearch();
  const workspace = useAuth().user?.activeWorkspace;
  if (!workspace) return <RouteLoader />;
  return (
    <WorkspacePage
      key={workspace.id + tab}
      title={pages[tab]}
      className={"team-tools studio-" + tab}
      guide={tab === "ai" ? "ai-studio" : tab === "automation" ? "automation-studio" : "team-studio"}
      guideLabel={tab === "ai" || tab === "automation" ? "Studio guide" : "Team guide"}
    >
      <Suspense fallback={<RouteLoader />}>
        {tab === "ai" ? (
          <AI />
        ) : tab === "automation" ? (
          <Automation />
        ) : tab === "admin" ? (
          can(workspace, "operations:manage") ? (
            <Admin workspace={workspace} />
          ) : (
            <p>Manage operations permission is required.</p>
          )
        ) : (
          <Team workspace={workspace} tab={tab} />
        )}
      </Suspense>
    </WorkspacePage>
  );
}
