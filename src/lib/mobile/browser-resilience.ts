import type { CDPSession, Page } from "playwright";
import type { MobileStepDefinition, NativeQualityCheck, NativeQualityReport } from "./types";
import { NativeQualityError } from "./native-quality";

/** Chrome protocol conditions affect this browser page, not the host device or API steps. */
export class BrowserResilienceSession {
  readonly report: NativeQualityReport = { schemaVersion: 1, startedAt: new Date().toISOString(), checks: [], capabilities: [{ name: "network", supported: null, reason: "Chrome page-scoped offline/throughput/latency emulation." }, { name: "permission", supported: null, reason: "Chrome origin-scoped geolocation, notifications, camera and microphone overrides." }, { name: "startup", supported: false, reason: "Native startup checks require Appium native mode." }, { name: "memory", supported: false, reason: "Native process memory requires Appium Android." }, { name: "crash", supported: false, reason: "Native crash/ANR monitoring requires Appium Android." }, { name: "lifecycle", supported: false, reason: "Native lifecycle controls require Appium native mode." }] };
  cleanupRequired = false;
  private cdp?: CDPSession;
  private networkChanged = false;
  private permissions = new Map<string, "granted" | "denied" | "prompt">();
  constructor(private page: Page) {}
  private async session() { return this.cdp ??= await this.page.context().newCDPSession(this.page); }
  async execute(step: MobileStepDefinition, stepId: string) {
    const kind = step.command === "setNetwork" ? "network" : step.command === "setPermission" ? "permission" : step.command === "measureStartup" ? "startup" : step.command === "assertMemory" ? "memory" : step.command === "assertNoCrashes" ? "crash" : "lifecycle";
    const check: NativeQualityCheck = { stepId, kind, status: "passed", startedAt: new Date().toISOString(), finishedAt: "", source: "chrome-devtools" };
    try {
      if (step.command === "setNetwork") {
        const session = await this.session(), profile = step.networkProfile!;
        const profiles = { online: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, "slow-3g": { offline: false, latency: 400, downloadThroughput: 500_000 / 8, uploadThroughput: 500_000 / 8 }, "fast-3g": { offline: false, latency: 150, downloadThroughput: 1_600_000 / 8, uploadThroughput: 750_000 / 8 }, lte: { offline: false, latency: 70, downloadThroughput: 12_000_000 / 8, uploadThroughput: 5_000_000 / 8 } };
        this.networkChanged = true;
        await session.send("Network.enable"); await session.send("Network.emulateNetworkConditions", profiles[profile]);
        const online = await this.page.evaluate(() => navigator.onLine);
        if (online === profiles[profile].offline) throw new NativeQualityError("Chrome online-state evidence does not match the requested condition.", "failed");
        check.details = { scope: "browser-page", profile, ...profiles[profile], throughputMeasured: false };
      } else if (step.command === "setPermission") {
        const permission = step.permission!, origin = new URL(this.page.url()).origin;
        if (!["geolocation", "notifications", "camera", "microphone"].includes(permission.name) || !/^https?:/.test(origin)) throw new NativeQualityError("Chrome permission overrides support geolocation, notifications, camera and microphone on HTTP(S) origins.", "unsupported");
        const read = () => this.page.evaluate(async (name) => (await navigator.permissions.query({ name: name as PermissionName })).state, permission.name);
        const before = await read(), key = `${origin}\n${permission.name}`;
        if (!this.permissions.has(key)) this.permissions.set(key, before);
        const setting = { grant: "granted", deny: "denied", reset: "prompt" }[permission.state] as "granted" | "denied" | "prompt";
        await (await this.session()).send("Browser.setPermission", { permission: { name: permission.name }, setting, origin });
        if (await read() !== setting) throw new NativeQualityError("Chrome permission state did not match its requested setting.", "failed");
        check.details = { scope: "browser-origin", origin, permission: permission.name, state: permission.state, restoration: "original-state-on-session-close" };
      } else throw new NativeQualityError("Native quality/lifecycle commands require an Appium native target; browser conditions support network and permissions.", "unsupported");
      const capability = this.report.capabilities.find((item) => item.name === kind); if (capability) capability.supported = true;
    } catch (error) {
      check.status = error instanceof NativeQualityError ? error.status : "error"; check.message = error instanceof Error ? error.message : "Chrome resilience command failed.";
      throw error;
    } finally { check.finishedAt = new Date().toISOString(); this.report.checks.push(check); if (this.report.checks.length > 100) this.report.checks.shift(); }
  }
  async cleanup() {
    if (!this.cdp) { this.report.finishedAt = new Date().toISOString(); return; }
    try {
      if (this.networkChanged) await this.cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      for (const [key, setting] of this.permissions) { const [origin, name] = key.split("\n"); await this.cdp.send("Browser.setPermission", { permission: { name }, setting, origin }); }
    } catch { this.cleanupRequired = true; throw new Error("Chrome network/permission conditions could not be restored before session cleanup."); }
    finally { await this.cdp.detach().catch(() => undefined); this.report.finishedAt = new Date().toISOString(); }
  }
}
