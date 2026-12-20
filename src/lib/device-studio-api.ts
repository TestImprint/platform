import { queryOptions } from "@tanstack/react-query";
import { fetchJson } from "./fetch-json";
import type { DeviceSetupDiagnostics, PublicStudioSession, StudioAction } from "./mobile/studio-types";
export const studioKeys = { all: ["device-studio"] as const, session: (id: string) => ["device-studio", id] as const };
export const studioSessionsQuery = () => queryOptions({ queryKey: [...studioKeys.all, "sessions"], queryFn: () => fetchJson<{ sessions: PublicStudioSession[] }>("/api/device-lab/studio/sessions"), refetchInterval: 5000 });
export const studioSessionQuery = (id: string) => queryOptions({ queryKey: studioKeys.session(id), queryFn: () => fetchJson<{ session: PublicStudioSession }>(`/api/device-lab/studio/sessions/${id}`), refetchInterval: 1500, enabled: !!id });
export function studioRequest<T = unknown>(path: string, body?: unknown, method = "POST") { return fetchJson<T>(`/api/device-lab/studio/${path}`, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) }); }
export const studioCommand = (id: string, type: "snapshot" | "action" | "stop", action?: StudioAction) => studioRequest(`sessions/${id}/commands`, { type, requestId: crypto.randomUUID(), action });
export type SetupStatus = { location: { id: string; name: string; status: string; lastSeenAt?: string }; report: DeviceSetupDiagnostics | null; reportedAt?: string; pending: boolean };
