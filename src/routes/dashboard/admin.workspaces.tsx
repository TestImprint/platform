import { lazy, Suspense } from "react";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import RouteLoader from "@/components/RouteLoader";

const AdminWorkspaces = lazy(() => import("@/components/AdminWorkspaces"));

export const Route = createFileRoute("/dashboard/admin/workspaces")({
  beforeLoad: ({ context }) => {
    if (!context.user.isSuperAdmin) throw redirect({ to: "/dashboard" });
  },
  component: AdministrationPage,
});

function AdministrationPage() {
  const { user } = useAuth();
  if (!user?.isSuperAdmin) return <p role="alert">Super admin access required.</p>;
  return (
    <Suspense fallback={<RouteLoader />}>
      <AdminWorkspaces key={user.id} userId={user.id} />
    </Suspense>
  );
}
