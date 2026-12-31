import { useEffect, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";

const pages: Record<string, string> = {
  "": "Dashboard",
  flows: "Tests",
  projects: "Projects",
  suites: "Suites",
  "test-cases": "Test Cases",
  runs: "Runs",
  releases: "Releases",
  security: "Security",
  "test-plans": "Test plans",
  requirements: "Requirements",
  "test-data": "Test Data & Impact",
  "cloud-recorder": "Cloud Recorder",
  "device-lab": "Device Lab",
  devices: "Devices",
  healing: "Healing",
  locations: "Locations",
  schedules: "Schedules",
  settings: "Settings",
  platform: "Platform Workbench",
  quality: "Quality Lab",
  studio: "Team tools",
  "testing-lab": "Testing Lab",
  "admin/workspaces": "Workspace administration",
};
const tabs: Record<string, string> = {
  "settings/ai": "AI",
  "settings/beta": "Beta administration",
  "settings/sso": "Single sign-on",
  "settings/updates": "System updates",
  "quality/incidents": "Failures",
  "quality/reviews": "Reviews",
  "studio/board": "QA board",
  "studio/overview": "My dashboard",
  "studio/reports": "Release reports",
  "studio/ai": "AI Studio",
  "studio/automation": "Automation Studio",
  "studio/admin": "Workspace controls",
};
const resourcePattern =
  /^(flows|suites|test-cases|runs|releases|test-plans|views)\/([A-Za-z0-9_-]{1,160})$/;
const safeTab = /^[a-zA-Z0-9_-]{1,48}$/;
function resource(key: string) {
  const m = resourcePattern.exec(key);
  return m ? { kind: m[1], id: m[2] } : undefined;
}
function pageInfo(key: string) {
  const [page, tab] = key.split("?");
  if (
    !Object.hasOwn(pages, page) ||
    (tab &&
      (!safeTab.test(tab) ||
        !["settings", "platform", "quality", "studio", "testing-lab"].includes(
          page,
        )))
  )
    return;
  const title = tab
    ? (tabs[page + "/" + tab] ??
      tab.replace(/[-_]/g, " ").replace(/^./, (s) => s.toUpperCase()))
    : pages[page];
  return {
    label: title,
    title,
    href:
      "/dashboard" +
      (page ? "/" + page : "") +
      (tab ? "?" + (page === "testing-lab" ? "area" : "tab") + "=" + tab : ""),
  };
}
export function useStoredList(key: string, limit: number) {
  const read = () => {
    try {
      const items: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (Array.isArray(items))
        return [
          ...new Set(
            items.filter(
              (s): s is string => typeof s === "string" && s.length < 256,
            ),
          ),
        ].slice(0, limit);
    } catch {
      /* Private browsing may disable storage. */
    }
    return [] as string[];
  };
  const [items, set] = useState(read);
  useEffect(() => {
    function sync(e: StorageEvent) {
      if (e.key === key || e.key === null) set(read());
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);
  function save(next: string[]) {
    const unique = [...new Set(next)].slice(0, limit);
    set(unique);
    try {
      localStorage.setItem(key, JSON.stringify(unique));
    } catch {
      /* In-memory only. */
    }
  }
  return { items, save };
}
type Metadata = { kind: string; id: string; title: string; label: string };
export function useDestinations(
  scope: string,
  workspace: string,
  showList: boolean,
  admin: boolean,
) {
  const { pathname, searchStr } = useLocation();
  const pieces = pathname.replace(/^\/dashboard\/?/, "").replace(/\/$/, "");
  const page = pieces === "admin/workspaces" ? pieces : pieces.split("/")[0];
  const params = new URLSearchParams(searchStr);
  const view =
    page === "test-cases" && !pieces.includes("/") ? params.get("view") : null;
  const tab = params.get(page === "testing-lab" ? "area" : "tab");
  const key = resource(pieces)
    ? pieces
    : view && resource("views/" + view)
      ? "views/" + view
      : page + (tab && pageInfo(page + "?" + tab) ? "?" + tab : "");
  const current = resource(key);
  const parent = page === "test-plans" ? "releases" : page;
  const roots = pageInfo(parent);
  const favorites = useStoredList(scope + ":favorites", 16);
  const recent = useStoredList(scope + ":recent", 12);
  const meta = useQuery({
    queryKey: ["navbar", scope, "item", key],
    queryFn: ({ signal }) =>
      fetchJson<Metadata>(
        "/api/navbar/resource?" + new URLSearchParams(current),
        { signal, headers: { "X-Workspace": workspace } },
      ),
    enabled: !!workspace && !!current,
    staleTime: 30000,
    retry: false,
  });
  const item = current ? (meta.isError ? undefined : meta.data) : pageInfo(key);
  const ready = !!item && !!workspace;
  // Store only route identifiers. Titles and private views must be reauthorized on reopening.
  useEffect(() => {
    if (
      ready &&
      key !== "" &&
      !["settings", "admin/workspaces", "cloud-recorder"].includes(page)
    ) {
      recent.save([key, ...recent.items]);
    }
    // Only record an actual visit. Clearing history must leave the current page out.
  }, [ready, key]);
  const keys = [...new Set([...favorites.items, ...recent.items])];
  const refs = keys.map(resource).filter((r) => !!r);
  const batch = useQuery({
    queryKey: ["navbar", scope, "resources", refs],
    queryFn: ({ signal }) =>
      fetchJson<{ items: Metadata[] }>("/api/navbar/resources", {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          "X-Workspace": workspace,
        },
        body: JSON.stringify({ items: refs }),
      }),
    enabled: showList && !!workspace && refs.length > 0,
    retry: false,
    staleTime: 0,
  });
  function entry(k: string) {
    if (k === "admin/workspaces" && !admin) return;
    const ref = resource(k);
    if (!ref) return pageInfo(k);
    const info =
      !batch.isError &&
      batch.data?.items.find((r) => r.kind === ref.kind && r.id === ref.id);
    if (!info) return;
    return {
      ...info,
      href:
        ref.kind === "views"
          ? "/dashboard/test-cases?view=" + ref.id
          : "/dashboard/" + k,
    };
  }
  const pinned = favorites.items.includes(key);
  function toggle(k: string) {
    const list = favorites.items;
    if (list.includes(k)) favorites.save(list.filter((v) => v !== k));
    else if (list.length < 16) favorites.save([k, ...list]);
  }
  return {
    key,
    ready,
    parent: current || key !== page ? roots : undefined,
    item,
    pinned,
    toggle,
    favorites,
    recent,
    entry,
    title:
      item?.label ??
      (current
        ? meta.isPending
          ? "Loading…"
          : "Details"
        : (roots?.title ?? "Workspace")),
    loading: refs.length > 0 && batch.isPending,
    error: refs.length > 0 && batch.isError,
    retry: batch.refetch,
  };
}
