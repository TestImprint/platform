import { useQuery } from "@tanstack/react-query";
import type { EnvironmentSummary, ScheduleSummary } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import type { SuiteSummary } from "@/lib/types";

type ScheduleSuite = SuiteSummary & { executionConfig: string };

export function useScheduleSuites(workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: ["suites", "scheduler", workspaceId],
    queryFn: ({ signal }) =>
      fetchJson<ScheduleSuite[]>("/api/suites", {
        headers: { "X-Workspace": workspaceId },
        signal,
      }),
    enabled: enabled && !!workspaceId,
    staleTime: 30_000,
    retry: 1,
  });
}

function readConfig(raw?: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) ?? {};
  } catch {
    return {};
  }
}

function ids(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((v) => typeof v === "string" && v.length > 0))] : [];
}

// The runner uses the saved suite matrix unless the schedule overrides that dimension.
export function suiteTargets(raw?: string, overrides?: string) {
  const config = { ...readConfig(raw), ...readConfig(overrides) };
  const mobile = ids(config.mobileDeviceIds).length > 0;
  const cloud = ids(config.browserCloudTargetIds).length > 0;
  const environmentIds = ids(config.environmentIds);
  const native = mobile && config.mobileMode === "native";
  const browsers = ids(config.browsers).filter((b) => ["chromium", "firefox", "webkit"].includes(b));
  return {
    target: native ? "Saved app build" : environmentIds.length ? "Saved suite environments" : null,
    runner: mobile ? "Device Lab" : cloud ? "BrowserStack" : null,
    hosted: !mobile && !cloud && browsers.every((b) => b === "chromium"),
    browsers,
    environmentIds,
  };
}

export function useScheduleTargets(schedule: ScheduleSummary) {
  const workspaceId = useAuth().user?.activeWorkspace?.id ?? "";
  const suites = useScheduleSuites(workspaceId);
  const suite = suites.data?.find((item) => item.id === schedule.suiteId);
  const profile = suiteTargets(suite?.executionConfig, schedule.executionConfig);
  const requested = profile.environmentIds.length
    ? profile.environmentIds
    : schedule.environmentId
      ? [schedule.environmentId]
      : [];
  const environments = useQuery({
    queryKey: ["environments", "scheduler", workspaceId],
    queryFn: ({ signal }) =>
      fetchJson<EnvironmentSummary[]>("/api/environments", {
        headers: { "X-Workspace": workspaceId },
        signal,
      }),
    enabled: requested.length > 0 && !!workspaceId,
    staleTime: 30_000,
    retry: 1,
  });
  const resolved = requested.map((id) => environments.data?.find((env) => env.id === id));
  return {
    ...profile,
    loading: suites.isLoading || environments.isLoading,
    unavailable: !suite || resolved.some((env) => !env),
    environments: resolved.filter((env) => env !== undefined),
  };
}
