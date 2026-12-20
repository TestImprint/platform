import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { runMobileJob } from "../src/lib/mobile/runtime.ts";
import { isStepSnapshot } from "../src/lib/snapshots.ts";

// A real Chromium page exercises the Android web executor. Only the ADB
// connection/device shell are mocked; this does not certify attached hardware.
let setupCalls = 0, cleanupCalls = 0;
const server = createServer((request, response) => {
  if (request.url === "/setup") { setupCalls++; response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ id: "factory-record-123", token: "factory-private-secret" })); return; }
  if (request.url === "/cleanup/factory-record-123") { cleanupCalls++; response.statusCode = 204; response.end(); return; }
  response.setHeader("Content-Type", "text/html"); response.end(`<!doctype html><html lang="en"><head><title>Mobile runtime check</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>Mobile web</h1><label for="name">Name</label><input id="name"><label for="password">Password</label><input id="password" type="password"><button id="tap">Tap</button><p id="status" aria-live="polite">Waiting</p><div id="press" role="button" tabindex="0" style="width:150px;height:80px;background:#ddd;color:#111">Touch target</div><p id="touch-status">Untouched</p><div style="height:2000px"></div></main><script>document.querySelector('#tap').addEventListener('click',()=>document.querySelector('#status').textContent='Tapped');document.querySelector('#press').addEventListener('touchstart',()=>document.querySelector('#touch-status').textContent='Touched');</script></body></html>`);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`, directory = await mkdtemp(join(tmpdir(), "testimprint-mobile-browser-test-"));
let selectedClosed = 0, unusedClosed = 0, browserClosed = false, actualContext, restoredPermission;
const selected = { serial: () => "test-serial", model: () => "Test transport", shell: async (command) => Buffer.from(command.startsWith("getprop") ? "15" : "password=browser-private-secret"), close: async () => { selectedClosed++; }, input: { press: async () => {} }, launchBrowser: async (options) => { actualContext = await chromium.launchPersistentContext(join(directory, "profile"), { ...options, headless: true }); actualContext.on("close", () => { browserClosed = true; }); const close = actualContext.close.bind(actualContext); actualContext.close = async (...args) => { const page = actualContext.pages().at(-1); if (page && !page.isClosed()) restoredPermission = await page.evaluate(async () => (await navigator.permissions.query({ name: "geolocation" })).state).catch(() => undefined); return close(...args); }; return actualContext; } };
const target = { schemaVersion: 1, deviceId: "android-test", deviceKind: "emulator", platform: "android", driver: "playwright-android", mode: "web", deviceName: "Test transport", platformVersion: "15", udid: "test-serial", browserName: "Chrome", options: {}, cohortKey: "android-web-test" };
const step = (id, mobile) => ({ id, action: "mobile", mobile, selector: "", tag_name: "", timestamp: 0, url: base, source: "mobile" });
const css = (value) => ({ using: "css selector", value });
const evidence = []; let maskVerified = false;
try {
  const lifecycle = [];
  const managedData = { runId: "browser-managed", token: "managed-test-token", expiresAt: new Date(Date.now() + 120000).toISOString(), variables: { managedName: "Ada" }, secretValues: ["cookie-private-secret", "storage-private-secret"], storageState: { cookies: [{ name: "session", value: "cookie-private-secret", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }], origins: [{ origin: base, localStorage: [{ name: "session", value: "storage-private-secret" }] }] }, setupActions: [{ method: "POST", url: "/setup", assertions: { status: 200 }, captures: [{ name: "dataId", path: "$.id", secret: false }, { name: "dataToken", path: "$.token" }] }], cleanupActions: [{ method: "DELETE", url: "/cleanup/{{dataId}}", assertions: { status: 204 } }] };
  const browserStep = (id, value) => ({ ...step(id, {}), action: "js", value });
  const result = await runMobileJob({ target, targetUrl: base, managedData, onManagedDataAction: async (phase, index, value) => lifecycle.push({ phase, index, ...value }), onManagedDataCleanup: async (value) => lifecycle.push({ phase: "finished", ...value }), qualityPolicy: { performanceEnabled: true, performanceBudgets: '{"lcp":5000,"cls":0.2}', accessibilityEnabled: true, accessibilityStandard: "wcag2aa" }, androidDevices: async () => [selected, { serial: () => "unused-device", close: async () => { unusedClosed++; } }], steps: [
    step("name", { command: "type", selector: css("#name"), value: "{{managedName}}" }),
    step("name-assert", { command: "assert", selector: css("#name"), assertion: { kind: "value", expected: "Ada" } }),
    step("tap", { command: "tap", selector: css("#tap") }),
    step("tap-assert", { command: "assert", selector: css("#status"), assertion: { kind: "text", expected: "Tapped" } }),
    step("long-press", { command: "longPress", selector: css("#press"), durationMs: 100 }),
    step("touch-assert", { command: "assert", selector: css("#touch-status"), assertion: { kind: "text", expected: "Touched" } }),
    step("password", { command: "type", selector: css("#password"), value: "browser-private-secret" }),
    step("swipe", { command: "swipe", direction: "up", durationMs: 100 }),
    browserStep("saved-session", "if(!document.cookie.includes('session=cookie-private-secret') || localStorage.getItem('session')!=='storage-private-secret') throw new Error('Saved session was not applied');"),
    step("offline", { command: "setNetwork", networkProfile: "offline" }),
    browserStep("offline-assert", "if(navigator.onLine) throw new Error('Expected offline state'); return fetch('/blocked-request').then(()=>{throw new Error('Offline request unexpectedly succeeded')},()=>{});"),
    step("permission-deny", { command: "setPermission", permission: { name: "geolocation", state: "deny" } }),
    browserStep("permission-assert", "return navigator.permissions.query({name:'geolocation'}).then(permission=>{if(permission.state!=='denied') throw new Error('Permission denial was not applied')});"),
    step("slow-network", { command: "setNetwork", networkProfile: "slow-3g" }),
    browserStep("latency-assert", "const started=performance.now(); return fetch('/slow-request').then(response=>{if(!response.ok || performance.now()-started<300) throw new Error('Latency condition was not applied')});"),
    step("online", { command: "setNetwork", networkProfile: "online" }),
  ], onEvidence: async (item) => {
    evidence.push(item);
    if (item.category === "screenshot" && item.stepId === "password") {
      const page = actualContext.pages().at(-1), bounds = await page.locator("#password").boundingBox(), image = PNG.sync.read(Buffer.from(item.data, "base64"));
      const offset = (Math.floor(bounds.y + bounds.height / 2) * image.width + Math.floor(bounds.x + bounds.width / 2)) * 4;
      assert.deepEqual([...image.data.subarray(offset, offset + 3)], [0, 0, 0]); maskVerified = true;
    }
  } });
  assert.equal(result.status, "passed", JSON.stringify(result)); assert.equal(result.stepResults.length, 16);
  assert.equal(result.mobileResult.actualDevice.platformVersion, "15"); assert.equal(typeof result.metrics.lcp, "number"); assert.equal(result.metrics.budgetPassed, true);
  assert.equal(result.accessibility.violationCount, 0); assert.equal(maskVerified, true);
  assert.equal(evidence.some((item) => item.category === "video"), false); assert.ok(result.mobileResult.evidenceErrors.some((message) => message.includes("Video withheld")));
  assert.equal(evidence.find((item) => item.category === "device-log").data.includes("browser-private-secret"), false);
  assert.equal(selectedClosed, 1); assert.equal(unusedClosed, 1); assert.equal(browserClosed, true);
  assert.equal(restoredPermission, "prompt"); assert.equal(setupCalls, 1); assert.equal(cleanupCalls, 1); assert.equal(lifecycle.at(-1).ok, true); assert(lifecycle.some((action) => action.phase === "setup" && action.started)); assert(lifecycle.some((action) => action.phase === "cleanup" && action.ok)); assert.equal(result.mobileResult.managedData.cleanup, "passed");
  assert.equal(result.mobileResult.nativeQuality.checks.length, 4); assert(result.mobileResult.nativeQuality.checks.every((check) => check.status === "passed"));
  const snapshots = evidence.filter((item) => item.category === "dom-snapshot").map((item) => JSON.parse(item.data)); assert.equal(snapshots.length, 32); assert(snapshots.every(isStepSnapshot)); assert(!JSON.stringify(snapshots).includes("browser-private-secret"));
  const events = evidence.filter((item) => item.category === "execution-events").flatMap((item) => JSON.parse(item.data).events); assert(events.some((event) => event.kind === "request" && event.level === "error"));
  for (const secret of ["browser-private-secret", "factory-private-secret", "cookie-private-secret", "storage-private-secret"]) assert.equal(JSON.stringify(evidence).includes(secret), false);
  const changed = await runMobileJob({ target: { ...target, platformVersion: "14" }, targetUrl: base, steps: [step("never", { command: "tap", selector: css("#tap") })], androidDevices: async () => [selected] });
  assert.equal(changed.status, "error"); assert.match(changed.metrics.executionError, /OS version changed/); assert.equal(selectedClosed, 2);
  for (const options of [{ orientation: "LANDSCAPE" }, { noReset: true }, { autoGrantPermissions: true }, { autoAcceptAlerts: true }, { noReset: false }]) {
    const unsupported = await runMobileJob({ target: { ...target, options }, targetUrl: base, steps: [step("never", { command: "tap", selector: css("#tap") })], androidDevices: async () => { throw new Error("Unsupported options must fail before ADB access."); } });
    assert.equal(unsupported.status, "error"); assert.match(unsupported.metrics.executionError, /require the Appium adapter/);
  }
  const publicEvidence = [];
  const publicVideoRun = await runMobileJob({ target, targetUrl: base, steps: [step("public-wait", { command: "wait", durationMs: 100 })], androidDevices: async () => [selected], onEvidence: async (item) => publicEvidence.push(item) });
  assert.equal(publicVideoRun.status, "passed", JSON.stringify(publicVideoRun)); const video = publicEvidence.find((item) => item.category === "video"); assert.ok(video); assert.ok(video.metadata.startElapsedMs >= 0); assert.ok(video.metadata.endElapsedMs >= video.metadata.startElapsedMs); assert.ok(Buffer.from(video.data, "base64").length > 0);
  console.log("Android web executor passed against real Chromium with mocked ADB: touch/CDP gestures, assertions, password masks, real performance/WCAG evidence, secret-video suppression, captured OS guard and browser/device cleanup.");
} finally { await actualContext?.close().catch(() => undefined); await rm(directory, { recursive: true, force: true }); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
