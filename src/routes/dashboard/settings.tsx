import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";

const ProfileSettingsClient = lazy(() => import("@/components/ProfileSettingsClient"));

type SettingsSearch = {
  tab?: string;
  ssoResult?: "success" | "failure" | "linked";
};

export const Route = createFileRoute("/dashboard/settings")({
  validateSearch: (search: Record<string, unknown>): SettingsSearch => {
    const tab = typeof search.tab === "string" ? search.tab : undefined;
    const result = search.ssoResult;
    if (tab === "sso" && (result === "success" || result === "failure" || result === "linked")) {
      return { tab, ssoResult: result };
    }
    return tab ? { tab } : {};
  },
  component: SettingsPage,
});

function SettingsPage() {
  return (
    <Suspense fallback={<RouteLoader />}>
      <ProfileSettingsClient />
    </Suspense>
  );
}
