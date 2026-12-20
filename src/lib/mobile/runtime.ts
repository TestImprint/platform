import { normalizeExecutionParameters } from "../product-namespace";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _android, type AndroidDevice, type BrowserContext, type Page } from "playwright";
import { PNG } from "pngjs";
import { AppiumSession } from "./appium";
import { validateMobileStep } from "./validation";
import type { FrozenMobileTarget, MobileConnection, MobileEvidence, MobileSelector, MobileStepDefinition } from "./types";
import type { FlowStep, RunStatus } from "../runner/types";
import { createRunnerContext, executeStep, type RunnerContext } from "../runner/step-executor";
import { executeApiStep, interpolateRuntime } from "../runner/api-steps";
import { installNetworkMocks, installPerformanceObservers, type NetworkMock } from "../runner/runner-plan";
import { collectRunQuality, type RunnerQualityPolicy } from "../runner/runner-quality";
import { redactMobileText } from "./privacy";
import { nativeQualityCommands, redactNativeQualityReport } from "./native-quality";
import { BrowserResilienceSession } from "./browser-resilience";
import { createBrowserEvidenceRecorder } from "../runner/evidence-recorder";
import { captureNativeSnapshot, redactSnapshotText, type ExecutionEvent } from "../snapshots";
import { runManagedDataPhase, type ManagedRunData, type ManagedDataActionResult } from "../runner/managed-data";
export { redactMobileText } from "./privacy";

export type MobileRunOptions = {
  target: FrozenMobileTarget;
  connection?: MobileConnection;
  steps: FlowStep[];
  targetUrl: string;
  networkMocks?: NetworkMock[];
  parameters?: Record<string, unknown>;
  contextVariables?: Record<string, string>;
  secretValues?: string[];
  qualityPolicy?: RunnerQualityPolicy;
  signal?: AbortSignal;
  appPath?: string;
  onEvidence?: (evidence: MobileEvidence) => Promise<void>;
  onSessionCreated?:(sessionId:string)=>Promise<void>;
  /** Test injection exercises the real W3C executor without live hardware. */
  fetcher?: typeof fetch;
  /** Test injection replaces ADB discovery, keeping actual Playwright execution. */
  androidDevices?: typeof _android.devices;
  managedData?: ManagedRunData;
  onManagedDataAction?: (phase: "setup" | "cleanup", index: number, result: ManagedDataActionResult) => Promise<void>;
  onManagedDataCleanup?: (result: { ok: boolean; error?: string }) => Promise<void>;
};
export type MobileRunResult = { status: RunStatus; duration: number; stepResults: Array<{ stepIndex: number; stepId: string; action: string; selector: string; status: "passed" | "failed" | "skipped"; duration: number; errorMessage?: string; apiResult?: unknown }>; metrics: Record<string, unknown>; accessibility: Record<string, unknown>; mobileResult: Record<string, unknown> };
const MAX_EVIDENCE = 8 * 1024 * 1024;
const checkAbort = (signal?: AbortSignal) => { if (signal?.aborted) throw new Error("Mobile run cancelled or device lease lost."); };

function redactPixels(data: Buffer, rectangles: Array<{ x: number; y: number; width: number; height: number }>, screen: { width: number; height: number }): Buffer {
  if (!rectangles.length) return data;
  if (![screen.width, screen.height].every((value) => Number.isFinite(value) && value > 0) || rectangles.some((rectangle) => ![rectangle.x, rectangle.y, rectangle.width, rectangle.height].every(Number.isFinite) || rectangle.width <= 0 || rectangle.height <= 0)) throw new Error("Secret screenshot masks have invalid device bounds; screenshot was withheld.");
  const png = PNG.sync.read(data);
  for (const rectangle of rectangles) {
    const left = Math.max(0, Math.floor(rectangle.x * png.width / screen.width));
    const top = Math.max(0, Math.floor(rectangle.y * png.height / screen.height));
    const right = Math.min(png.width, Math.ceil((rectangle.x + rectangle.width) * png.width / screen.width));
    const bottom = Math.min(png.height, Math.ceil((rectangle.y + rectangle.height) * png.height / screen.height));
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) { const offset = (y * png.width + x) * 4; png.data[offset] = 0; png.data[offset + 1] = 0; png.data[offset + 2] = 0; png.data[offset + 3] = 255; }
  }
  return PNG.sync.write(png);
}

async function playwrightMobile(step: MobileStepDefinition, page: Page, device: AndroidDevice, context: RunnerContext) {
  validateMobileStep({ action: "mobile", mobile: step });
  if (step.selector && step.selector.using !== "css selector") throw new Error("Playwright Android mobile-web gestures require CSS selectors. Choose Appium for native selectors.");
  const target = step.selector ? page.locator(interpolateRuntime(step.selector.value, context.vars)).first() : undefined;
  const touch = async (from: { x: number; y: number }, to?: { x: number; y: number }, duration = 100) => {
    // Chrome coordinates are CSS viewport pixels; ADB touch coordinates are
    // physical screen pixels and include browser chrome, so do not mix them.
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...from, id: 1 }] });
      if (to) for (let index = 1; index <= 10; index++) { await page.waitForTimeout(duration / 10); await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (to.x - from.x) * index / 10, y: from.y + (to.y - from.y) * index / 10, id: 1 }] }); }
      else await page.waitForTimeout(duration);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally { await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] }).catch(() => undefined); await cdp.detach().catch(() => undefined); }
  };
  const point = async () => { const box = target ? await target.boundingBox() : null; const value = step.from || (box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null); if (!value) throw new Error("Touch target has no visible bounds."); return value; };
  switch (step.command) {
    case "tap": if (target) await target.tap(); else await page.touchscreen.tap(step.from!.x, step.from!.y); break;
    case "doubleTap": { const location = await point(); await page.touchscreen.tap(location.x, location.y); await page.waitForTimeout(80); await page.touchscreen.tap(location.x, location.y); break; }
    case "longPress": await touch(await point(), undefined, step.durationMs ?? 800); break;
    case "type": { const text = interpolateRuntime(step.value || "", context.vars); if (step.secret) context.secretValues.push(text); await target!.fill(text); break; }
    case "clear": await target!.fill(""); break;
    case "swipe": { const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight })); const from = step.from || { x: size.width / 2, y: size.height / 2 }; const to = step.to || { x: from.x + (step.direction === "left" ? -size.width * 0.3 : step.direction === "right" ? size.width * 0.3 : 0), y: from.y + (step.direction === "up" ? -size.height * 0.3 : step.direction === "down" ? size.height * 0.3 : 0) }; await touch(from, to, step.durationMs ?? 500); break; }
    case "wait": if (target) await target.waitFor({ state: "visible", timeout: step.timeoutMs ?? 10_000 }); else await page.waitForTimeout(step.durationMs ?? 500); break;
    case "assert": { if (step.assertion!.kind === "exists") { if (!await target!.count()) throw new Error("Mobile element does not exist."); } else if (step.assertion!.kind === "visible") await target!.waitFor({ state: "visible", timeout: step.timeoutMs ?? 10_000 }); else { const actual = step.assertion!.kind === "value" ? await target!.inputValue() : await target!.innerText(); const expected = interpolateRuntime(step.assertion!.expected || "", context.vars); if (step.assertion!.operator === "contains" ? !actual.includes(expected) : actual !== expected) throw new Error("Mobile text/value assertion failed."); } break; }
    case "capture": { const value = await target!.inputValue().catch(() => target!.innerText()); context.vars[step.captureName!] = value; if (step.secret !== false) context.secretValues.push(value); break; }
    case "back": await page.goBack(); break;
    case "home": await device.input.press("Home"); break;
    case "hideKeyboard": await device.input.press("Back"); break;
    case "acceptAlert": case "dismissAlert": { const dialog = page.waitForEvent("dialog", { timeout: step.timeoutMs ?? 10_000 }); const value = await dialog; if (step.command === "acceptAlert") await value.accept(); else await value.dismiss(); break; }
    default: throw new Error(`Mobile command '${step.command}' requires the Appium adapter.`);
  }
}

export async function runMobileJob(options: MobileRunOptions): Promise<MobileRunResult> {
  const started = Date.now(), { target, signal } = options;
  const policy = options.qualityPolicy ?? { performanceEnabled: false, accessibilityEnabled: false, accessibilityStandard: "wcag2aa", performanceBudgets: "{}" };
  const parameters = normalizeExecutionParameters(options.parameters);
  const overrides = parameters.__testimprint && typeof parameters.__testimprint === "object" ? parameters.__testimprint as Record<string, unknown> : {};
  const context = createRunnerContext({ targetUrl: options.targetUrl, allowPrivateApi: target.deviceKind !== "cloud", signal, vars: { ...options.contextVariables, ...Object.fromEntries(Object.entries(parameters).filter(([key, value]) => key !== "__testimprint" && ["string", "number", "boolean"].includes(typeof value)).map(([key, value]) => [key, String(value)])) }, secretValues: [...(options.secretValues ?? []), ...(options.connection?.accessKey ? [options.connection.accessKey] : []), ...(options.connection?.username ? [options.connection.username] : [])] });
  const result: MobileRunResult = { status: "passed", duration: 0, stepResults: [], metrics: { required: policy.performanceEnabled || overrides.performance === true }, accessibility: { required: policy.accessibilityEnabled || overrides.accessibility === true }, mobileResult: { driver: target.driver, deviceKind: target.deviceKind, platform: target.platform, deviceName: target.deviceName, platformVersion: target.platformVersion, cohortKey: target.cohortKey, evidenceErrors: [] as string[], cleanupErrors: [] as string[] } };
  let session: AppiumSession | undefined, device: AndroidDevice | undefined, browserContext: BrowserContext | undefined, page: Page | undefined, temporary: string | undefined, recording = false, secretMedia = false, androidLaunchUncertain = false, browserResilience: BrowserResilienceSession | undefined, browserEvidence: ReturnType<typeof createBrowserEvidenceRecorder> | undefined;
  let deviceClosing: Promise<void> | undefined;
  let videoStartElapsedMs: number | undefined;
  const closeDevice = () => device ? deviceClosing ??= device.close() : undefined;
  const sensitiveSelectors: MobileSelector[] = [];
  const evidenceErrors = result.mobileResult.evidenceErrors as string[];
  const noteEvidence = (message: string) => { if (evidenceErrors.length < 100) evidenceErrors.push(message); };
  const cleanupErrors = result.mobileResult.cleanupErrors as string[];
  const clean = (error: unknown) => redactMobileText(error instanceof Error ? error.message : String(error), context.secretValues);
  let evidenceBytes = 0;
  const emit = async (evidence: MobileEvidence) => { checkAbort(signal); const bytes = evidence.encoding === "base64" ? Buffer.byteLength(evidence.data, "base64") : Buffer.byteLength(evidence.data); if (bytes > MAX_EVIDENCE) throw new Error(`${evidence.category} exceeds the 8MB artifact limit.`); if (evidenceBytes + bytes > 40 * 1024 * 1024) throw new Error("Mobile run evidence exceeds the 40MB run limit."); if (options.onEvidence) { await options.onEvidence(evidence); evidenceBytes += bytes; } };
  let nativeEvents: ExecutionEvent[] = [], nativeEventCount = 0, nativeSnapshots = 0;
  const addNativeEvent = (kind: ExecutionEvent["kind"], message: string, step?: { stepIndex: number; stepId: string }, phase?: "before" | "after", level: ExecutionEvent["level"] = "info", data?: ExecutionEvent["data"]) => {
    if (nativeEventCount >= 3000) return;
    nativeEvents.push({ id: `${started}-native-${nativeEventCount++}`, elapsedMs: Math.max(0, Date.now() - started), timestamp: new Date().toISOString(), kind, level, message: redactSnapshotText(message, context.secretValues).slice(0, 1500), ...step, ...(phase ? { phase } : {}), ...(data ? { data: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, typeof value === "string" ? redactSnapshotText(value, context.secretValues).slice(0, 1500) : value])) } : {}) });
  };
  const flushNativeEvents = async () => {
    if (!nativeEvents.length) return; const events = nativeEvents; nativeEvents = [];
    try { await emit({ category: "execution-events", mimeType: "application/json", fileName: `native-events-${nativeEventCount}.json`, encoding: "utf8", data: JSON.stringify({ schemaVersion: 1, startedAt: new Date(started).toISOString(), events }), redacted: true, metadata: { elapsedMs: events[0].elapsedMs, endElapsedMs: events.at(-1)!.elapsedMs, eventCount: events.length } }); } catch (error) { noteEvidence(`Native timeline unavailable: ${clean(error)}`); }
  };
  const nativeSnapshot = async (step: FlowStep, index: number, phase: "before" | "after") => {
    if (!session || step.action === "api" || nativeSnapshots >= 250) return;
    nativeSnapshots++;
    try {
      const [source, viewport] = await Promise.all([session.source(), session.command<{ width: number; height: number }>("GET", "/window/rect")]);
      if (![viewport.width, viewport.height].every((value) => Number.isFinite(value) && value > 0)) throw new Error("Native viewport bounds are unavailable.");
      const snapshot = captureNativeSnapshot(source, { stepIndex: index, stepId: step.id, phase, elapsedMs: Math.max(0, Date.now() - started), viewport, secrets: context.secretValues });
      const selector = step.mobile?.selector?.value || step.selector;
      if (selector) snapshot.targetNodeIds = snapshot.nodes.filter((node) => node.selector === interpolateRuntime(selector, context.vars)).slice(0, 20).map((node) => node.id);
      const capturePrivate = step.action === "capture" || step.mobile?.command === "capture" && step.mobile.secret !== false;
      const currentPrivate = step.sensitive || step.mobile?.secret || capturePrivate;
      const privateTargets = [...sensitiveSelectors, ...(currentPrivate && selector ? [step.mobile?.selector || { using: "css selector" as const, value: selector }] : [])];
      const privateIds = new Set<string>();
      for (const target of privateTargets) {
        const resolved = { ...target, value: interpolateRuntime(target.value, context.vars) };
        let matches = snapshot.nodes.filter((node) => node.selector === resolved.value);
        if (!matches.length) {
          const id = await session.find(resolved, 100), bounds = await session.element<{ x: number; y: number; width: number; height: number }>(id, "/rect");
          matches = snapshot.nodes.filter((node) => node.rect.width > 0 && node.rect.height > 0 && node.rect.x >= bounds.x - 1 && node.rect.y >= bounds.y - 1 && node.rect.x + node.rect.width <= bounds.x + bounds.width + 1 && node.rect.y + node.rect.height <= bounds.y + bounds.height + 1);
        }
        if (!matches.length) throw new Error("A private field could not be located in the hierarchy; this snapshot was withheld.");
        for (const match of matches) privateIds.add(match.id);
      }
      const byId = new Map(snapshot.nodes.map((node) => [node.id, node]));
      const pending = [...privateIds];
      while (pending.length) { const node = byId.get(pending.pop()!); if (!node) continue; for (const child of node.children) if (typeof child !== "string" && !privateIds.has(child.ref)) { privateIds.add(child.ref); pending.push(child.ref); } }
      for (const node of snapshot.nodes) if (privateIds.has(node.id)) { node.text = "[REDACTED]"; node.children = ["[REDACTED]"]; for (const key of ["text", "value", "label", "name", "content-desc"]) if (node.attrs[key]) node.attrs[key] = "[REDACTED]"; }
      await emit({ category: "dom-snapshot", mimeType: "application/json", fileName: `step-${index}-${phase}.json`, encoding: "utf8", data: JSON.stringify(snapshot), redacted: true, stepIndex: index, stepId: step.id, metadata: { phase, elapsedMs: snapshot.elapsedMs, capturedAt: snapshot.capturedAt, kind: snapshot.kind, nodeCount: snapshot.nodes.length, truncated: snapshot.truncated } });
    } catch (error) { noteEvidence(`Native ${phase} snapshot for step ${index + 1} unavailable: ${clean(error)}`); addNativeEvent("capture", "Native hierarchy snapshot unavailable.", { stepIndex: index, stepId: step.id }, phase, "warning"); }
  };
  const onAbort = () => { void browserContext?.close().catch(() => undefined); void session?.close().catch(() => undefined); void closeDevice()?.catch(() => undefined); };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    checkAbort(signal);
    if (!target.deviceId || target.schemaVersion !== 1 || !["android", "ios"].includes(target.platform) || !["playwright-android", "appium"].includes(target.driver) || !["web", "native"].includes(target.mode) || !["physical", "emulator", "simulator", "cloud"].includes(target.deviceKind) || !target.options || typeof target.options !== "object") throw new Error("Mobile target snapshot is invalid.");
    if (!options.steps.length) throw new Error("A mobile run requires at least one frozen test step.");
    const browserActions = new Set(["api", "mobile", "navigate", "launch", "click", "native_click", "input", "native_input", "select", "keypress", "wait", "assert", "capture", "js"]);
    for (const step of options.steps) { if (step.action === "mobile") validateMobileStep(step); else if (target.mode === "native" && step.action !== "api") throw new Error("Native runs require mobile/API steps; browser selectors cannot control a native app."); else if (!browserActions.has(step.action)) throw new Error(`Unsupported mobile-web step action '${step.action}'.`); }
    if (target.driver === "appium" && (options.networkMocks?.length || policy.performanceEnabled || policy.accessibilityEnabled || overrides.performance === true || overrides.accessibility === true)) throw new Error("Appium runs cannot provide Playwright network mocks, WCAG scans or page-performance measurements. Remove those requirements or use Playwright Android mobile web.");
    if (options.managedData?.storageState && (target.driver !== "playwright-android" || target.mode !== "web")) throw new Error("Saved browser session profiles require Playwright Android mobile web; native/Appium session restoration is unsupported.");
    if (options.managedData) { await runManagedDataPhase({ phase: "setup", data: options.managedData, context, onAction: (index, value) => options.onManagedDataAction?.("setup", index, value) ?? Promise.resolve() }); result.mobileResult.managedData = { setup: "passed", cleanup: "pending" }; }
    if (target.driver === "playwright-android") {
      if (target.platform !== "android" || target.mode !== "web" || !target.udid || target.deviceKind === "cloud") throw new Error("Playwright Android requires a local Android device/emulator identifier in mobile-web mode.");
      if (Object.values(target.options).some((value) => value !== undefined)) throw new Error("Device orientation, app reset, automatic permissions and alerts require the Appium adapter. Use default session options for Playwright Android.");
      const adbOptions = { host: process.env.TESTIMPRINT_ADB_HOST || "127.0.0.1", port: Number(process.env.TESTIMPRINT_ADB_PORT || 5037) };
      const devices = options.androidDevices ? await options.androidDevices(adbOptions) : await _android.devices(adbOptions);
      device = devices.find((item) => item.serial() === target.udid);
      await Promise.all(devices.filter((item) => item !== device).map((item) => item.close()));
      if (!device) throw new Error("The reserved Android device is unavailable or unauthorized.");
      checkAbort(signal);
      const actualVersion = (await device.shell("getprop ro.build.version.release")).toString().trim();
      checkAbort(signal);
      if (target.platformVersion !== "unknown" && actualVersion !== target.platformVersion) throw new Error("Android OS version changed after this target was captured. Refresh the device inventory and dispatch again.");
      temporary = await mkdtemp(join(tmpdir(), "testimprint-mobile-"));
      checkAbort(signal); androidLaunchUncertain = true;
      browserContext = await device.launchBrowser({ viewport: null, hasTouch: true, recordVideo: { dir: temporary, size: { width: 480, height: 854 } } });
      androidLaunchUncertain = false; checkAbort(signal);
      if (options.managedData?.storageState) {
        const state = options.managedData.storageState;
        await browserContext.addCookies(state.cookies);
        await browserContext.addInitScript(({ origins }) => { const stored = origins.find((entry) => entry.origin === location.origin); if (stored) for (const value of stored.localStorage) localStorage.setItem(value.name, value.value); }, { origins: state.origins });
      }
      await installNetworkMocks(browserContext, options.networkMocks ?? []);
      browserEvidence = createBrowserEvidenceRecorder(browserContext, { emit, secrets: () => context.secretValues, startedAt: started });
      videoStartElapsedMs = Math.max(0, Date.now() - started);
      page = await browserContext.newPage();
      if (policy.performanceEnabled || overrides.performance === true) await installPerformanceObservers(page);
      await page.goto(options.targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      browserResilience = new BrowserResilienceSession(page);
      result.mobileResult.actualDevice = { name: device.model(), udid: device.serial(), platformVersion: actualVersion };
    } else {
      if (!options.connection) throw new Error("Configure an Appium server or cloud provider connection for this mobile target.");
      session = new AppiumSession(target, options.connection, signal, options.fetcher);
      await session.start(options.appPath);
      if(new URL(options.connection.serverUrl).hostname==="hub-cloud.browserstack.com"){result.mobileResult.providerSessionId=session.id;await options.onSessionCreated?.(session.id);}
      await session.nativeQuality.prepare(options.steps.flatMap((step) => step.mobile ? [step.mobile] : []));
      result.mobileResult.actualDevice = Object.fromEntries(["platformName", "platformVersion", "appium:platformVersion", "deviceName", "appium:deviceName", "browserName"].filter((key) => session!.capabilities[key] !== undefined).map((key) => [key, session!.capabilities[key]]));
      if (target.mode === "web") await session.command("POST", "/url", { url: options.targetUrl });
      try { videoStartElapsedMs = Math.max(0, Date.now() - started); await session.command("POST", "/appium/start_recording_screen", { options: target.platform === "android" ? { timeLimit: "120", bitRate: 500000, videoSize: "480x854" } : { timeLimit: "120", videoQuality: "low", videoFps: "10", videoScale: "480:-2" } }); recording = true; }
      catch (error) { videoStartElapsedMs = undefined; noteEvidence(`Video unavailable: ${clean(error)}`); }
    }
    for (const [index, step] of options.steps.entries()) {
      checkAbort(signal); const stepStarted = Date.now(); let errorMessage: string | undefined;
      const mobile = (step as FlowStep & { mobile?: MobileStepDefinition }).mobile;
      const typed = mobile?.command === "type" ? interpolateRuntime(mobile.value || "", context.vars) : ["input", "native_input"].includes(step.action) ? interpolateRuntime(step.value || "", context.vars) : "";
      let secret = Boolean(step.sensitive || mobile?.secret || (typed && context.secretValues.some((value) => value && typed.includes(value))));
      if (typed && !secret) {
        try {
          if (session) { const selector = mobile?.selector || (step.selector ? { using: "css selector" as const, value: step.selector } : undefined); if (selector) { const id = await session.find({ ...selector, value: interpolateRuntime(selector.value, context.vars) }, 100); const attribute = await session.element<string | boolean>(id, target.platform === "android" ? "/attribute/password" : "/attribute/type"); secret = attribute === true || /^(true|password)$|SecureTextField/i.test(String(attribute)); } }
          else if (page) { const selector = mobile?.selector?.value || step.selector; if (selector) secret = (await page.locator(interpolateRuntime(selector, context.vars)).first().getAttribute("type", { timeout: 100 })) === "password"; }
        } catch { secret = true; /* Unknown field privacy must not expose its pixels or video. */ }
      }
      if (secret) secretMedia = true;
      if (secret) { if (typed) context.secretValues.push(typed); if (mobile?.selector) sensitiveSelectors.push({ ...mobile.selector, value: interpolateRuntime(mobile.selector.value, context.vars) }); else if (step.selector) sensitiveSelectors.push({ using: "css selector", value: interpolateRuntime(step.selector, context.vars) }); }
      const evidenceStep = step.action === "capture" || mobile?.command === "capture" && mobile.secret !== false ? { ...step, sensitive: true } : step;
      if (session) { addNativeEvent("step", `${step.action}${mobile ? ` ${mobile.command}` : ""} started`, { stepIndex: index, stepId: step.id }, "before"); await nativeSnapshot(step, index, "before"); }
      else await browserEvidence?.beforeStep(page, evidenceStep, index);
      try {
        if (step.action === "api") await executeApiStep(step, context);
        else if (step.action === "mobile") { if (!mobile) throw new Error("Mobile step is missing its command."); if (session) await session.executeMobile(mobile, context, step.id); else if (nativeQualityCommands.has(mobile.command)) await browserResilience!.execute(mobile, step.id); else await playwrightMobile(mobile, page!, device!, context); }
        else if (session) await session.executeWeb(step, context); else await executeStep(page!, step, context);
      } catch (error) { checkAbort(signal); errorMessage = clean(error); result.status = "failed"; }
      if (mobile?.command === "capture" && mobile.secret !== false && mobile.selector) { secretMedia = true; sensitiveSelectors.push({ ...mobile.selector, value: interpolateRuntime(mobile.selector.value, context.vars) }); }
      if (step.action === "capture" && step.selector && step.capture_name) {
        secretMedia = true; const captured = context.vars[step.capture_name]; if (captured) context.secretValues.push(captured);
        sensitiveSelectors.push({ using: "css selector", value: interpolateRuntime(step.selector, context.vars) });
      }
      result.stepResults.push({ stepIndex: index, stepId: step.id, action: step.action, selector: step.selector || mobile?.selector?.value || "", status: errorMessage ? "failed" : "passed", duration: Date.now() - stepStarted, ...(errorMessage ? { errorMessage } : {}), ...(context.apiResults[step.id] ? { apiResult: context.apiResults[step.id] } : {}) });
      if (session) {
        await nativeSnapshot(step, index, "after");
        addNativeEvent(step.action === "api" ? "api" : "step", `${step.action} ${errorMessage ? "failed" : "passed"}`, { stepIndex: index, stepId: step.id }, "after", errorMessage ? "error" : "info", { status: errorMessage ? "failed" : "passed", durationMs: Date.now() - stepStarted, ...(context.apiResults[step.id] ? { httpStatus: context.apiResults[step.id].status } : {}) });
        const quality = session.nativeQuality.report.checks.at(-1);
        if (quality?.stepId === step.id) addNativeEvent("quality", quality.message || `${quality.kind} ${quality.status}`, { stepIndex: index, stepId: step.id }, "after", quality.status === "passed" ? "info" : "error", { source: quality.source, status: quality.status, ...(quality.metric ? { metric: quality.metric.name, value: quality.metric.value, unit: quality.metric.unit, ...(quality.metric.maximum !== undefined ? { maximum: quality.metric.maximum } : {}) } : {}) });
        await flushNativeEvents();
      } else await browserEvidence?.afterStep(page, evidenceStep, index, errorMessage ? "failed" : "passed", context.apiResults[step.id]);
      if (step.action !== "api") {
        let screenshot: Buffer, privacyUnknown = false;
        if (session) {
          screenshot = Buffer.from(await session.command<string>("GET", "/screenshot"), "base64");
          if (sensitiveSelectors.length) {
            const rectangles = [];
            for (const selector of sensitiveSelectors) { try { const id = await session.find(selector, 100); rectangles.push(await session.element<{ x: number; y: number; width: number; height: number }>(id, "/rect")); } catch { privacyUnknown = true; } }
            screenshot = redactPixels(screenshot, rectangles, await session.command("GET", "/window/rect"));
          }
        } else screenshot = await page!.screenshot({ type: "png", mask: [page!.locator('input[type="password"]'), ...sensitiveSelectors.filter((item) => item.using === "css selector").map((item) => page!.locator(item.value))], maskColor: "#000000", timeout: 10_000 });
        if (privacyUnknown) noteEvidence(`Screenshot for step ${index + 1} withheld because a secret field could not be masked.`);
        else await emit({ stepIndex: index, stepId: step.id, category: "screenshot", mimeType: "image/png", fileName: `step-${index}.png`, data: screenshot.toString("base64"), encoding: "base64" });
      }
      if (errorMessage) {
        if (secretMedia) noteEvidence("Raw page source withheld after private interactions; use the redacted hierarchy/DOM snapshots.");
        else try { const source = session ? await session.source() : await page!.content(); await emit({ stepIndex: index, stepId: step.id, category: "page-source", mimeType: "text/plain", fileName: `step-${index}-source.txt`, data: redactMobileText(source, context.secretValues), encoding: "utf8", redacted: true }); } catch (error) { noteEvidence(`Page source unavailable: ${clean(error)}`); }
      }
      if (errorMessage) break;
    }
    const quality = await collectRunQuality(page, policy, overrides);
    result.metrics = quality.metrics; result.accessibility = quality.accessibility;
    if (!quality.passed) result.status = "failed";
    try {
      const logs = session ? await session.command<unknown[]>("POST", "/se/log", { type: target.platform === "android" ? "logcat" : "syslog" }) : (await device!.shell("logcat -d -t 300")).toString();
      await emit({ category: "device-log", mimeType: "text/plain", fileName: "device-log.txt", data: redactMobileText(typeof logs === "string" ? logs : JSON.stringify(logs), context.secretValues), encoding: "utf8", redacted: true });
    } catch (error) { noteEvidence(`Device logs unavailable: ${clean(error)}`); }
    if (session && recording) { try { const video = await session.command<string>("POST", "/appium/stop_recording_screen", { options: {} }); const endElapsedMs = Math.max(0, Date.now() - started); recording = false; if (secretMedia) noteEvidence("Video withheld because this run interacted with secret fields."); else if (video) await emit({ category: "video", mimeType: "video/mp4", fileName: "session.mp4", data: video, encoding: "base64", ...(videoStartElapsedMs !== undefined ? { metadata: { startElapsedMs: videoStartElapsedMs, endElapsedMs } } : {}) }); } catch (error) { noteEvidence(`Video unavailable: ${clean(error)}`); } }
    if (browserContext) {
      await browserResilience?.cleanup();
      await browserEvidence?.stop(); browserEvidence = undefined;
      const video = page?.video(); await browserContext.close(); browserContext = undefined;
      const endElapsedMs = Math.max(0, Date.now() - started);
      if (video && secretMedia) noteEvidence("Video withheld because this run interacted with secret fields.");
      else if (video) try { const path = await video.path(); if ((await stat(path)).size > MAX_EVIDENCE) throw new Error("Recorded video exceeds 8MB."); await emit({ category: "video", mimeType: "video/webm", fileName: "session.webm", data: (await readFile(path)).toString("base64"), encoding: "base64", ...(videoStartElapsedMs !== undefined ? { metadata: { startElapsedMs: videoStartElapsedMs, endElapsedMs } } : {}) }); } catch (error) { noteEvidence(`Video unavailable: ${clean(error)}`); }
    }
  } catch (error) {
    result.status = "error"; result.mobileResult.error = clean(error);
    if (!result.stepResults.length) result.stepResults.push({ stepIndex: 0, stepId: options.steps[0]?.id || "mobile-session", action: options.steps[0]?.action || "mobile", selector: "", status: "failed", duration: Date.now() - started, errorMessage: clean(error) });
    result.metrics = { ...result.metrics, executionError: clean(error) };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (session && result.status === "error") addNativeEvent("error", String(result.mobileResult.error || "Mobile execution failed."), undefined, undefined, "error");
    try { await browserEvidence?.stop(); } catch (error) { noteEvidence(`Browser timeline unavailable: ${clean(error)}`); }
    if (browserContext) try { await browserResilience?.cleanup(); } catch (error) { cleanupErrors.push(clean(error)); }
    for (const [name, action] of [["Appium session", () => session?.close()], ["Android browser", () => browserContext?.close()], ["Android device", closeDevice]] as const) try { await action(); } catch (error) { cleanupErrors.push(`${name}: ${clean(error)}`); }
    if (options.managedData) {
      let error: string | undefined;
      try { await runManagedDataPhase({ phase: "cleanup", data: options.managedData, context: { ...context, signal: AbortSignal.timeout(120_000) }, onAction: (index, value) => options.onManagedDataAction?.("cleanup", index, value) ?? Promise.resolve() }); }
      catch (cause) { error = clean(cause); }
      try { await options.onManagedDataCleanup?.({ ok: !error, ...(error ? { error } : {}) }); } catch (cause) { error = clean(cause); }
      result.mobileResult.managedData = { ...(result.mobileResult.managedData as Record<string, unknown> || { setup: "failed" }), cleanup: error ? "failed" : "passed", ...(error ? { error } : {}) };
      if (error) { result.status = "error"; result.metrics.executionError = "Managed test data cleanup failed; its accounts remain unavailable until cleanup is confirmed."; }
    }
    if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
    if (session?.creationUncertain) cleanupErrors.push("Session creation ended without a confirmed session ID; inspect the Appium server and device before reuse.");
    if (session?.nativeQuality.cleanupRequired) cleanupErrors.push("Native device conditions could not be restored; inspect connectivity and permissions before reuse.");
    const nativeQuality = session?.nativeQuality.report || browserResilience?.report;
    if (nativeQuality?.checks.length) {
      const safe = redactNativeQualityReport(nativeQuality, context.secretValues);
      result.mobileResult.nativeQuality = safe;
      try { await emit({ category: "device-log", mimeType: "text/plain", fileName: "native-quality.json", data: JSON.stringify(safe), encoding: "utf8", redacted: true }); } catch (error) { noteEvidence(`Native quality evidence unavailable: ${clean(error)}`); }
    }
    if (androidLaunchUncertain) cleanupErrors.push("Android browser startup ended without a confirmed context; inspect Chrome and the device before reuse.");
    if (cleanupErrors.length) { result.mobileResult.cleanupRequired = true; result.status = "error"; result.metrics.executionError = "Mobile session cleanup failed; the device requires inspection."; }
    if (session) { addNativeEvent("device", `Mobile session ${result.status}`, undefined, undefined, result.status === "passed" ? "info" : "error", { status: result.status, cleanupRequired: cleanupErrors.length > 0 }); await flushNativeEvents(); }
    result.mobileResult.sensitiveInput=secretMedia;
    result.duration = Date.now() - started;
  }
  return result;
}
