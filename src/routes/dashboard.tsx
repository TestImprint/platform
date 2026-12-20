import { ProjectProvider, ProjectScope } from "@/components/Projects";
import { createFileRoute, redirect, Outlet } from "@tanstack/react-router";
import { useState } from "react";
import { authQueryOptions, useAuth } from "@/lib/auth";
import DashboardSidebar from "@/components/DashboardSidebar";
import WorkspaceBar from "@/components/navbar/WorkspaceBar";
import { useWorkspaceTheme } from "@/components/navbar/useWorkspaceTheme";
import WorkspaceTour from "@/components/WorkspaceTour";

export const Route = createFileRoute("/dashboard")({
  validateSearch: (s: Record<string, unknown>): { project?: string } =>
    typeof s.project === "string" ? { project: s.project } : {},
  beforeLoad: async ({ context }) => {
    const user = await context.queryClient.ensureQueryData(authQueryOptions);
    if (!user) {
      throw redirect({ to: "/signin" });
    }
    return { user };
  },
  component: DashboardLayout,
});

function DashboardLayout() {
  const { user } = useAuth();
  const account = user?.id ?? "";
  const { theme, setTheme, resolved } = useWorkspaceTheme(account);
  const [tourTarget, setTourTarget] = useState<string>();
  const [focusAccount, setFocusAccount] = useState<string>();
  const focusMode = !!account && focusAccount === account && !tourTarget;
  const workspace = user?.activeWorkspace;
  const scope = "testimprint:nav:" + account + ":" + workspace?.id;
  return (
    <div
      className={`workspace-shell ${resolved} min-h-dvh bg-[var(--workspace-canvas)] text-slate-200 selection:bg-cyan-500/30 ${focusMode ? "" : "lg:grid lg:grid-cols-[auto_minmax(0,1fr)]"}`}
    >
      <a
        href="#workspace-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[70] focus:rounded-md focus:bg-cyan-300 focus:px-4 focus:py-2 focus:text-slate-950"
      >
        Skip to workspace content
      </a>
      <ProjectProvider key={scope}>
      <DashboardSidebar
        tourTarget={tourTarget}
        focusMode={focusMode}
        surface={resolved}
      />
      <div className="min-w-0">
        {user && workspace && (
          <WorkspaceBar
            key={scope}
            scope={scope}
            workspace={workspace}
            hosted={user.hosted}
            compact={user.compactMode}
            admin={!!user.isSuperAdmin}
            theme={theme}
            setTheme={setTheme}
            focusMode={focusMode}
            onFocusMode={() => setFocusAccount(focusMode ? undefined : account)}
            onTour={() => setTourTarget("Workspace")}
          />
        )}
        <WorkspaceTour target={tourTarget} onChange={setTourTarget} />
        <main
          id="workspace-main"
          tabIndex={-1}
          className="relative min-w-0 p-4 sm:p-6 2xl:p-8"
        >
          <ProjectScope />
          <Outlet />
        </main>
      </div>
      </ProjectProvider>
    </div>
  );
}
