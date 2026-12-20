import { ProjectPicker, useProjects } from "@/components/Projects";
import type { StudioTab } from "@/routes/dashboard/studio";
import { can } from "@/lib/permissions";
import { useEffect, useRef, useState } from "react";
import { Link, useMatchRoute, useLocation } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { healingQueryOptions, workspacesQueryOptions } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import BrandLogo from "./BrandLogo";
import Icon, { type IconName } from "./navbar/Icon";
import { useSidebarMenu, useSidebarMode } from "./navbar/useSidebar";
import "./navbar/sidebar.css";
import type { QualityTab } from "@/routes/dashboard/quality";
import type { PlatformTab } from "@/routes/dashboard/platform";

type IconProps = { className?: string };

function IconProject({ className }: IconProps) { return <span className={className}><Icon name="folder" /></span>; }

function IconDashboard({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="3" y="3" width="7" height="9" />
      <rect x="14" y="3" width="7" height="5" />
      <rect x="14" y="12" width="7" height="9" />
      <rect x="3" y="16" width="7" height="5" />
    </svg>
  );
}

function IconAdministration({ className }: IconProps) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5l-8-3Z" />
      <path d="m9 12 2 2 4-5" />
    </svg>
  );
}

function IconBook({ className }: IconProps) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M12 6v15M3 3h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5v16h-5a4 4 0 0 0-4 2 4 4 0 0 0-4-2H3z" /></svg>;
}

function IconRecord({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3" fill="currentColor" />
    </svg>
  );
}

function IconFlows({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M5 4v6a3 3 0 0 0 3 3h8a3 3 0 0 1 3 3v4" />
      <circle cx="5" cy="4" r="1.5" fill="currentColor" />
      <circle cx="19" cy="20" r="1.5" fill="currentColor" />
    </svg>
  );
}

function IconSecurity({ className }: IconProps) {
  return <svg width="16" height="16" viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5l-8-3ZM9 12l2 2 4-5" />
  </svg>;
}

function IconReleases({ className }: IconProps) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5" />
    </svg>
  );
}

function IconSuites({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <rect x="3" y="10" width="18" height="4" rx="1" />
      <rect x="3" y="16" width="18" height="4" rx="1" />
    </svg>
  );
}

function IconSchedules({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function IconTestCases({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M9 11l3 3 8-8" />
      <path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9" />
    </svg>
  );
}

function IconRuns({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" fillOpacity="0.2" />
    </svg>
  );
}

function IconLocations({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M12 21s-7-7-7-12a7 7 0 0 1 14 0c0 5-7 12-7 12z" />
      <circle cx="12" cy="9" r="2.5" />
    </svg>
  );
}

function IconHealing({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M12 2l2.39 4.84L20 7.61l-4 3.91.94 5.48L12 14.93l-4.94 2.06L8 11.52 4 7.61l5.61-.77L12 2z" />
    </svg>
  );
}

function IconQuality({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M4 17l4-4 3 3 6-8 3 3" />
      <path d="M4 4v16h16" />
    </svg>
  );
}

function IconSignOut({ className }: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  );
}

function IconSettings({ className }: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

function IconMenu({ className }: IconProps) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={className}>
      <line x1="3" y1="6" x2="21" y2="6" />
      <line x1="3" y1="12" x2="21" y2="12" />
      <line x1="3" y1="18" x2="21" y2="18" />
    </svg>
  );
}

function IconClose({ className }: IconProps) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={className}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

type NavItem = {
  to: string;
  label: string;
  icon: (p: IconProps) => React.ReactElement;
  exact?: boolean;
  badge?: number;
  tab?: QualityTab | PlatformTab | StudioTab;
};

function matchesTab(item: NavItem, currentTab: string | null) {
  if (!item.tab) return true;
  if (item.to === "/dashboard/studio") return (currentTab || "board") === item.tab;
  if (item.to === "/dashboard/quality") {
    return item.tab === "overview" ? currentTab !== "incidents" && currentTab !== "reviews" : currentTab === item.tab;
  }
  return item.tab === "health" ? currentTab !== "cloud" : currentTab === item.tab;
}

function NavLink({ item, onNavigate, collapsed }: { item: NavItem; onNavigate: () => void; collapsed?: boolean }) {
  const matchRoute = useMatchRoute();
  const currentTab = useLocation({ select: (location) => new URLSearchParams(location.searchStr).get("tab") });
  const matches = !!matchRoute({
    to: item.to,
    fuzzy: !item.exact,
  });
  const isActive = matches && matchesTab(item, currentTab);
  const Icon = item.icon;

  return (
    <Link
      to={item.to}
      data-tour={item.label}
      aria-label={collapsed ? item.label : undefined}
      data-rail-hint={collapsed ? item.label : undefined}
      search={item.tab ? { tab: item.tab } : undefined}
      onClick={onNavigate}
      activeOptions={{ exact: item.exact, includeSearch: Boolean(item.tab) }}
      aria-current={isActive ? "page" : undefined}
      className={`relative flex min-h-10 items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
        isActive
          ? "bg-cyan-400/10 text-cyan-100"
          : "text-slate-400 hover:bg-white/[0.04] hover:text-white"
      }`}
    >
      {isActive && (
        <span
          aria-hidden="true"
          className="absolute left-0 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-r bg-cyan-400"
        />
      )}
      <Icon className={`shrink-0 ${isActive ? "text-cyan-300" : "text-slate-400"}`} />
      {!collapsed && <span className="flex-1">{item.label}</span>}
      {item.badge != null && item.badge > 0 && (
        <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-amber-500/20 px-1.5 text-[10px] font-bold text-amber-400 ring-1 ring-amber-500/30">
          {item.badge > 99 ? "99+" : item.badge}
        </span>
      )}
    </Link>
  );
}

const home: NavItem = { to: "/dashboard", label: "Dashboard", icon: IconDashboard, exact: true };
const tests: NavItem = { to: "/dashboard/flows", label: "Tests", icon: IconFlows };
const runs: NavItem = { to: "/dashboard/runs", label: "Runs", icon: IconRuns };
const failures: NavItem = { to: "/dashboard/quality", tab: "incidents", label: "Failures", icon: IconQuality };
const releases: NavItem = { to: "/dashboard/releases", label: "Releases", icon: IconReleases };
const cases: NavItem = { to: "/dashboard/test-cases", label: "Test Cases", icon: IconTestCases };
const suites: NavItem = { to: "/dashboard/suites", label: "Suites", icon: IconSuites };
const settings: NavItem = { to: "/dashboard/settings", label: "Settings", icon: IconSettings };
const security: NavItem = { to: "/dashboard/security", label: "Security", icon: IconSecurity };
const primaryItems = [home, tests, runs, failures, security, releases];
const compactItems = [home, tests, cases, suites, runs, failures, security];

function workspaceInitials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
}

type NavSection = { label: string; icon: IconName; items: NavItem[] };

function NavGroup({ label, icon, items, onNavigate, tourTarget, collapsed }: NavSection & {
  onNavigate: () => void;
  tourTarget?: string;
  collapsed: boolean;
}) {
  const menu = useSidebarMenu(collapsed);
  const { pathname, searchStr } = useLocation();
  const [open, setOpen] = useState<{ path: string; value: boolean }>();
  const currentTab = new URLSearchParams(searchStr).get("tab");
  const route = pathname + searchStr;
  const containsCurrent = items.some((item) =>
    (pathname === item.to || pathname.startsWith(item.to + "/")) && matchesTab(item, currentTab),
  );
  const expanded = collapsed
    ? menu.open
    : items.some((item) => item.label === tourTarget) || (open?.path === route ? open.value : containsCurrent);

  return (
    <div>
      <button
        ref={menu.trigger}
        type="button"
        aria-expanded={expanded}
        aria-label={label}
        data-rail-hint={collapsed ? label : undefined}
        data-current={containsCurrent || undefined}
        className="sidebar-section"
        onClick={() => collapsed ? menu.setOpen(!expanded) : setOpen({ path: route, value: !expanded })}
      >
        <Icon name={icon} />
        {!collapsed && <><span>{label}</span><Icon name="down" /></>}
      </button>
      {expanded && (
        <div ref={menu.panel} className={collapsed ? "sidebar-flyout" : "sidebar-children"}>
          {collapsed && <p className="sidebar-flyout-title">{label}</p>}
          {items.map((item) => (
            <NavLink
              key={item.to + (item.tab ?? "")}
              item={item}
              onNavigate={() => {
                menu.setOpen(false);
                onNavigate();
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function WorkspaceSwitcher({ collapsed, onNavigate }: { collapsed: boolean; onNavigate: () => void }) {
  const { user } = useAuth();
  const { data: workspaces = [] } = useQuery(workspacesQueryOptions());
  const { open, setOpen, trigger, panel } = useSidebarMenu(collapsed);
  const [busy, setBusy] = useState<string | null>(null);

  if (!user) return null;
  const active = user.activeWorkspace;
  const activeName = active?.name ?? user.workspace ?? "Workspace";

  async function switchTo(id: string) {
    if (busy || !active || id === active.id) {
      setOpen(false);
      return;
    }
    setBusy(id);
    try {
      const res = await fetch("/api/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: id }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error ?? "Failed to switch workspace");
      } else {
        const next = new URL(window.location.href);
        next.searchParams.delete("project");
        // Reload before any cached query can read the old project in the new workspace.
        window.location.replace(next.href);
      }
    } finally {
      setBusy(null);
      setOpen(false);
    }
  }

  return (
    <div className="sidebar-workspace">
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen(!open)}
        data-tour="Workspace"
        aria-label={"Workspace: " + activeName}
        aria-expanded={open}
        data-rail-hint={collapsed ? activeName : undefined}
        title={collapsed ? undefined : activeName}
        className="sidebar-switch"
      >
        <span aria-hidden="true" className="sidebar-monogram">{workspaceInitials(activeName)}</span>
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1">
              <span className="block text-xs text-[var(--workspace-muted)]">Workspace</span>
              <span className="sidebar-name">{activeName}</span>
            </span>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m7 9 5-5 5 5m-10 6 5 5 5-5" />
            </svg>
          </>
        )}
      </button>
      {open && (
        <div ref={panel} className="sidebar-workspaces">
          <div className="max-h-72 overflow-y-auto py-1">
            {workspaces.length === 0 && (
              <p className="px-3 py-2 text-xs text-slate-500">Loading workspaces…</p>
            )}
            {workspaces.map((w) => {
              const isActive = active?.id === w.id;
              return (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => switchTo(w.id)}
                  disabled={busy !== null}
                  className={`w-full flex items-center gap-2 px-3 py-2 text-left text-xs transition-colors ${
                    isActive ? "bg-cyan-500/10 text-cyan-300" : "text-slate-300 hover:bg-white/[0.04]"
                  }`}
                >
                  <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-white/5 text-[10px] font-bold text-slate-300">
                    {workspaceInitials(w.name)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium [overflow-wrap:anywhere]">{w.name}</p>
                    <p className="text-xs text-[var(--workspace-muted)]">
                      {w.role === "owner" ? "Owner" : "Member"} · {w.memberCount}{" "}
                      {w.memberCount === 1 ? "member" : "members"}
                    </p>
                  </div>
                  {isActive && (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>
          <div className="border-t border-white/[0.06]">
            <Link
              to="/dashboard/settings"
              search={{ tab: "team" }}
              onClick={() => { setOpen(false); onNavigate(); }}
              className="block px-3 py-2 text-xs text-slate-400 hover:bg-white/[0.04] hover:text-cyan-300 transition-colors"
            >
              + Manage workspaces & members
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DashboardSidebar({ tourTarget, focusMode, surface }: {
  tourTarget?: string;
  focusMode?: boolean;
  surface?: "light" | "dark";
}) {
  const { user } = useAuth();
  const { projectId } = useProjects();
  const { data: healSuggestions = [] } = useQuery(healingQueryOptions(projectId));
  const [open, setOpen] = useState(false);
  const { collapsed, toggle, desktop } = useSidebarMode(user?.id ?? "", Boolean(tourTarget));
  const openingButton = useRef<HTMLButtonElement>(null);
  const closingButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    if (desktop) {
      setOpen(false);
      return;
    }
    closingButton.current?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function handleKey(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        setOpen(false);
        openingButton.current?.focus();
      } else if (event.key === "Tab") {
        const focusable = Array.from(sidebar.current?.querySelectorAll<HTMLElement>("a[href], button:not([disabled])") ?? [])
          .filter((element) => element.getClientRects().length);
        const first = focusable[0];
        const last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    }
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("keydown", handleKey);
      document.body.style.overflow = previous;
    };
  }, [open, desktop]);

  const pendingHeals = (healSuggestions as { status: string }[]).filter(
    (s) => s.status === "pending",
  ).length;

  const groups: NavSection[] = [
    {
      label: "Test library", icon: "library",
      items: [
        { to: "/dashboard/cloud-recorder", label: "Cloud Recorder", icon: IconRecord },
        { to: "/dashboard/projects", label: "Projects", icon: IconProject },
        cases,
        suites,
        { to: "/dashboard/requirements", label: "Requirements", icon: IconTestCases },
        { to: "/dashboard/test-data", label: "Test Data & Impact", icon: IconTestCases },
      ],
    },
    {
      label: "Team tools", icon: "team",
      items: [
        { to: "/dashboard/studio", tab: "board", label: "QA board", icon: IconSuites },
        { to: "/dashboard/studio", tab: "overview", label: "My dashboard", icon: IconDashboard },
        { to: "/dashboard/studio", tab: "reports", label: "Release reports", icon: IconQuality },
        { to: "/dashboard/studio", tab: "ai", label: "AI Studio", icon: IconHealing },
        { to: "/dashboard/studio", tab: "automation", label: "Automation Studio", icon: IconFlows },
        ...(can(user?.activeWorkspace, "operations:manage") ? [{ to: "/dashboard/studio", tab: "admin" as const, label: "Workspace controls", icon: IconAdministration }] : []),
      ],
    },
    {
      label: "Review & triage", icon: "review",
      items: [
        { to: "/dashboard/quality", tab: "reviews", label: "Visual review", icon: IconQuality },
        { to: "/dashboard/healing", label: "Healing", icon: IconHealing, badge: pendingHeals },
        { to: "/dashboard/quality", tab: "overview", label: "Quality Center", icon: IconQuality },
      ],
    },
    {
      label: "Execution targets", icon: "devices",
      items: [
        { to: "/dashboard/device-lab", label: "Device Lab", icon: IconLocations },
        { to: "/dashboard/devices", label: "Device Profiles", icon: IconLocations },
        { to: "/dashboard/locations", label: "Locations", icon: IconLocations },
        { to: "/dashboard/platform", tab: "cloud", label: "BrowserStack & cloud", icon: IconLocations },
      ],
    },
    {
      label: "Operations", icon: "operations",
      items: [
        { to: "/dashboard/schedules", label: "Schedules", icon: IconSchedules },
        { to: "/dashboard/testing-lab", label: "Testing Lab", icon: IconQuality },
        { to: "/dashboard/platform", tab: "health", label: "Platform Workbench", icon: IconQuality },
        settings,
      ],
    },
  ];

  if (user?.isSuperAdmin) {
    groups.push({
      label: "Administration", icon: "admin",
      items: [{ to: "/dashboard/admin/workspaces", label: "Workspaces", icon: IconAdministration }],
    });
  }

  const compact = user?.compactMode;
  const primary = compact ? compactItems : primaryItems;
  // Start with the same role-aware items in both views. Only their grouping changes.
  const secondary: NavSection[] = user?.hosted ? [{
    label: "Workspace", icon: "workspace",
    items: [
      ...(compact ? [releases] : [cases, suites]),
      { to: "/dashboard/locations" as const, label: "Locations", icon: IconLocations },
      { to: "/dashboard/schedules" as const, label: "Schedules", icon: IconSchedules },
      ...(!compact ? [settings] : []),
    ],
  }] : compact ? [{
    label: "More tools", icon: "more",
    items: [releases, ...groups.flatMap(group => group.items).filter(item => item !== settings && !primary.includes(item))],
  }] : groups;

  async function handleSignOut() {
    await fetch("/api/auth/signout", { method: "POST" });
    // Discard in-memory permissions and any open administration results.
    window.location.replace("/signin");
  }

  const initial = (user?.name || user?.email || "?").charAt(0).toUpperCase();
  const closeNavigation = () => {
    setOpen(false);
    if (open) openingButton.current?.focus();
  };

  return (
    <>
      {/* Mobile toggle */}
      <button
        type="button"
        ref={openingButton}
        onClick={() => setOpen(true)}
        aria-label="Open navigation"
        aria-expanded={open}
        aria-controls="workspace-sidebar"
        className="fixed top-2 left-3 z-40 flex h-10 items-center gap-2 rounded-md px-2 text-sm font-semibold text-slate-200 hover:bg-white/5 lg:hidden"
      >
        <IconMenu />
        <span className="hidden sm:block"><BrandLogo surface={surface} className="h-5" /></span>
      </button>

      {/* Mobile backdrop */}
      {open && (
        <div
          aria-hidden="true"
          onClick={closeNavigation}
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
        />
      )}

      <aside
        ref={sidebar}
        id="workspace-sidebar"
        role={open ? "dialog" : undefined}
        aria-modal={open || undefined}
        aria-label={open ? "Workspace menu" : undefined}
        className={`fixed inset-y-0 left-0 z-50 flex h-dvh w-[min(85vw,272px)] flex-col border-r border-white/10 bg-[var(--workspace-sidebar)] lg:visible lg:sticky lg:top-0 lg:translate-none ${collapsed ? "sidebar-rail lg:w-16" : "lg:w-[228px]"} ${focusMode ? "lg:hidden" : ""} ${
          open || (tourTarget && tourTarget !== "Search") ? "visible translate-x-0" : "invisible -translate-x-full"
        }`}
      >
        {/* Header / Logo */}
        <div className="sidebar-header">
          <Link to="/dashboard" onClick={closeNavigation} className="sidebar-logo">
            <BrandLogo surface={surface} className="h-7 max-w-none" />
          </Link>
          <button
            type="button"
            onClick={toggle}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            aria-controls="sidebar-nav"
            className="sidebar-toggle hidden lg:flex"
          >
            <Icon name={collapsed ? "next" : "collapse"} />
          </button>
          <button
            type="button"
            ref={closingButton}
            onClick={closeNavigation}
            aria-label="Close navigation"
            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-white/5 hover:text-white lg:hidden"
          >
            <IconClose />
          </button>
        </div>

        <WorkspaceSwitcher collapsed={collapsed} onNavigate={closeNavigation} />
        <ProjectPicker collapsed={collapsed} onNavigate={closeNavigation} />

        {/* Nav sections */}
        <nav id="sidebar-nav" aria-label="Workspace navigation" className="flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          <div className="space-y-0.5 pb-3">
            {primary.map((item) => <NavLink key={item.to} item={item} collapsed={collapsed} onNavigate={closeNavigation} />)}
          </div>
          <div className="space-y-0.5 border-t border-white/10 pt-2">
            {secondary.map((group) => <NavGroup key={group.label} {...group} collapsed={collapsed} tourTarget={tourTarget} onNavigate={closeNavigation} />)}
            {compact && <NavLink collapsed={collapsed} item={settings} onNavigate={closeNavigation} />}
          </div>
        </nav>

        {/* User footer */}
        <div className="sidebar-footer">
          <NavLink collapsed={collapsed} item={{ to: "/docs", label: "Documentation", icon: IconBook }} onNavigate={closeNavigation} />
          <div className="sidebar-account">
            <Link
              to="/dashboard/settings"
              onClick={closeNavigation}
              className="group flex min-w-0 flex-1 items-center gap-2.5 rounded-md transition-colors hover:bg-white/[0.04]"
              aria-label="Open settings"
              title={collapsed ? undefined : user?.email}
              data-rail-hint={collapsed ? "Open settings" : undefined}
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white/10 text-xs font-semibold text-slate-200">
                {user?.image ? (
                  <img src={user.image} alt="" className="h-full w-full object-cover" />
                ) : (
                  initial
                )}
              </div>
              {!collapsed && (
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-xs font-semibold text-white [overflow-wrap:anywhere] group-hover:text-cyan-300">
                    {user?.name || user?.email?.split("@")[0] || "Anonymous"}
                  </p>
                  <p className="truncate text-[11px] text-[var(--workspace-muted)]">{user?.email || ""}</p>
                </div>
              )}
            </Link>
            <button
              type="button"
              onClick={handleSignOut}
              aria-label="Sign out"
              data-rail-hint={collapsed ? "Sign out" : undefined}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-rose-500/10 hover:text-rose-400"
            >
              <IconSignOut />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
