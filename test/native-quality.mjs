import assert from "node:assert/strict";
import { createServer } from "node:http";
import { PNG } from "pngjs";
import { runMobileJob } from "../src/lib/mobile/runtime.ts";
import { memoryPssMiB, scopedCrashEvents, redactNativeQualityReport } from "../src/lib/mobile/native-quality.ts";
import { validateMobileStep } from "../src/lib/mobile/validation.ts";
import { isStepSnapshot } from "../src/lib/snapshots.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NativeQualityEvidence } from "../src/components/run-detail/NativeQualityEvidence.tsx";

const picture = PNG.sync.write(new PNG({ width: 8, height: 8 })).toString("base64"), calls = [], artifacts = [];
let connectivity, camera, appState, speed, memory, crash, reads, restoreFailure, startupHidden, deletes = 0;
function reset() { connectivity = { wifi: true, data: false, airplaneMode: false }; camera = true; appState = 4; speed = "full"; memory = [["totalPss"], [32768]]; crash = false; reads = 0; restoreFailure = false; startupHidden = false; }
reset();
const server = createServer(async (request, response) => {
  const chunks = []; for await (const chunk of request) chunks.push(chunk); const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}, path = request.url;
  calls.push({ path, body, method: request.method });
  const reply = (value, status = 200) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify({ value })); };
  if (path === "/session") { const caps = body.capabilities.alwaysMatch; reply({ sessionId: "quality", capabilities: { platformName: caps.platformName, "appium:platformVersion": caps["appium:platformVersion"], "appium:udid": caps["appium:udid"] } }); return; }
  if (path === "/session/quality" && request.method === "DELETE") { deletes++; reply(null); return; }
  if (path.endsWith("/element")) { reply({ "element-6066-11e4-a52e-4f735466cecf": "ready" }); return; }
  if (path.endsWith("/displayed")) { reply(!startupHidden); return; }
  if (path.endsWith("/screenshot")) { reply(picture); return; }
  if (path.endsWith("/window/rect")) { reply({ x: 0, y: 0, width: 8, height: 8 }); return; }
  if (path.endsWith("/rect")) { reply({ x: 1, y: 1, width: 3, height: 3 }); return; }
  if (path.endsWith("/source")) { reply('<hierarchy><node resource-id="ready" text="Welcome" password="false" bounds="[0,0][8,8]"/><node password="true" text="do-not-expose" bounds="[1,1][4,4]"/><node resource-id="private-field" text="unknown-prior-value" bounds="[1,1][4,4]"><node text="unknown-private-child" bounds="[1,1][3,3]"/></node></hierarchy>'); return; }
  if (path.endsWith("/se/log/types")) { reply(["logcat"]); return; }
  if (path.endsWith("/se/log")) {
    reads++;
    const old = [{ timestamp: 1, message: "FATAL EXCEPTION: main" }, { timestamp: 2, message: "Process: com.example.app, PID: 123" }];
    reply(reads === 1 ? old : [...old, { timestamp: 10, message: "FATAL EXCEPTION: main" }, { timestamp: 11, message: "Process: com.example.other, PID: 987" }, ...(crash ? [{ timestamp: 20, message: "FATAL EXCEPTION: main" }, { timestamp: 21, message: "Process: com.example.app, PID: 123 token=private-device-token" }, { timestamp: 22, message: "ANR in com.example.app env-private-secret" }] : [])]); return;
  }
  if (path.endsWith("/execute/sync")) {
    const action = body.script.replace("mobile: ", ""), args = body.args[0];
    if (action === "getPerformanceDataTypes") { reply(["memoryinfo", "cpuinfo"]); return; }
    if (action === "getPerformanceData") { assert.equal(args.packageName, "com.example.app"); reply(memory); return; }
    if (action === "getConnectivity") { reply(connectivity); return; }
    if (action === "setConnectivity") { if (!restoreFailure || !args.wifi) Object.assign(connectivity, args); reply(null); return; }
    if (action === "networkSpeed") { speed = args.speed; reply(null); return; }
    if (action === "getPermissions") { reply(args.type === "requested" ? ["android.permission.CAMERA"] : camera ? ["android.permission.CAMERA"] : []); return; }
    if (action === "changePermissions") { camera = args.action === "grant"; reply(null); return; }
    if (action === "getPermission") { reply(camera ? "yes" : "no"); return; }
    if (action === "setPermission") { camera = Object.values(args.access)[0] === "yes"; reply(null); return; }
    if (action === "backgroundApp") { appState = args.seconds > 0 ? 4 : 3; reply(null); return; }
    if (action === "activateApp" || action === "launchApp") { appState = 4; reply(null); return; }
    if (action === "queryAppState") { reply(appState); return; }
    if (action === "terminateApp") { appState = 1; reply(true); return; }
  }
  reply(null);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const target = { schemaVersion: 1, deviceId: "quality-device", deviceKind: "emulator", platform: "android", driver: "appium", mode: "native", deviceName: "Quality emulator", platformVersion: "15", udid: "emulator-5554", app: { kind: "remote", appPackage: "com.example.app" }, options: {}, cohortKey: "quality-cohort" };
const step = (id, mobile) => ({ id, action: "mobile", mobile, selector: "", tag_name: "", timestamp: 0, source: "mobile", url: "" });
const run = (steps, extra = {}) => runMobileJob({ target, targetUrl: base, connection: { serverUrl: base }, secretValues: ["env-private-secret"], onEvidence: async (item) => artifacts.push(item), steps, ...extra });
try {
  const result = await run([
    step("startup", { command: "measureStartup", selector: { using: "accessibility id", value: "ready" }, startupMode: "cold", maxDurationMs: 1000 }),
    step("memory", { command: "assertMemory", maxMemoryMb: 64 }),
    step("offline", { command: "setNetwork", networkProfile: "offline" }),
    step("permission", { command: "setPermission", permission: { name: "android.permission.CAMERA", state: "deny" } }),
    step("background", { command: "backgroundApp", backgroundSeconds: 0 }),
    step("resume", { command: "resumeApp" }),
    step("slow", { command: "setNetwork", networkProfile: "slow-3g" }),
    step("online", { command: "setNetwork", networkProfile: "online" }),
    step("no-crashes", { command: "assertNoCrashes" }),
  ]);
  assert.equal(result.status, "passed", JSON.stringify(result)); const quality = result.mobileResult.nativeQuality;
  assert.equal(quality.checks.length, 9); assert(quality.finishedAt); assert(quality.checks.every((check) => check.status === "passed" && Date.parse(check.finishedAt) >= Date.parse(check.startedAt)));
  assert.equal(quality.checks[0].metric.includesDriverLatency, true); assert.equal(quality.checks[0].source, "automation-observed-app-readiness"); assert.equal(quality.checks[1].metric.value, 32); assert.equal(quality.checks[8].metric.value, 0);
  assert.deepEqual(connectivity, { wifi: true, data: false, airplaneMode: false }); assert.equal(speed, "full"); assert.equal(camera, true); assert.equal(deletes, 1);
  assert(calls.some((call) => call.body.script === "mobile: networkSpeed" && call.body.args[0].speed === "umts"));
  const snapshots = artifacts.filter((item) => item.category === "dom-snapshot").map((item) => JSON.parse(item.data)); assert.equal(snapshots.length, 18); assert(snapshots.every(isStepSnapshot)); assert(snapshots.some((snapshot) => snapshot.phase === "before")); assert(snapshots.some((snapshot) => snapshot.phase === "after")); assert(!JSON.stringify(snapshots).includes("do-not-expose")); assert(JSON.stringify(snapshots).includes("Welcome"));
  const events = artifacts.filter((item) => item.category === "execution-events").flatMap((item) => JSON.parse(item.data).events); assert(events.some((event) => event.kind === "quality" && event.stepId === "memory" && event.data.value === 32)); assert(events.every((event) => Number.isFinite(event.elapsedMs) && Date.parse(event.timestamp)));
  assert(artifacts.some((item) => item.fileName === "native-quality.json"));
  const markup = renderToStaticMarkup(createElement(NativeQualityEvidence, { report: quality })); assert.match(markup, /Native quality and resilience/); assert.match(markup, /9\/9 passed/); assert.match(markup, /budget ≤ 64 MiB/); assert.match(markup, /driver and network latency/); assert.match(markup, /Driver capabilities and limitations/);
  reset(); const privateStart = artifacts.length;
  const privateRun = await run([step("private-xpath", { command: "type", selector: { using: "xpath", value: "//node[@resource-id='private-field']" }, value: "fresh-private-input", secret: true }), step("after-private", { command: "assert", selector: { using: "accessibility id", value: "ready" }, assertion: { kind: "visible" } })]);
  assert.equal(privateRun.status, "passed");
  const privateSnapshots = artifacts.slice(privateStart).filter((item) => item.category === "dom-snapshot"); assert.equal(privateSnapshots.length, 4);
  for (const value of ["unknown-prior-value", "unknown-private-child", "fresh-private-input"]) assert.equal(JSON.stringify(privateSnapshots).includes(value), false, "private fields and orphaned flat-tree descendants must stay masked before and after actions");

  reset(); memory = [["unrelated"], [0]];
  const unavailable = await run([step("memory-missing", { command: "assertMemory", maxMemoryMb: 64 })]); assert.equal(unavailable.status, "failed"); assert.equal(unavailable.mobileResult.nativeQuality.checks[0].status, "unsupported"); assert.equal(unavailable.mobileResult.nativeQuality.checks[0].metric, undefined);
  reset(); memory = [["totalPss"], [131072]];
  const overBudget = await run([step("memory-over", { command: "assertMemory", maxMemoryMb: 64 })]); assert.equal(overBudget.status, "failed"); assert.equal(overBudget.mobileResult.nativeQuality.checks[0].metric.value, 128);
  reset(); crash = true;
  const crashed = await run([step("crashes", { command: "assertNoCrashes" })]); assert.equal(crashed.status, "failed"); const crashCheck = crashed.mobileResult.nativeQuality.checks[0]; assert.equal(crashCheck.details.crashCount, 1); assert.equal(crashCheck.details.anrCount, 1); assert(!JSON.stringify(crashed.mobileResult).includes("private-device-token")); assert(!JSON.stringify(crashed.mobileResult).includes("env-private-secret"));
  reset(); startupHidden = true;
  const late = await run([step("startup-late", { command: "measureStartup", selector: { using: "accessibility id", value: "ready" }, maxDurationMs: 100 })]); assert.equal(late.status, "failed"); assert.equal(late.mobileResult.nativeQuality.checks[0].status, "failed");
  reset(); const priorCalls = calls.length;
  const physicalSlow = await run([step("unsupported-speed", { command: "setNetwork", networkProfile: "slow-3g" })], { target: { ...target, deviceKind: "physical", udid: "serial-123" } }); assert.equal(physicalSlow.mobileResult.nativeQuality.checks[0].status, "unsupported"); assert(!calls.slice(priorCalls).some((call) => call.body.script === "mobile: networkSpeed"));
  reset(); const ios = { ...target, platform: "ios", platformVersion: "18.4", udid: "ios-test", deviceKind: "physical", app: { kind: "remote", bundleId: "com.example.app" } };
  const iosMemory = await run([step("ios-memory", { command: "assertMemory", maxMemoryMb: 256 })], { target: ios }); assert.equal(iosMemory.mobileResult.nativeQuality.checks[0].status, "unsupported");
  const unsupportedMarkup = renderToStaticMarkup(createElement(NativeQualityEvidence, { report: iosMemory.mobileResult.nativeQuality })); assert.match(unsupportedMarkup, /unsupported/); assert.match(unsupportedMarkup, /iOS memory is unavailable/);
  const iosPermission = await run([step("ios-privacy", { command: "setPermission", permission: { name: "microphone", state: "deny" } })], { target: { ...ios, deviceKind: "simulator" } }); assert.equal(iosPermission.status, "passed"); assert.equal(camera, true, "simulator permission must restore its original state");
  reset(); restoreFailure = true;
  const unclean = await run([step("dirty-network", { command: "setNetwork", networkProfile: "offline" })]); assert.equal(unclean.status, "error"); assert.equal(unclean.mobileResult.cleanupRequired, true); assert.match(unclean.metrics.executionError, /cleanup failed/);
  reset(); const abort = new AbortController();
  const interrupted = await run([step("offline-cancel", { command: "setNetwork", networkProfile: "offline" }), step("wait-cancel", { command: "wait", durationMs: 500 })], { signal: abort.signal, onEvidence: async (item) => { if (item.category === "screenshot" && item.stepId === "offline-cancel") abort.abort(); } });
  assert.equal(interrupted.status, "error"); assert.deepEqual(connectivity, { wifi: true, data: false, airplaneMode: false }, "restoration must survive cancellation");
  for (const value of [null, [], [["totalPss"]], [["totalPss"], [0]], [["totalPss"], [null]], [["totalPss"], [5], [null]], [["totalPss"], ["not-a-number"]]]) assert.throws(() => memoryPssMiB(value));
  assert.equal(scopedCrashEvents([{ timestamp: 1, message: "ANR in com.example.app.other" }], "com.example.app").length, 0);
  const preserved = redactNativeQualityReport({ schemaVersion: 1, startedAt: new Date().toISOString(), capabilities: [], checks: [{ stepId: "x", kind: "memory", status: "passed", startedAt: "before", finishedAt: "after", source: "android", message: "passed is a secret", details: { token: "secret", content: 'password="quoted-secret"' } }] }, ["passed", "before", "after"]);
  assert.equal(preserved.checks[0].status, "passed"); assert.equal(preserved.checks[0].startedAt, "before"); assert(!preserved.checks[0].message.includes("passed")); assert.equal(preserved.checks[0].details.token, "[REDACTED]");
  for (const mobile of [{ command: "assertMemory", maxMemoryMb: 0 }, { command: "measureStartup", maxDurationMs: 1000 }, { command: "setNetwork", networkProfile: "fake" }, { command: "setPermission", permission: { name: "camera; shell", state: "grant" } }, { command: "backgroundApp", backgroundSeconds: 301 }]) assert.throws(() => validateMobileStep({ action: "mobile", mobile }));
  console.log("Native quality checks passed: measured readiness, actual memory budgets, scoped baseline crash/ANR detection, verified network/permission/lifecycle conditions, rollback after cancellation, unsupported-platform failures and normalized redacted snapshots/timeline.");
} finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
