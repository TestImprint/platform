import { assertionCount, normalizeAssertion, validateAssertion } from "../runner/assertions";
import { BiometricSession, biometricCommands } from "./biometrics";
import type { FlowStep } from "../runner/types";
import type { RunnerContext } from "../runner/step-executor";
import { interpolateRuntime } from "../runner/api-steps";
import { validateMobileStep } from "./validation";
import type { FrozenMobileTarget, MobileConnection, MobileSelector, MobileStepDefinition } from "./types";
import { NativeQualitySession, nativeQualityCommands } from "./native-quality";

const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
type Fetcher = typeof fetch;
const abort = (signal?: AbortSignal) => { if (signal?.aborted) throw new Error("Mobile execution was cancelled or its lease was lost."); };
const delay = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  abort(signal);
  const timer = setTimeout(() => { signal?.removeEventListener("abort", cancelled); resolve(); }, ms);
  function cancelled() { clearTimeout(timer); reject(new Error("Mobile execution was cancelled or its lease was lost.")); }
  signal?.addEventListener("abort", cancelled, { once: true });
});

export class AppiumSession {
  id = "";
  creationUncertain = false;
  capabilities: Record<string, unknown> = {};
  private base: string;
  private closing?: Promise<void>;
  readonly nativeQuality: NativeQualitySession;
  readonly biometrics:BiometricSession;
  constructor(readonly target: FrozenMobileTarget, readonly connection: MobileConnection, readonly signal?: AbortSignal, private fetcher: Fetcher = fetch) {
    const url = new URL(connection.serverUrl);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Appium endpoint must be an HTTP(S) server URL without credentials, query or fragment.");
    this.base = url.toString().replace(/\/$/, "");
    this.nativeQuality = new NativeQualitySession(this); this.biometrics=new BiometricSession(this);
  }
  async request<T = unknown>(method: string, path: string, body?: unknown, timeout = 30_000, cleanup = false): Promise<T> {
    if (!cleanup) abort(this.signal);
    const response = await this.fetcher(`${this.base}${path}`, {
      method, redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(Math.max(1, Math.ceil(timeout))), ...(!cleanup && this.signal ? [this.signal] : [])]),
      headers: { "Content-Type": "application/json", ...(this.connection.username || this.connection.accessKey ? { Authorization: `Basic ${Buffer.from(`${this.connection.username || ""}:${this.connection.accessKey || ""}`).toString("base64")}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = []; let size = 0;
    if (reader) while (true) { const item = await reader.read(); if (item.done) break; size += item.value.byteLength; if (size > 16 * 1024 * 1024) { await reader.cancel(); throw new Error("Mobile driver response exceeds 16MB."); } chunks.push(item.value); }
    let parsed: { value?: T & { error?: string; message?: string }; sessionId?: string };
    try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new Error(`Mobile driver returned invalid JSON (HTTP ${response.status}).`); }
    if (!response.ok || parsed.value?.error) throw new Error(`Mobile driver ${parsed.value?.error || response.status}: ${parsed.value?.message?.slice(0, 500) || "command failed"}`);
    return (Object.hasOwn(parsed, "value") ? parsed.value : parsed) as T;
  }
  async start(appPath?: string) {
    if (this.target.mode === "native" && this.target.app?.kind === "local" && !appPath) throw new Error("The mobile app build must be downloaded and verified before starting Appium.");
    const extra = { ...this.connection.capabilities };
    for (const key of Object.keys(extra)) if (/^(platformName|browserName|appium:options|appium:(udid|deviceName|platformVersion|automationName|app|appPackage|bundleId|appActivity|noReset|autoGrantPermissions|autoAcceptAlerts|orientation))$/i.test(key)) delete extra[key];
    const caps = {
      ...extra,
      platformName: this.target.platform === "android" ? "Android" : "iOS",
      "appium:automationName": this.target.platform === "android" ? "UiAutomator2" : "XCUITest",
      "appium:deviceName": this.target.deviceName,
      ...(this.target.platformVersion && this.target.platformVersion !== "unknown" ? { "appium:platformVersion": this.target.platformVersion } : {}),
      ...(this.target.udid ? { "appium:udid": this.target.udid } : {}),
      "appium:newCommandTimeout": 60,
      "appium:noReset": this.target.options.noReset ?? false,
      ...(this.target.options.orientation ? { "appium:orientation": this.target.options.orientation } : {}),
      ...(this.target.platform === "android" ? { "appium:autoGrantPermissions": this.target.options.autoGrantPermissions ?? false } : { "appium:autoAcceptAlerts": this.target.options.autoAcceptAlerts ?? false }),
      ...(this.target.mode === "web" ? { browserName: this.target.browserName || (this.target.platform === "android" ? "Chrome" : "Safari") } : {
        ...(appPath || this.target.app?.remoteRef ? { "appium:app": appPath || this.target.app?.remoteRef } : {}),
        ...(this.target.app?.appPackage ? { "appium:appPackage": this.target.app.appPackage } : {}),
        ...(this.target.app?.bundleId ? { "appium:bundleId": this.target.app.bundleId } : {}),
      }),
    };
    this.creationUncertain = true;
    const session = await this.request<{ sessionId: string; capabilities?: Record<string, unknown> }>("POST", "/session", { capabilities: { alwaysMatch: caps, firstMatch: [{}] } }, 120_000);
    if (!session.sessionId) throw new Error("Mobile driver did not return a W3C session ID.");
    this.id = session.sessionId; this.capabilities = session.capabilities ?? {};
    this.creationUncertain = false;
    const actualPlatform = this.capabilities.platformName;
    if (actualPlatform && String(actualPlatform).toLowerCase() !== this.target.platform) throw new Error("Mobile driver allocated the wrong platform.");
    const actualUdid = this.capabilities["appium:udid"] || this.capabilities.udid;
    if (this.target.udid && actualUdid && actualUdid !== this.target.udid) throw new Error("Mobile driver allocated a different device identifier.");
    const actualVersion = this.capabilities["appium:platformVersion"] || this.capabilities.platformVersion;
    if (actualVersion && this.target.platformVersion !== "unknown" && String(actualVersion) !== this.target.platformVersion) throw new Error("Mobile driver allocated a different OS version.");
  }
  async command<T = unknown>(method: string, suffix: string, body?: unknown, timeout?: number, cleanup = false): Promise<T> { return this.request<T>(method, `/session/${encodeURIComponent(this.id)}${suffix}`, body, timeout, cleanup); }
  async screenshot(): Promise<Buffer> { return Buffer.from(await this.command<string>("GET", "/screenshot"), "base64"); }
  async source(): Promise<string> { return this.command<string>("GET", "/source"); }
  async close() {
    if (this.closing) return this.closing;
    if (!this.id) return;
    const id = this.id;
    this.closing = (async () => {
      let restorationError: unknown;
      try { await this.nativeQuality.cleanup(); } catch (error) { restorationError = error; }
      try{await this.biometrics.cleanup();}catch(error){this.nativeQuality.cleanupRequired=true;restorationError??=error;}
      await this.request("DELETE", `/session/${encodeURIComponent(id)}`, undefined, 15_000, true); this.id = "";
      if (restorationError) throw restorationError;
    })().finally(() => { this.closing = undefined; });
    return this.closing;
  }
  async find(selector: MobileSelector, timeout = 10_000): Promise<string> {
    const deadline = Date.now() + timeout;
    let last: unknown;
    do {
      try { const result = await this.command<Record<string, string>>("POST", "/element", selector, Math.min(15_000, timeout)); if (result[ELEMENT]) return result[ELEMENT]; throw new Error("Mobile driver returned no element reference."); }
      catch (error) { last = error; if (!String(error).includes("no such element")) throw error; }
      await delay(Math.min(250, Math.max(1, deadline - Date.now())), this.signal);
    } while (Date.now() < deadline);
    throw last instanceof Error ? last : new Error("Mobile element was not found before timeout.");
  }
  element<T = unknown>(id: string, suffix: string, method = "GET", body?: unknown) { return this.command<T>(method, `/element/${encodeURIComponent(id)}${suffix}`, body); }
  async mobile<T = unknown>(script: string, args: Record<string, unknown>, timeout?: number, cleanup = false): Promise<T> { return this.command<T>("POST", "/execute/sync", { script: `mobile: ${script}`, args: [args] }, timeout, cleanup); }
  async touch(from: { x: number; y: number }, to?: { x: number; y: number }, duration = 100, repeat = 1) {
    const actions = [];
    for (let index = 0; index < repeat; index++) actions.push({ type: "pointerMove", duration: 0, x: Math.round(from.x), y: Math.round(from.y), origin: "viewport" }, { type: "pointerDown", button: 0 }, ...(to ? [{ type: "pointerMove", duration, x: Math.round(to.x), y: Math.round(to.y), origin: "viewport" }] : [{ type: "pause", duration }]), { type: "pointerUp", button: 0 }, ...(index < repeat - 1 ? [{ type: "pause", duration: 100 }] : []));
    try { await this.command("POST", "/actions", { actions: [{ type: "pointer", id: "testimprint-touch", parameters: { pointerType: "touch" }, actions }] }); }
    finally { await this.command("DELETE", "/actions").catch(() => undefined); }
  }
  async executeMobile(step: MobileStepDefinition, context: RunnerContext, stepId?: string) {
    validateMobileStep({ action: "mobile", mobile: step });
    if(biometricCommands.has(step.command))return this.biometrics.execute(step,context,stepId);
    if (nativeQualityCommands.has(step.command)) return this.nativeQuality.execute(step, context, stepId);
    const selector = step.selector ? { ...step.selector, value: interpolateRuntime(step.selector.value, context.vars) } : undefined;
    const element = selector ? await this.find(selector, step.timeoutMs) : undefined;
    const appId = step.appId || (this.target.platform === "android" ? this.target.app?.appPackage : this.target.app?.bundleId);
    const read = async () => {
      if (!element) return "";
      if (this.target.mode === "web") { const name = await this.element<string>(element, "/name"); if (["input", "textarea", "select"].includes(String(name).toLowerCase())) return String(await this.element(element, "/attribute/value") ?? ""); }
      else if (this.target.platform === "ios") { const value = await this.element<string | null>(element, "/attribute/value"); if (value !== null) return String(value); }
      return String(await this.element(element, "/text") ?? "").trim();
    };
    switch (step.command) {
      case "tap": if (element) await this.element(element, "/click", "POST", {}); else await this.touch(step.from!); break;
      case "doubleTap": case "longPress": {
        const rect = element ? await this.element<{ x: number; y: number; width: number; height: number }>(element, "/rect") : null;
        const point = step.from || { x: rect!.x + rect!.width / 2, y: rect!.y + rect!.height / 2 };
        await this.touch(point, undefined, step.command === "longPress" ? step.durationMs ?? 800 : 80, step.command === "doubleTap" ? 2 : 1); break;
      }
      case "type": { const text = interpolateRuntime(step.value || "", context.vars); if (step.secret) context.secretValues.push(text); await this.element(element!, "/clear", "POST", {}); await this.element(element!, "/value", "POST", { text, value: [...text] }); break; }
      case "clear": await this.element(element!, "/clear", "POST", {}); break;
      case "swipe": { const rect = await this.command<{ width: number; height: number }>("GET", "/window/rect"); const center = { x: rect.width / 2, y: rect.height / 2 }; const delta = { x: step.direction === "left" ? -rect.width * 0.3 : step.direction === "right" ? rect.width * 0.3 : 0, y: step.direction === "up" ? -rect.height * 0.3 : rect.height * 0.3 }; await this.touch(step.from || center, step.to || { x: center.x + delta.x, y: center.y + delta.y }, step.durationMs ?? 500); break; }
      case "wait": if (element) { const deadline = Date.now() + (step.timeoutMs ?? 10_000); while (!await this.element<boolean>(element, "/displayed")) { if (Date.now() >= deadline) throw new Error("Mobile element is not visible before timeout."); await delay(200, this.signal); } } else await delay(step.durationMs ?? 500, this.signal); break;
      case "assert": {
        if (step.assertion!.kind === "visible" && !await this.element<boolean>(element!, "/displayed")) throw new Error("Mobile visibility assertion failed.");
        if (["text", "value"].includes(step.assertion!.kind)) { const actual = step.assertion!.kind === "value" ? String(await this.element(element!, "/attribute/value")) : await read(); const expected = interpolateRuntime(step.assertion!.expected ?? "", context.vars); if (step.assertion!.operator === "contains" ? !actual.includes(expected) : actual !== expected) throw new Error("Mobile text/value assertion failed."); }
        break;
      }
      case "capture": { const value = await read(); context.vars[step.captureName!] = value; if (step.secret !== false) context.secretValues.push(value); break; }
      case "back": await this.command("POST", "/back", {}); break;
      case "home": if (this.target.platform === "android") await this.mobile("pressKey", { keycode: 3 }); else await this.mobile("pressButton", { name: "home" }); break;
      case "hideKeyboard": await this.mobile("hideKeyboard", {}); break;
      case "rotate": await this.command("POST", "/orientation", { orientation: step.orientation }); break;
      case "launchApp": case "terminateApp": if (!appId) throw new Error("This app command requires the app package or bundle identifier."); await this.mobile(step.command === "launchApp" ? "activateApp" : "terminateApp", this.target.platform === "ios" ? { bundleId: appId } : { appId }); break;
      case "switchContext": { let path = "/appium/context"; let contexts: string[]; try { contexts = await this.command<string[]>("GET", "/appium/contexts"); } catch (error) { if (!/unknown command|unknown method|404/.test(String(error))) throw error; path = "/context"; contexts = await this.command<string[]>("GET", "/contexts"); } if (!contexts.includes(step.context!)) throw new Error("Requested mobile context is unavailable."); await this.command("POST", path, { name: step.context }); break; }
      case "acceptAlert": case "dismissAlert": await this.command("POST", step.command === "acceptAlert" ? "/alert/accept" : "/alert/dismiss", {}); break;
      default: throw new Error("Unsupported mobile command.");
    }
  }
  async executeWeb(step: FlowStep, context: RunnerContext) {
    step = normalizeAssertion(step);
    if (this.target.mode !== "web") throw new Error(`Browser step '${step.action}' cannot execute in a native app. Use mobile steps.`);
    const selector = step.selector ? { using: "css selector" as const, value: interpolateRuntime(step.selector, context.vars) } : undefined;
    switch (step.action) {
      case "navigate": case "launch": await this.command("POST", "/url", { url: interpolateRuntime(step.value || step.url, context.vars) }); return;
      case "click": if (["checked", "unchecked"].includes(step.value || "")) { const id = await this.find(selector!); const selected = await this.element<boolean>(id, "/selected"); if (selected !== (step.value === "checked")) await this.element(id, "/click", "POST", {}); } else await this.executeMobile({ command: "tap", selector }, context); return;
      case "input": await this.executeMobile({ command: "type", selector, value: step.value, secret: step.sensitive }, context); return;
      case "capture": await this.executeMobile({ command: "capture", selector, captureName: step.capture_name }, context); return;
      case "wait": await this.executeMobile({ command: "wait", selector, durationMs: Math.min(Number(step.value) || 500, 10_000), timeoutMs: 10_000 }, context); return;
      case "assert": {
        validateAssertion(step);
        const value = interpolateRuntime(step.value || "", context.vars);
        validateAssertion({ ...step, selector: selector?.value || "", value }, true);
        if (step.assertion_type === "url") {
          if (!(await this.command<string>("GET", "/url")).includes(value)) throw new Error("URL did not contain the expected text.");
          return;
        }
        if (step.assertion_type === "count" || step.assertion_type === "absent") {
          const items = await this.command<unknown[]>("POST", "/elements", selector);
          const expected = step.assertion_type === "absent" ? 0 : assertionCount(value);
          if (items.length !== expected) throw new Error("Browser element count assertion failed.");
          return;
        }
        const kind = step.assertion_type === "visible" ? "visible" : step.assertion_type === "text_equals" || step.assertion_type === "text_contains" ? "text" : step.assertion_type === "value_equals" ? "value" : "exists";
        await this.executeMobile({ command: "assert", selector, assertion: { kind, operator: step.assertion_type === "text_contains" ? "contains" : "equals", expected: step.value } }, context);
        if (kind === "visible" && value) {
          await this.executeMobile({ command: "assert", selector, assertion: { kind: "text", operator: "contains", expected: step.value } }, context);
        }
        return;
      }
      case "keypress": { const keys: Record<string, string> = { Enter: "\uE007", Tab: "\uE004", Escape: "\uE00C", Backspace: "\uE003", ArrowUp: "\uE013", ArrowDown: "\uE015", ArrowLeft: "\uE012", ArrowRight: "\uE014" }; const raw = interpolateRuntime(step.value || "", context.vars); const text = keys[raw] || (raw.length === 1 ? raw : null); if (!text) throw new Error("This key combination is unsupported by the Appium adapter."); const id = selector ? await this.find(selector) : (await this.command<Record<string, string>>("GET", "/element/active"))[ELEMENT]; await this.element(id, "/value", "POST", { text, value: [...text] }); return; }
      case "js": await this.command("POST", "/execute/sync", { script: interpolateRuntime(step.value || "", context.vars), args: [] }); return;
      case "select": { const element = await this.find(selector!); await this.command("POST", "/execute/sync", { script: "if(!Array.from(arguments[0].options).some(option=>option.value===arguments[1]))throw new Error('Select option not found');arguments[0].value=arguments[1];arguments[0].dispatchEvent(new Event('input',{bubbles:true}));arguments[0].dispatchEvent(new Event('change',{bubbles:true}));", args: [{ [ELEMENT]: element }, interpolateRuntime(step.value || "", context.vars)] }); return; }
      default: throw new Error(`Browser action '${step.action}' is not supported by the Appium adapter.`);
    }
  }
}
