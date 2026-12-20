import { can } from "@/lib/permissions";
import { useQuery } from "@tanstack/react-query";
import { useAuth, type ActiveWorkspace } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";

export type Connection = { code: string; title: string; enabled: boolean; updatedAt: string };
export const canManage = (workspace: ActiveWorkspace) => can(workspace, "integrations:manage");
export const settingsUrl = "/dashboard/settings?tab=integrations#qase";

export function useQase() {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const query = useQuery({
    queryKey: ["qase", workspace?.id, "connection"],
    enabled: !!workspace,
    staleTime: 0,
    retry: false,
    queryFn: ({ signal }) => fetchJson<{ connection: Connection | null }>("/api/qase/connection", { signal }),
  });
  return { workspace, query, connection: query.data?.connection };
}

export function qasePost<T>(path: string, body: unknown) {
  return fetchJson<T>("/api/qase/" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

export const field = "w-full min-w-0 rounded-lg border border-white/15 bg-[#10151d] px-3 py-2.5 text-sm! text-white outline-none focus:border-cyan-400 disabled:opacity-55";
const button = "inline-flex min-h-10 items-center justify-center whitespace-nowrap rounded-lg px-3.5 py-2 text-sm! font-medium! transition-colors disabled:cursor-not-allowed disabled:opacity-45";
export const primary = button + " bg-cyan-300 text-slate-950 hover:bg-cyan-200";
export const secondary = button + " border border-white/15 text-slate-200 hover:bg-white/5";
export const danger = button + " text-rose-300 hover:bg-rose-400/10";
export const hint = "text-xs leading-5 text-slate-400";
