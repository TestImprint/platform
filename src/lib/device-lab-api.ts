import { queryOptions } from "@tanstack/react-query";
import { fetchJson } from "./fetch-json";
import type { MobileDeviceKind, MobileDriver, MobilePlatform, FrozenMobileTarget } from "./mobile/types";

export type LabDevice = {
  id: string; name: string; platform: MobilePlatform; kind: MobileDeviceKind; driver: MobileDriver;
  status: "available" | "busy" | "offline"; enabled: boolean; platformVersion?: string | null;
  browserName?: string | null; privateLocationId?: string | null; providerId?: string | null;
  capabilities: { web?: boolean; native?: boolean; browsers?: string[] };
  udid?: string | null;
  lastSeenAt?: string | null; leaseExpiresAt?: string | null;
};
export type LabProvider = {
  id: string; name: string; provider: "appium" | "browserstack" | "saucelabs";
  privateLocationId?: string | null; config: Record<string, unknown>; hasCredentials: boolean; enabled?: boolean;
};
export type LabApp = {
  id: string; name: string; platform: MobilePlatform; kind?: string; fileName?: string | null;
  remoteRef?: string | null; appPackage?: string | null; bundleId?: string | null; createdAt: string;
};
export type LabSession = {
  id: string; deviceId: string; userId?: string | null; runId?: string | null; status?: string;
  expiresAt: string; createdAt: string; device?: Pick<LabDevice, "name" | "platform">;
};
export type MobileOptions = FrozenMobileTarget["options"];
export type MobileRunInput = { mobileDeviceId?: string; mobileMode?: "web" | "native"; appBuildId?: string; mobileOptions?: MobileOptions };
export type MobileTargetDraft = { target: "browser" | "device"; mobileDeviceId: string; mobileMode: "web" | "native"; appBuildId: string; mobileOptions: MobileOptions };
export const emptyMobileTarget: MobileTargetDraft = { target: "browser", mobileDeviceId: "", mobileMode: "web", appBuildId: "", mobileOptions: {} };
export const deviceLabKeys = { all: ["device-lab"] as const, devices: ["device-lab", "devices"] as const, providers: ["device-lab", "providers"] as const, apps: ["device-lab", "apps"] as const, sessions: ["device-lab", "sessions"] as const };
export const labDevicesQuery = () => queryOptions({ queryKey: deviceLabKeys.devices, queryFn: () => fetchJson<{ devices: LabDevice[] }>("/api/device-lab/devices"), refetchInterval: 15_000 });
export const labAppsQuery = () => queryOptions({ queryKey: deviceLabKeys.apps, queryFn: () => fetchJson<{ apps: LabApp[] }>("/api/device-lab/apps") });
export const labProvidersQuery = () => queryOptions({ queryKey: deviceLabKeys.providers, queryFn: () => fetchJson<{ providers: LabProvider[] }>("/api/device-lab/providers") });
export const labSessionsQuery = () => queryOptions({ queryKey: deviceLabKeys.sessions, queryFn: () => fetchJson<{ sessions: LabSession[] }>("/api/device-lab/sessions"), refetchInterval: 15_000 });
export function labMutation<T = unknown>(path: string, method: string, data?: unknown) {
  return fetchJson<T>(`/api/device-lab/${path}`, { method, ...(data instanceof FormData ? { body: data } : data !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {}) });
}
export function mobileTargetError(target: MobileTargetDraft, devices: LabDevice[], apps: LabApp[]) {
  if (target.target === "browser") return null;
  const device = devices.find((item) => item.id === target.mobileDeviceId);
  if (!device) return "Choose a device from the lab.";
  if (!device.enabled || device.status !== "available") return "This device is unavailable. Refresh the lab inventory or choose another device.";
  if (!device.capabilities[target.mobileMode]) return `This device does not support ${target.mobileMode} testing.`;
  if (target.mobileMode === "native") {
    const app = apps.find((item) => item.id === target.appBuildId);
    if (!app) return "Choose an app build for native testing.";
    if (app.platform !== device.platform) return "The app build and device must use the same platform.";
  }
  return null;
}
