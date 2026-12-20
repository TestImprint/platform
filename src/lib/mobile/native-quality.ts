import { performance } from "node:perf_hooks";
import type { RunnerContext } from "../runner/step-executor";
import type { FrozenMobileTarget, MobileStepDefinition, NativeQualityCheck, NativeQualityReport } from "./types";
import { redactMobileText } from "./privacy";
import { interpolateRuntime } from "../runner/api-steps";

export const nativeQualityCommands = new Set(["measureStartup", "assertMemory", "assertNoCrashes", "setNetwork", "setPermission", "backgroundApp", "resumeApp"]);
export class NativeQualityError extends Error { constructor(message: string, readonly status: "failed" | "unsupported" | "error" = "error") { super(message); } }
export interface NativeQualityDriver {
  target: FrozenMobileTarget; signal?: AbortSignal; capabilities: Record<string, unknown>;
  mobile<T = unknown>(script: string, args: Record<string, unknown>, timeout?: number, cleanup?: boolean): Promise<T>;
  command<T = unknown>(method: string, suffix: string, body?: unknown, timeout?: number, cleanup?: boolean): Promise<T>;
  find(selector: NonNullable<MobileStepDefinition["selector"]>, timeout?: number): Promise<string>;
}
/** Keep schema enums/timestamps intact while scrubbing user/device diagnostics. */
export function redactNativeQualityReport(report: NativeQualityReport, secrets: string[]): NativeQualityReport {
  const clean = (value: unknown): unknown => typeof value === "string" ? redactMobileText(value, secrets) : Array.isArray(value) ? value.map(clean) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, /password|token|authorization|secret|credential/i.test(key) ? "[REDACTED]" : clean(child)])) : value;
  return { ...report, capabilities: report.capabilities.map((capability) => ({ ...capability, ...(capability.reason ? { reason: redactMobileText(capability.reason, secrets) } : {}) })), checks: report.checks.map((check) => ({ ...check, ...(check.message ? { message: redactMobileText(check.message, secrets) } : {}), ...(check.details ? { details: clean(check.details) as Record<string, unknown> } : {}) })) };
}
const unsupported = (message: string): never => { throw new NativeQualityError(message, "unsupported"); };
const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal?.throwIfAborted(); const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  function stop() { clearTimeout(timer); reject(new Error("Native quality observation was cancelled.")); }
  signal?.addEventListener("abort", stop, { once: true });
});

export function memoryPssMiB(table: unknown): number {
  if (!Array.isArray(table) || !Array.isArray(table[0]) || table.length < 2) unsupported("The Android driver returned no memory samples.");
  const rows = table as unknown[][], column = rows[0].findIndex((name) => String(name).toLowerCase() === "totalpss");
  if (column < 0) unsupported("Android memory evidence does not contain totalPss; a memory budget cannot be evaluated.");
  const rawValues = rows.slice(1).map((row) => Array.isArray(row) ? row[column] : null);
  if (!rawValues.length || rawValues.some((value) => !(typeof value === "number" || typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)))) unsupported("Android memory evidence contains missing samples.");
  const values = rawValues.map(Number);
  if (values.some((value) => !Number.isFinite(value) || value <= 0)) unsupported("Android memory evidence contains invalid or zero process samples.");
  return Math.max(...values) / 1024;
}

type LogEntry = { timestamp: number; message: string };
function logs(value: unknown): LogEntry[] {
  if (!Array.isArray(value) || value.length > 20000 || value.some((entry) => !entry || typeof entry !== "object" || !Number.isFinite(entry.timestamp) || typeof entry.message !== "string")) unsupported("Crash monitoring requires timestamped Android logcat entries.");
  return (value as LogEntry[]).map((entry) => ({ timestamp: entry.timestamp, message: entry.message.slice(0, 8000) }));
}
export function scopedCrashEvents(entries: LogEntry[], appId: string): Array<LogEntry & { kind: "crash" | "anr" }> {
  const escaped = appId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), packageMatch = new RegExp(`(?:^|[\\s,:>])${escaped}(?=[:\\s,)<>]|$)`);
  return entries.flatMap<LogEntry & { kind: "crash" | "anr" }>((entry, index) => {
    if (!packageMatch.test(entry.message)) return [];
    const neighborhood = entries.slice(Math.max(0, index - 8), Math.min(entries.length, index + 3)).map((item) => item.message).join("\n");
    if (/\bANR in\b|\bam_anr\b|Application Not Responding/i.test(entry.message)) return [{ ...entry, kind: "anr" as const }];
    if (/\bam_crash\b|FATAL EXCEPTION|Fatal signal|\bsignal \d+ \(SIG|terminating.*uncaught/i.test(entry.message) || /\bProcess:\s*/.test(entry.message) && /FATAL EXCEPTION|Fatal signal/.test(neighborhood) || />>>/.test(entry.message) && /Fatal signal|\bsignal \d+/.test(neighborhood)) return [{ ...entry, kind: "crash" as const }];
    return [];
  });
}

export class NativeQualitySession {
  readonly report: NativeQualityReport;
  cleanupRequired = false;
  private restore = new Map<string, () => Promise<void>>();
  private cleanupPromise?: Promise<void>;
  private crashBaseline?: Set<string>;
  private baselineError?: string;
  private crashObservedAt?: string;
  private crashBaselineTimestamp = 0;
  private observedLogs: LogEntry[] = [];
  private speedChanged = false;
  constructor(private driver: NativeQualityDriver) {
    const android = driver.target.platform === "android";
    this.report = { schemaVersion: 1, startedAt: new Date().toISOString(), checks: [], capabilities: [
      { name: "startup", supported: driver.target.mode === "native", reason: "Automation-observed launch-to-visible readiness includes driver/network latency." },
      { name: "memory", supported: android ? null : false, reason: android ? "Requires UiAutomator2 memoryinfo performance data." : "Portable iOS process-memory evidence is unavailable through this adapter." },
      { name: "crash", supported: android ? null : false, reason: android ? "Requires timestamped logcat captured from a run-start baseline." : "Portable iOS crash/ANR evidence is unavailable through this adapter." },
      { name: "network", supported: android && driver.target.deviceKind !== "cloud" ? null : false, reason: "Android local connectivity; throttling requires an emulator. Cloud and iOS conditions require a provider-specific adapter." },
      { name: "permission", supported: android || driver.target.deviceKind === "simulator" ? null : false, reason: "Android runtime permissions or iOS simulator privacy services only." },
      { name: "lifecycle", supported: driver.target.mode === "native" },
    ] };
  }
  private appId(step: MobileStepDefinition) {
    const ios = this.driver.target.platform === "ios", key = ios ? "bundleId" : "appPackage";
    const value = step.appId || this.driver.target.app?.[key] || this.driver.capabilities[`appium:${key}`] || this.driver.capabilities[key];
    if (typeof value !== "string" || !/^[A-Za-z0-9_.-]{1,250}$/.test(value)) throw new NativeQualityError("Provide the app package/bundle ID for this native check.");
    return value;
  }
  private identity(appId: string) { return this.driver.target.platform === "ios" ? { bundleId: appId } : { appId }; }
  private push(check: NativeQualityCheck) { this.report.checks.push(check); if (this.report.checks.length > 100) this.report.checks.shift(); }
  async prepare(steps: MobileStepDefinition[]) {
    if (!steps.some((step) => step.command === "assertNoCrashes")) return;
    try {
      if (this.driver.target.platform !== "android") unsupported("Crash/ANR checks require Android logcat; iOS evidence is not implemented.");
      const types = await this.driver.command<unknown>("GET", "/se/log/types");
      if (!Array.isArray(types) || !types.includes("logcat") || this.driver.capabilities["appium:skipLogcatCapture"] === true) unsupported("The Appium server does not expose captured logcat. Enable Android log capture before requiring a crash check.");
      const baseline = logs(await this.driver.command("POST", "/se/log", { type: "logcat" }));
      this.crashBaseline = new Set(baseline.map((entry) => `${entry.timestamp}:${entry.message}`));
      this.crashBaselineTimestamp = baseline.reduce((latest, entry) => Math.max(latest, entry.timestamp), 0);
      this.crashObservedAt = new Date().toISOString();
    } catch (error) { this.baselineError = error instanceof Error ? error.message : "Logcat baseline is unavailable."; }
  }
  async execute(step: MobileStepDefinition, context: RunnerContext, stepId = `native-${this.report.checks.length + 1}`): Promise<void> {
    const kind: NativeQualityCheck["kind"] = step.command === "measureStartup" ? "startup" : step.command === "assertMemory" ? "memory" : step.command === "assertNoCrashes" ? "crash" : step.command === "setNetwork" ? "network" : step.command === "setPermission" ? "permission" : "lifecycle";
    const check: NativeQualityCheck = { stepId, kind, status: "passed", startedAt: new Date().toISOString(), finishedAt: "", source: "appium" };
    try {
      this.driver.signal?.throwIfAborted();
      if (["measureStartup", "assertMemory", "assertNoCrashes", "backgroundApp", "resumeApp"].includes(step.command) && this.driver.target.mode !== "native") unsupported("App lifecycle and native quality checks require a native app target.");
      switch (step.command) {
        case "measureStartup": {
          const appId = this.appId(step), identity = this.identity(appId), mode = step.startupMode ?? "cold";
          if (mode === "cold") await this.driver.mobile("terminateApp", identity);
          const started = performance.now(), maximum = step.maxDurationMs!;
          check.source = "automation-observed-app-readiness"; check.details = { appId, startupMode: mode, readiness: "visible-selector", includesTermination: false };
          try {
            await this.driver.mobile(this.driver.target.platform === "ios" && mode === "cold" ? "launchApp" : "activateApp", identity, maximum);
            const deadline = started + maximum;
            const id = await this.driver.find({ ...step.selector!, value: interpolateRuntime(step.selector!.value, context.vars) }, Math.max(100, deadline - performance.now()));
            while (!await this.driver.command<boolean>("GET", `/element/${encodeURIComponent(id)}/displayed`, undefined, Math.max(1, deadline - performance.now()))) { if (performance.now() >= deadline) throw new NativeQualityError("The app readiness element was not visible within its startup budget.", "failed"); await pause(100, this.driver.signal); }
          } catch (error) {
            if (/no such element|timeout|timed out/i.test(String(error))) throw new NativeQualityError("The app did not become visibly ready within its startup budget.", "failed");
            throw error;
          } finally { check.metric = { name: "launchToVisibleMs", value: Math.round(performance.now() - started), unit: "ms", maximum, includesDriverLatency: true }; }
          if (check.metric.value > maximum) throw new NativeQualityError("App startup readiness exceeded its budget.", "failed");
          break;
        }
        case "assertMemory": {
          if (this.driver.target.platform !== "android") unsupported("Process-memory budgets require Android UiAutomator2 memoryinfo. iOS memory is unavailable.");
          const appId = this.appId(step), types = await this.driver.mobile<unknown>("getPerformanceDataTypes", {});
          if (!Array.isArray(types) || !types.includes("memoryinfo")) unsupported("This driver/provider does not expose Android memoryinfo.");
          const value = memoryPssMiB(await this.driver.mobile("getPerformanceData", { packageName: appId, dataType: "memoryinfo" }));
          check.source = "android-dumpsys-memoryinfo"; check.metric = { name: "totalPssMiB", value, unit: "MiB", maximum: step.maxMemoryMb! }; check.details = { appId };
          if (value > step.maxMemoryMb!) throw new NativeQualityError("Android proportional memory exceeded its budget.", "failed");
          break;
        }
        case "assertNoCrashes": {
          if (!this.crashBaseline) unsupported(this.baselineError || "A run-start logcat baseline is required before asserting no crashes/ANRs.");
          const appId = this.appId(step), fresh = logs(await this.driver.command("POST", "/se/log", { type: "logcat" })).filter((entry) => entry.timestamp >= this.crashBaselineTimestamp && !this.crashBaseline!.has(`${entry.timestamp}:${entry.message}`));
          this.observedLogs.push(...fresh); this.observedLogs = this.observedLogs.slice(-10000);
          for (const entry of fresh) this.crashBaseline!.add(`${entry.timestamp}:${entry.message}`);
          while (this.crashBaseline!.size > 20000) this.crashBaseline!.delete(this.crashBaseline!.values().next().value!);
          const events = scopedCrashEvents(this.observedLogs, appId);
          check.source = "android-logcat-since-run-baseline"; check.metric = { name: "crashAndAnrEvents", value: events.length, unit: "events", maximum: 0 }; check.details = { appId, observedFrom: this.crashObservedAt, crashCount: events.filter((entry) => entry.kind === "crash").length, anrCount: events.filter((entry) => entry.kind === "anr").length, events: events.slice(-12).map((entry) => ({ ...entry, message: redactMobileText(entry.message, context.secretValues).slice(0, 1000) })) };
          if (events.length) throw new NativeQualityError("App crash/ANR events were observed during this run.", "failed");
          break;
        }
        case "setNetwork": await this.network(step, check); break;
        case "setPermission": await this.permission(step, check); break;
        case "backgroundApp": case "resumeApp": {
          const appId = this.appId(step), seconds = step.backgroundSeconds ?? 0;
          if (step.command === "backgroundApp") await this.driver.mobile("backgroundApp", { seconds: seconds === 0 && this.driver.target.platform === "ios" ? -1 : seconds }, seconds * 1000 + 15_000);
          else await this.driver.mobile("activateApp", this.identity(appId));
          const state = await this.driver.mobile<unknown>("queryAppState", this.identity(appId));
          const expectForeground = step.command === "resumeApp" || seconds > 0;
          if (typeof state !== "number") unsupported("The driver returned no app-state evidence for the lifecycle action.");
          check.source = "appium-app-state"; check.details = { appId, state, expectedState: expectForeground ? "foreground" : "background", ...(step.command === "backgroundApp" ? { backgroundSeconds: seconds } : {}) };
          if (expectForeground ? state !== 4 : ![2, 3].includes(Number(state))) throw new NativeQualityError("App did not reach the expected foreground/background state.", "failed");
          break;
        }
        default: unsupported("Unsupported native quality command.");
      }
      const capability = this.report.capabilities.find((item) => item.name === kind); if (capability) capability.supported = true;
    } catch (error) {
      check.status = error instanceof NativeQualityError ? error.status : /unknown command|not (?:yet )?implemented|not supported|unsupported|not been enabled|not allowed/i.test(String(error)) ? "unsupported" : "error";
      check.message = redactMobileText(error instanceof Error ? error.message : String(error), context.secretValues).slice(0, 1500);
      if (check.status === "unsupported") { const capability = this.report.capabilities.find((item) => item.name === kind); if (capability) { capability.supported = false; capability.reason = check.message; } }
      throw new NativeQualityError(check.message, check.status);
    } finally { check.finishedAt = new Date().toISOString(); this.push(check); }
  }
  private async network(step: MobileStepDefinition, check: NativeQualityCheck) {
    const target = this.driver.target, profile = step.networkProfile!;
    if (target.platform !== "android" || target.deviceKind === "cloud") unsupported("Appium network conditions require a local Android device/emulator; iOS/cloud provider network control is unavailable.");
    if (target.deviceKind === "physical" && (!target.udid || !/^[A-Za-z0-9-]+$/.test(target.udid))) unsupported("Device-wide connectivity changes require a USB-connected Android device; Wi-Fi/unknown ADB transport could lose its control channel.");
    if (!["online", "offline"].includes(profile) && target.deviceKind !== "emulator") unsupported("Appium slow-network presets work only on Android emulators. Use browser network conditions or a provider with explicit shaping support.");
    const read = async (cleanup = false) => {
      const value = await this.driver.mobile<Record<string, unknown>>("getConnectivity", { services: ["wifi", "data", "airplaneMode"] }, 10_000, cleanup);
      if (!value || !["wifi", "data", "airplaneMode"].every((key) => typeof value[key] === "boolean")) unsupported("The Android driver returned incomplete connectivity evidence.");
      return value as Record<"wifi" | "data" | "airplaneMode", boolean>;
    };
    if (!this.restore.has("network")) {
      const before = await read();
      this.restore.set("network", async () => { if (this.speedChanged) await this.driver.mobile("networkSpeed", { speed: "full" }, 10_000, true); await this.driver.mobile("setConnectivity", before, 10_000, true); const after = await read(true); if (Object.keys(before).some((key) => after[key as keyof typeof after] !== before[key as keyof typeof before])) throw new Error("Android connectivity restoration could not be verified."); });
    }
    const desired = profile === "offline" ? { wifi: false, data: false } : profile === "online" ? { wifi: true, data: true, airplaneMode: false } : { wifi: false, data: true, airplaneMode: false };
    await this.driver.mobile("setConnectivity", desired);
    const presets: Record<string, string> = { "slow-3g": "umts", "fast-3g": "hsdpa", lte: "lte", online: "full" };
    if (target.deviceKind === "emulator" && profile !== "offline") { this.speedChanged = true; await this.driver.mobile("networkSpeed", { speed: presets[profile] }); }
    const actual = await read();
    if (Object.entries(desired).some(([key, value]) => actual[key as keyof typeof actual] !== value)) throw new NativeQualityError("Android network service state did not match the requested profile.", "failed");
    check.source = "appium-android-connectivity"; check.details = { profile, scope: target.deviceKind === "emulator" ? "emulator-wifi-cellular" : "device-wifi-cellular", actual, ...(target.deviceKind === "emulator" && profile !== "offline" ? { emulatorPreset: presets[profile], throughputMeasured: false, cleanupPreset: "full" } : {}) };
  }
  private async permission(step: MobileStepDefinition, check: NativeQualityCheck) {
    const appId = this.appId(step), permission = step.permission!, target = this.driver.target;
    if (target.platform === "android") {
      if (permission.state === "reset") unsupported("Android supports grant/deny runtime permission checks; resetting prompt flags is unavailable.");
      if (!/^android\.permission\.[A-Z_]+$/.test(permission.name)) unsupported("Android permission names must be full android.permission constants.");
      const granted = await this.driver.mobile<unknown>("getPermissions", { type: "granted", appPackage: appId });
      const requested = await this.driver.mobile<unknown>("getPermissions", { type: "requested", appPackage: appId });
      if (!Array.isArray(granted) || !Array.isArray(requested) || !requested.includes(permission.name)) unsupported("The selected app does not expose that declared runtime permission.");
      const key = `permission:${appId}:${permission.name}`, before = (granted as unknown[]).includes(permission.name);
      const change = async (grant: boolean, cleanup = false) => { await this.driver.mobile("changePermissions", { permissions: [permission.name], action: grant ? "grant" : "revoke", appPackage: appId, target: "pm" }, 10_000, cleanup); const actual = await this.driver.mobile<unknown>("getPermissions", { type: "granted", appPackage: appId }, 10_000, cleanup); if (!Array.isArray(actual) || actual.includes(permission.name) !== grant) throw new Error("Android permission state could not be verified."); };
      if (!this.restore.has(key)) this.restore.set(key, () => change(before, true));
      await change(permission.state === "grant");
      check.source = "appium-android-runtime-permission";
    } else {
      if (target.deviceKind !== "simulator") unsupported("Programmatic iOS permission changes are supported only on simulators. Physical iOS uses explicit system-alert interactions.");
      if (!["calendar", "contacts", "photos", "microphone", "motion", "reminders", "siri"].includes(permission.name)) unsupported("This iOS simulator privacy service cannot be queried and restored by the adapter.");
      const before = await this.driver.mobile<unknown>("getPermission", { bundleId: appId, service: permission.name });
      if (!["yes", "no", "unset"].includes(String(before))) unsupported("The iOS permission state cannot be restored exactly (including limited-access states).");
      const change = async (state: string, cleanup = false) => { await this.driver.mobile("setPermission", { bundleId: appId, access: { [permission.name]: state } }, 10_000, cleanup); if (await this.driver.mobile("getPermission", { bundleId: appId, service: permission.name }, 10_000, cleanup) !== state) throw new Error("iOS simulator permission state could not be verified."); };
      const key = `permission:${appId}:${permission.name}`;
      if (!this.restore.has(key)) this.restore.set(key, () => change(String(before), true));
      await change({ grant: "yes", deny: "no", reset: "unset" }[permission.state]); check.source = "appium-ios-simulator-privacy";
    }
    check.details = { appId, permission: permission.name, state: permission.state, restoration: "original-state-on-session-close" };
  }
  cleanup(): Promise<void> {
    return this.cleanupPromise ??= (async () => {
      const errors: string[] = [];
      for (const [name, restore] of [...this.restore.entries()].reverse()) {
        try { await restore(); } catch { errors.push(name); }
      }
      this.report.finishedAt = new Date().toISOString();
      if (errors.length) { this.cleanupRequired = true; throw new Error(`Native condition restoration failed (${errors.map((name) => name.split(":")[0]).join(", ")}); inspect the device before reuse.`); }
    })();
  }
}
