import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { access, readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { PNG } from "pngjs";
import { runMobileJob, redactMobileText } from "../src/lib/mobile/runtime.ts";
import { processMobileConnectorJob, MobileLeaseLostError } from "../src/lib/mobile/connector.ts";
import { discoverMobileDevices, parseAdbDevices, parseIosDevices, parseIosSimulators } from "../src/lib/mobile/discovery.ts";
import { validateMobileStep } from "../src/lib/mobile/validation.ts";

const target = { schemaVersion: 1, deviceId: "device-one", deviceKind: "physical", platform: "android", driver: "appium", mode: "native", deviceName: "Pixel test", platformVersion: "15", udid: "serial-123", options: {}, app: { kind: "remote", remoteRef: "storage:app-test", appPackage: "com.example.app" }, cohortKey: "mobile:pixel-15" };
const appBytes = Buffer.from("a controlled mock application binary"), checksum = createHash("sha256").update(appBytes).digest("hex");
const png = new PNG({ width: 10, height: 10 });
for (let index = 0; index < png.data.length; index += 4) { png.data[index] = 255; png.data[index + 3] = 255; }
const screenshot = PNG.sync.write(png).toString("base64");
const calls = [], evidence = [];
let allocated = 0, deleted = 0, typed = "", cleanupFails = false, wrongUdid = false, createFails = false, slowActions = false;
let renewals = 0, loseLease = false, badApp = false, completed = [], downloadedAppPath;
let livePlatform = "Android";
let daemonJob, daemonClaimed = false, daemonInventory, daemonCompleted;
let managedSetup = 0, managedCleanup = 0;
const managedActions = [];
let actionStarted;
const actionReady = () => new Promise((resolve) => { actionStarted = resolve; });
const server = createServer(async (request, response) => {
  try {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString(), body = raw ? JSON.parse(raw) : {};
    const url = new URL(request.url, "http://localhost"), route = url.pathname.replace(/^\/wd\/hub/, "");
    calls.push({ method: request.method, route, body, authorization: request.headers.authorization });
    const reply = (value, status = 200) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(route.startsWith("/api/connectors/") ? value : { value })); };
    if (route === "/api-token") { response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify({ code: "order-123", token: "api-captured-secret" })); return; }
    if (route === "/managed-setup") { managedSetup++; response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify({ code: "managed-order", token: "managed-factory-private" })); return; }
    if (route === "/managed-cleanup/managed-order") { managedCleanup++; response.writeHead(204); response.end(); return; }
    if (route.startsWith("/api/connectors/")) {
      assert.equal(request.headers.authorization, "Bearer connector-secret");
      if (route === "/api/connectors/data-lifecycle/cleanup/claim") { reply({ task: null }); return; }
      if (route.startsWith("/api/connectors/device-studio/") || route.startsWith("/api/connectors/studio/")) { reply({ job: null, command: null, session: null, task: null }); return; }
      if (route.startsWith("/api/connectors/data-lifecycle/")) { assert.equal(body.token, "managed-owned-token-123456"); managedActions.push(body); reply({ ok: true }); return; }
      if (route === "/api/connectors/heartbeat") { reply({ ok: true }); return; }
      if (route === "/api/connectors/mobile/inventory") { daemonInventory = body; reply({ devices: body.devices }); return; }
      if (route === "/api/connectors/jobs/claim") { assert.equal(body.mobile, true); const job = !daemonClaimed ? daemonJob : null; daemonClaimed = true; reply({ job }); return; }
      if (route.endsWith("/app")) {
        assert.equal(url.search, "", "claim tokens must not appear in logged URLs");
        assert.equal(request.headers["x-mobile-claim-token"], "claim-token-owned-123456");
        response.writeHead(200, { "X-Content-SHA256": checksum }); response.end(badApp ? "tampered" : appBytes); return;
      }
      assert.equal(body.claimToken, "claim-token-owned-123456");
      if (route.endsWith("/heartbeat")) { renewals++; if (loseLease && renewals > 1) { reply({ error: "lease lost" }, 409); return; } reply({ ok: true }); return; }
      if (route.endsWith("/evidence")) { evidence.push(body); reply({ artifact: { id: "evidence" } }, 201); return; }
      if (route.endsWith("/complete")) { completed.push(body); daemonCompleted?.(); reply({ ok: true }); return; }
      throw new Error(`Unexpected connector route ${route}`);
    }
    if (route === "/session") {
      allocated++;
      if (createFails) { reply({ error: "session not created", message: "Could not create session" }, 500); return; }
      if (body.capabilities.alwaysMatch["appium:app"]?.startsWith("/")) { downloadedAppPath = body.capabilities.alwaysMatch["appium:app"]; assert.deepEqual(await readFile(downloadedAppPath), appBytes); }
      livePlatform = body.capabilities.alwaysMatch.platformName;
      reply({ sessionId: "session-one", capabilities: { platformName: livePlatform, "appium:platformVersion": body.capabilities.alwaysMatch["appium:platformVersion"], "appium:udid": wrongUdid ? "wrong-device" : body.capabilities.alwaysMatch["appium:udid"] } }); return;
    }
    assert.ok(route.startsWith("/session/session-one"), route);
    if (route === "/session/session-one" && request.method === "DELETE") { deleted++; reply(cleanupFails ? { error: "unknown error", message: "Cleanup blocked" } : null, cleanupFails ? 500 : 200); return; }
    const suffix = route.replace("/session/session-one", "");
    if (suffix === "/element") { reply({ "element-6066-11e4-a52e-4f735466cecf": body.value === "missing" ? "missing" : "element-one" }); return; }
    if (suffix.endsWith("/value") && request.method === "POST") { typed = body.text; reply(null); return; }
    if (suffix.endsWith("/attribute/value")) { reply(typed || "order-123"); return; }
    if (suffix.endsWith("/text")) { reply("Ready"); return; }
    if (suffix.endsWith("/displayed")) { reply(true); return; }
    if (suffix.endsWith("/rect") && suffix !== "/window/rect") { reply({ x: 2, y: 2, width: 2, height: 2 }); return; }
    if (suffix === "/window/rect") { reply({ x: 0, y: 0, width: 10, height: 10 }); return; }
    if (suffix === "/screenshot") { reply(screenshot); return; }
    if (suffix === "/source") { reply('<node password="true" text="typed-private" value="unlisted-secure-value"/><node text="api-captured-secret"/>'); return; }
    if (suffix === "/se/log") { reply([{ message: "password=typed-private token=api-captured-secret Authorization: Bearer provider-secret" }]); return; }
    if (suffix === "/appium/stop_recording_screen") { reply(Buffer.from("mock-video").toString("base64")); return; }
    if (suffix === "/appium/contexts") { reply(["NATIVE_APP", "WEBVIEW_com.example.app"]); return; }
    if (suffix === "/actions" && request.method === "POST") { actionStarted?.(); if (slowActions) await new Promise((resolve) => setTimeout(resolve, 300)); }
    reply(null);
  } catch (error) { response.writeHead(500, { "Content-Type": "application/json" }); response.end(JSON.stringify({ value: { error: "unknown error", message: String(error) } })); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const connection = { serverUrl: `${base}/wd/hub`, username: "provider-user", accessKey: "provider-secret", capabilities: { "appium:udid": "override", "appium:app": "override-app", "appium:options": { udid: "override" }, "sauce:options": { name: "test" } } };
const step = (id, mobile) => ({ id, action: "mobile", mobile, selector: "", tag_name: "", timestamp: 0, url: base, source: "mobile" });
const css = { using: "accessibility id", value: "input" };
const run = (steps, extra = {}) => runMobileJob({ target, connection, steps, targetUrl: base, ...extra });
try {
  const received = [];
  const first = await run([
    { id: "api", action: "api", selector: "", tag_name: "", timestamp: 0, url: base, source: "test", api: { method: "GET", url: "/api-token", assertions: { status: 200 }, captures: [{ name: "code", path: "$.code", secret: false }, { name: "token", path: "$.token" }] } },
    step("typed", { command: "type", selector: css, value: "{{code}}" }),
    step("value", { command: "assert", selector: css, assertion: { kind: "value", expected: "order-123" } }),
    step("text", { command: "assert", selector: css, assertion: { kind: "text", operator: "contains", expected: "Read" } }),
    step("capture", { command: "capture", selector: css, captureName: "captured" }),
    step("swipe", { command: "swipe", direction: "up", durationMs: 100 }),
    step("double", { command: "doubleTap", selector: css }),
    step("long", { command: "longPress", selector: css, durationMs: 100 }),
    step("rotate", { command: "rotate", orientation: "LANDSCAPE" }),
    step("launch", { command: "launchApp" }), step("terminate", { command: "terminateApp" }),
    step("context", { command: "switchContext", context: "NATIVE_APP" }),
    step("home", { command: "home" }), step("keyboard", { command: "hideKeyboard" }), step("alert", { command: "acceptAlert" }),
  ], { onEvidence: async (item) => received.push(item) });
  assert.equal(first.status, "passed", JSON.stringify(first)); assert.equal(first.stepResults.length, 15);
  assert.equal(first.stepResults[0].apiResult.response.body.includes("api-captured-secret"), false);
  const caps = calls.find((call) => call.route === "/session").body.capabilities.alwaysMatch;
  assert.equal(caps["appium:udid"], target.udid); assert.equal(caps["appium:app"], target.app.remoteRef); assert.equal(caps["appium:options"], undefined);
  assert.equal(calls.find((call) => call.route === "/session").authorization, `Basic ${Buffer.from("provider-user:provider-secret").toString("base64")}`);
  assert.equal(deleted, 1, "successful run must close its session exactly once");
  assert.ok(calls.some((call) => call.body.script === "mobile: activateApp" && call.body.args[0].appId === target.app.appPackage));
  assert.ok(calls.some((call) => call.route.endsWith("/appium/context") && call.body.name === "NATIVE_APP"));
  assert.equal(received.some((item) => item.category === "video"), false, "a secret capture must withhold the raw session video");
  assert.ok(first.mobileResult.evidenceErrors.some((message) => message.includes("Video withheld")));
  const masked = PNG.sync.read(Buffer.from(received.filter((item) => item.category === "screenshot")[3].data, "base64"));
  assert.equal(masked.data[(2 * 10 + 2) * 4], 0); assert.equal(masked.data[0], 255);
  const logs = received.find((item) => item.category === "device-log"); assert.equal(logs.redacted, true); assert.equal(logs.data.includes("provider-secret"), false);
  const failure = await run([step("private", { command: "type", selector: css, value: "typed-private", secret: true }), step("bad-assert", { command: "assert", selector: css, assertion: { kind: "text", expected: "wrong" } })], { onEvidence: async (item) => received.push(item) });
  assert.equal(failure.status, "failed"); assert.equal(failure.stepResults[1].status, "failed");
  assert.equal(received.some((item) => item.category === "page-source"), false, "raw source is withheld after secret interactions");
  assert.ok(failure.mobileResult.evidenceErrors.some((message) => message.includes("Raw page source withheld")));
  assert.equal(redactMobileText('<node password="true" value="unlisted-secure-value"/>', []).includes("unlisted-secure-value"), false);
  assert.equal(redactMobileText("Authorization: Bearer hidden password=another <field secure='true' value='secret'/> known-secret", ["known-secret"]).includes("known-secret"), false);

  const iosTarget = { ...target, platform: "ios", deviceName: "iPhone test", udid: "ios-physical", platformVersion: "18.4", app: { kind: "remote", remoteRef: "storage:ios-app", bundleId: "com.example.ios" } };
  const iosBefore = calls.length;
  const ios = await runMobileJob({ target: iosTarget, connection, targetUrl: base, steps: [step("launch-ios", { command: "launchApp" }), step("home-ios", { command: "home" }), step("capture-ios", { command: "capture", selector: css, captureName: "iosValue", secret: false }), step("terminate-ios", { command: "terminateApp" })] });
  assert.equal(ios.status, "passed", JSON.stringify(ios));
  assert.equal(livePlatform, "iOS");
  const iosCalls = calls.slice(iosBefore); assert.equal(iosCalls[0].body.capabilities.alwaysMatch["appium:automationName"], "XCUITest");
  assert.ok(iosCalls.some((call) => call.body.script === "mobile: activateApp" && call.body.args[0].bundleId === "com.example.ios"));
  assert.ok(iosCalls.some((call) => call.body.script === "mobile: pressButton" && call.body.args[0].name === "home"));
  assert.ok(iosCalls.some((call) => call.route.endsWith("/se/log") && call.body.type === "syslog"));
  const web = await runMobileJob({ target: { ...target, mode: "web", browserName: "Chrome", app: undefined }, connection, targetUrl: base, steps: [{ ...step("web-input", {}), action: "input", selector: "#input", value: "web-value" }, { ...step("web-assert", {}), action: "assert", selector: "#input", assertion_type: "value_equals", value: "web-value" }] });
  assert.equal(web.status, "passed", JSON.stringify(web)); assert.ok(calls.some((call) => call.route.endsWith("/url") && call.body.url === base));
  const sessionCaps = calls.filter((call) => call.route === "/session").at(-1).body.capabilities.alwaysMatch;
  assert.equal(sessionCaps.browserName, "Chrome"); assert.equal(sessionCaps["appium:app"], undefined);
  const stopped = await run([step("bad-assert-stop", { command: "assert", selector: css, assertion: { kind: "text", expected: "wrong" } }), step("never-after-failure", { command: "home" })]);
  assert.equal(stopped.stepResults.length, 1, "a failed prerequisite must stop later physical actions");

  const before = allocated;
  for (const extra of [{ qualityPolicy: { performanceEnabled: true, accessibilityEnabled: false, accessibilityStandard: "wcag2aa", performanceBudgets: "{}" } }, { networkMocks: [{ urlPattern: "**/*" }] }]) {
    const blocked = await run([step("wait", { command: "wait", durationMs: 100 })], extra); assert.equal(blocked.status, "error"); assert.match(blocked.metrics.executionError, /cannot provide/);
  }
  assert.equal(allocated, before, "unsupported quality and mocks must fail before allocating hardware");
  assert.equal((await run([])).status, "error");
  wrongUdid = true; assert.equal((await run([step("wait", { command: "wait", durationMs: 100 })])).status, "error"); wrongUdid = false;
  createFails = true; assert.equal((await run([step("wait", { command: "wait", durationMs: 100 })])).mobileResult.cleanupRequired, true); createFails = false;
  cleanupFails = true; const unclean = await run([step("wait", { command: "wait", durationMs: 100 })]); assert.equal(unclean.status, "error"); assert.equal(unclean.mobileResult.cleanupRequired, true); cleanupFails = false;
  slowActions = true; const controller = new AbortController(), ready = actionReady(), countBeforeAbort = deleted;
  const interrupted = run([step("gesture", { command: "swipe", direction: "up" }), step("never", { command: "home" })], { signal: controller.signal });
  await ready; controller.abort(); const cancelled = await interrupted; assert.equal(cancelled.status, "error"); assert.equal(deleted, countBeforeAbort + 1); assert.equal(cancelled.stepResults.some((item) => item.stepId === "never"), false); slowActions = false;

  const job = { runId: "mobile-run", claimToken: "claim-token-owned-123456", mobileTarget: { ...target, app: { ...target.app, kind: "local", remoteRef: undefined, fileName: "../application.apk", checksum } }, mobileConnection: connection, targetUrl: base, steps: [step("wait", { command: "wait", durationMs: 120 })] };
  renewals = 0; const connector = await processMobileConnectorJob({ apiBaseUrl: base, connectorToken: "connector-secret", job, heartbeatMs: 20 });
  assert.equal(connector.status, "passed", JSON.stringify(connector)); assert.ok(renewals > 2, "a busy connector must renew its device lease"); assert.equal(completed.at(-1).claimToken, job.claimToken);
  assert.ok(evidence.some((item) => item.category === "screenshot" && item.stepIndex === 0));
  const timedVideo = evidence.find((item) => item.category === "video"); assert.ok(timedVideo); assert.ok(Number.isFinite(timedVideo.metadata.startElapsedMs)); assert.ok(timedVideo.metadata.endElapsedMs >= timedVideo.metadata.startElapsedMs);
  await assert.rejects(access(downloadedAppPath), /ENOENT/, "downloaded private app must be removed after session cleanup");
  const completions = completed.length; renewals = 0; loseLease = true;
  await assert.rejects(processMobileConnectorJob({ apiBaseUrl: base, connectorToken: "connector-secret", job: { ...job, steps: [step("long-wait", { command: "wait", durationMs: 2000 })] }, heartbeatMs: 20 }), MobileLeaseLostError);
  assert.equal(completed.length, completions, "lost device ownership must prevent stale completion"); loseLease = false;
  renewals = 0; badApp = true; const sessionsBefore = allocated;
  const corrupt = await processMobileConnectorJob({ apiBaseUrl: base, connectorToken: "connector-secret", job });
  assert.equal(corrupt.status, "error"); assert.match(completed.at(-1).metrics.executionError, /checksum/); assert.equal(allocated, sessionsBefore); badApp = false;

  const daemonDirectory = await mkdtemp(join(tmpdir(), "testimprint-mobile-daemon-")); let daemon;
  try {
    const adb = join(daemonDirectory, "adb"), xcrun = join(daemonDirectory, "xcrun");
    await writeFile(adb, "#!/bin/sh\ncase \"$1\" in devices) printf 'serial-123 device model:Pixel_Test\\n' ;; *) case \"$*\" in *ro.build.version.release*) printf '15\\n' ;; *) printf '0\\n' ;; esac ;; esac\n", { mode: 0o700 });
    await writeFile(xcrun, "#!/bin/sh\nprintf '{\"devices\":{},\"result\":{\"devices\":[]}}\\n'\n", { mode: 0o700 });
    daemonJob = { ...job, flowId: "flow-test", flowName: "Connector mobile test", flowSource: "mobile", browser: "chromium", environment: "test", steps: [step("managed-type", { command: "type", selector: css, value: "{{managedCode}}" }), step("managed-value", { command: "assert", selector: css, assertion: { kind: "value", expected: "managed-order" } })], managedData: { runId: job.runId, token: "managed-owned-token-123456", expiresAt: new Date(Date.now() + 120000).toISOString(), variables: {}, secretValues: [], setupActions: [{ method: "GET", url: "/managed-setup", captures: [{ name: "managedCode", path: "$.code", secret: false }, { name: "managedSecret", path: "$.token" }] }], cleanupActions: [{ method: "DELETE", url: "/managed-cleanup/{{managedCode}}", assertions: { status: 204 } }] } };
    let daemonOutput = "";
    let finished = false;
    const done = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Mobile daemon did not complete: ${daemonOutput}; recent routes: ${calls.slice(-10).map((call) => call.route).join(", ")}`)), 30_000);
      daemonCompleted = () => { finished = true; clearTimeout(timeout); resolve(); };
      daemon = spawn(process.execPath, ["--import", "tsx", "src/connector/agent.ts"], { cwd: process.cwd(), env: { ...process.env, PATH: `${daemonDirectory}:${process.env.PATH}`, TESTIMPRINT_CONNECTOR_API_URL: base, TESTIMPRINT_CONNECTOR_TOKEN: "connector-secret", TESTIMPRINT_MOBILE_ENABLED: "1", TESTIMPRINT_ADB_PATH: adb, TESTIMPRINT_MOBILE_ANDROID_DRIVER: "appium" }, stdio: ["ignore", "pipe", "pipe"] });
      daemon.stdout.on("data", (chunk) => { daemonOutput += chunk; }); daemon.stderr.on("data", (chunk) => { daemonOutput += chunk; });
      daemon.once("error", (error) => { clearTimeout(timeout); reject(error); });
      daemon.once("exit", (code) => { clearTimeout(timeout); if (!finished) reject(new Error(`Mobile daemon exited ${code}: ${daemonOutput}`)); });
    });
    await done;
    assert.equal(daemonInventory.devices.length, 1); assert.equal(daemonInventory.devices[0].driver, "appium"); assert.equal(daemonInventory.devices[0].capabilities.native, true);
    assert.equal(completed.at(-1).status, "passed");
    assert.equal(managedSetup, 1); assert.equal(managedCleanup, 1); assert.equal(completed.at(-1).mobileResult.managedData.cleanup, "passed"); assert(managedActions.some((action) => action.phase === "setup" && action.started)); assert(managedActions.some((action) => action.phase === "cleanup" && action.ok));
    const exited = new Promise((resolve) => daemon.once("exit", resolve)); daemon.kill("SIGTERM"); await exited;
    for (const secret of ["provider-secret", "connector-secret", "claim-token-owned-123456", "managed-owned-token-123456", "managed-factory-private"]) assert.equal(daemonOutput.includes(secret), false);
  } finally { daemonCompleted = undefined; if (daemon?.exitCode === null && daemon?.signalCode === null) daemon.kill("SIGKILL"); await rm(daemonDirectory, { recursive: true, force: true }); }

  assert.deepEqual(parseAdbDevices("List of devices attached\nserial-123 device product:p model:Pixel_9 transport_id:1\nunauthorized unauthorized\noffline offline\nemulator-5554 device model:Android_Emulator"), [{ udid: "serial-123", name: "Pixel 9" }, { udid: "emulator-5554", name: "Android Emulator" }]);
  const simulators = JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-18-4": [{ udid: "sim-booted", name: "iPhone", state: "Booted", isAvailable: true }, { udid: "not-running", state: "Shutdown", isAvailable: true }], "com.apple.CoreSimulator.SimRuntime.watchOS-11-4": [{ udid: "watch", name: "Watch", state: "Booted", isAvailable: true }] } });
  assert.equal(parseIosSimulators(simulators).length, 1);
  const iosDevice = { hardwareProperties: { udid: "ios-physical", productType: "iPhone17,1", deviceType: "iPhone" }, deviceProperties: { name: "Phone", osVersionNumber: "18.4", developerModeStatus: "enabled" }, connectionProperties: { pairingState: "paired", tunnelState: "connected" } };
  const physical = JSON.stringify({ result: { devices: [iosDevice, { ...iosDevice, hardwareProperties: { ...iosDevice.hardwareProperties, udid: "disconnected" }, connectionProperties: { pairingState: "paired", tunnelState: "disconnected" } }] } });
  assert.equal(parseIosDevices(physical).length, 1);
  const inventory = await discoverMobileDevices({ ios: true, androidDriver: "appium", command: async (program, args) => { if (program === "xcrun") return args[0] === "simctl" ? simulators : physical; if (args[0] === "devices") return "serial-123 device model:Pixel\nemulator-5554 device model:Emulator"; if (args.at(-1) === "ro.build.version.release") return "15"; return "0"; } });
  assert.equal(inventory.errors.length, 0); assert.deepEqual(inventory.devices.map((item) => item.kind), ["physical", "emulator", "simulator", "physical"]); assert.ok(inventory.devices.every((item) => item.capabilities.native));
  const unavailable = await discoverMobileDevices({ ios: true, command: async () => { throw new Error("not installed"); } }); assert.equal(unavailable.devices.length, 0); assert.equal(unavailable.errors.length, 3);
  for (const mobile of [{ command: "shell" }, { command: "tap" }, { command: "swipe", from: { x: -1, y: 2 }, to: { x: 2, y: 2 } }, { command: "assert", selector: css }, { command: "capture", selector: css, captureName: "__proto__" }]) assert.throws(() => validateMobileStep({ action: "mobile", mobile }));
  console.log("Mobile runtime passed: Android/iOS W3C native and mobile-web, API chaining, gestures/assertions, pinned targets, redacted evidence, video privacy, cleanup/abort, fenced heartbeat/download/completion, actual connector daemon and honest ADB/Xcode discovery.");
} finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
