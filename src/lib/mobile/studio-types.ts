import type { FrozenMobileTarget, MobileConnection, MobileStepDefinition } from "./types";
import type { FlowStep } from "../runner/types";

export type SetupDiagnostic = { key: string; status: "passed" | "failed" | "warning" | "not_checked"; summary: string; detail?: string; fix?: string; checkedAt: string };
export type DeviceSetupDiagnostics = { platform: string; checkedAt: string; checks: SetupDiagnostic[]; devices: Array<{ name: string; platform: string; kind: string; platformVersion: string }>; verifiedSession: false };
export type StudioSnapshot = { capturedAt: string; screenshot?: string; source: string; width: number; height: number; screenshotWithheld?: string; context?: string };
export type StudioState = { phase: "starting" | "active" | "stopping" | "closed" | "error"; snapshot?: StudioSnapshot; steps: FlowStep[]; error?: string; cleanupRequired?: boolean; actualDevice?: Record<string, unknown> };
export type StudioAction = { type: "mobile"; mobile: MobileStepDefinition; record?: boolean; variableName?: string } | { type: "navigate"; url: string; record?: boolean };
/** Connector-only state. The API stores this encrypted and never returns it to a browser. */
export type StudioDriverState = { sessionId: string; variables: Record<string, string>; secretValues: string[]; sensitiveMedia: boolean; creationUncertain?: boolean; originalOrientation?: string };
export type StudioJob = { commandId: string; sessionId: string; sessionToken: string; claimToken: string; type: "start" | "snapshot" | "action" | "stop"; target: FrozenMobileTarget; connection: MobileConnection; driverState?: StudioDriverState; payload: { action?: StudioAction; targetUrl?: string }; appDownloadUrl?: string };
export type StudioCompletion = { snapshot?: StudioSnapshot; driverState?: StudioDriverState; actualDevice?: Record<string, unknown>; error?: string; cleanupRequired?: boolean; sensitiveInput?: boolean };
export type PublicStudioSession = { id: string; deviceId: string; userId: string; status: string; expiresAt: string; startedAt: string; endedAt?: string | null; target: FrozenMobileTarget; state: StudioState; canControl: boolean; pendingCommands: number; recordedStepCount?: number };
