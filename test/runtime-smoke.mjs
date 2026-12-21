import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

// Both local and Docker smoke runs use only disposable state.
const directory = await mkdtemp(path.join(tmpdir(), "testimprint-runtime-"));
const database = path.join(directory, "smoke.db");
const env = {
  ...process.env,
  DATABASE_URL: `file:${database}`,
  AUTH_SECRET: "runtime-smoke-auth-secret-with-at-least-32-characters",
  ENVIRONMENT_SECRET_KEY: "runtime-smoke-environment-secret-at-least-32-characters",
  SCREENSHOT_DIR: path.join(directory, "screenshots"),
  SNAPSHOT_DIR: path.join(directory, "snapshots"),
  ARTIFACT_STORAGE_PROVIDER: "local",
  REDIS_URL: "",
  NODE_ENV: "production",
  TESTIMPRINT_DEPLOYMENT_MODE: "self-hosted",
  RUN_QUEUE_WORKER_DISABLED: "0",
  RUN_WORKER_CONCURRENCY: "1",
  RUN_WORKER_DRAIN_MS: "10000",
  TESTIMPRINT_RESTORE_MODE: "0",
  SUITE_SCHEDULER_DISABLED: "0",
  SUITE_SCHEDULER_TICK_MS: "5000",
  ALLOW_PRIVATE_WEBHOOKS: "1",
  ALLOW_PRIVATE_API_TARGETS: "1",
  HEALTH_TICK_DISABLED: "1",
  ARTIFACT_RETENTION_DISABLED: "1",
  ANTHROPIC_API_KEY: "",
  OTEL_EXPORTER_OTLP_ENDPOINT: "",
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "",
};
await writeFile(database, "");
const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env, encoding: "utf8" });
assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const db = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
const webhookEvents = [];
const fixture = createServer((request, response) => {
  if (request.url === "/api/order") {
    response.writeHead(request.headers.authorization === "Bearer runtime-api-secret" ? 201 : 401, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ id: "order-from-api", token: "runtime-captured-token" }));
    return;
  }
  if (request.url === "/webhook") {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => { webhookEvents.push(JSON.parse(body)); response.writeHead(204); response.end(); });
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end('<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Smoke</title></head><body><main><h1>Ready</h1><label>Name<input name="name"></label><button>Continue</button></main></body></html>');
});
await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
const fixtureUrl = `http://127.0.0.1:${fixture.address().port}`;
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
env.PORT = String(reservation.address().port);
env.PUBLIC_APP_URL = `http://127.0.0.1:${env.PORT}`;
await new Promise((resolve) => reservation.close(resolve));
const app = spawn(process.execPath, ["--import", "tsx", "src/server/start.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
let connector;
let connectorExited;
for (const stream of [app.stdout, app.stderr]) stream.on("data", (chunk) => { logs += chunk; });
const appExited = new Promise((resolve) => app.once("exit", (code) => resolve(code)));
async function waitFor(check, label, timeout = 45_000, child = app) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Application exited while waiting for ${label}:\n${logs}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}:\n${logs}`);
}
try {
  await waitFor(async () => {
    try { return (await fetch(`${env.PUBLIC_APP_URL}/readyz`)).ok; } catch { return false; }
  }, "readiness");
  const signup = await fetch(`${env.PUBLIC_APP_URL}/api/auth/signup`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "runtime@test.invalid", password: "runtime-smoke-password", workspace: "Runtime Smoke" }),
  });
  assert.equal(signup.status, 200, await signup.text());
  const cookie = signup.headers.get("set-cookie").split(";")[0];
  const request = async (route, body, method = "POST") => {
    const response = await fetch(`${env.PUBLIC_APP_URL}${route}`, { method, headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) });
    const json = await response.json();
    assert(response.ok, `${route}: ${response.status} ${JSON.stringify(json)}`);
    return json;
  };
  const workerEnabled = async () => (await request("/api/platform-workbench/health", undefined, "GET")).workerEnabled;
  assert.equal(await workerEnabled(), true, "Normal startup should report an enabled queue worker");
  const step = (id, action, selector, value, extra = {}) => ({ id, action, selector, value, tag_name: "", timestamp: Date.now(), url: fixtureUrl, source: "test", ...extra });
  const flow = await request("/api/flows", {
    name: "Runtime smoke", source: "test",
    steps: [step("input", "input", "input[name=name]", "Smoke"), step("assert", "assert", "h1", "Ready", { assertion_type: "text_equals" })],
  });
  const browsers = (process.env.SMOKE_BROWSERS || "chromium").split(",");
  for (const browser of browsers) {
    const queued = await request(`/api/flows/${flow.id}/run`, { targetUrl: fixtureUrl, browser, maxAttempts: 1 });
    const run = await waitFor(async () => {
      const current = await db.run.findUnique({ where: { id: queued.id }, include: { stepResults: true } });
      return current?.qualityFinalizedAt ? current : null;
    }, `${browser} run finalization`);
    assert.equal(run.status, "passed", `${browser}: ${JSON.stringify(run)}\n${logs}`);
    assert.equal(run.workerClaimToken, null);
    assert.equal(run.dispatchAttempts, 1);
    assert.equal(run.stepResults.length, 2);
    assert(run.stepResults.every((result) => result.screenshotPath), "run screenshots must survive persistence");
    assert.equal((await fetch(`${env.PUBLIC_APP_URL}/api/runs/${run.id}`, { headers: { Cookie: cookie } })).status, 200);
    console.log(`${browser}: API publish, queued execution, assertion, screenshots, finalization passed.`);
  }

  const mobileConfig = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: "fr-FR", timezoneId: "Europe/Paris", userAgent: "TestImprintMobileSmoke/1.0" };
  const mobile = await request("/api/device-profiles", { name: "Mobile smoke", config: mobileConfig });
  const testEnvironment = await request("/api/environments", { name: "api-smoke", label: "API smoke", baseUrl: fixtureUrl });
  const apiSecret = await request(`/api/environments/${testEnvironment.id}/variables`, { key: "API_TOKEN", value: "runtime-api-secret", isSecret: true });
  const apiStep = step("api-create", "api", "", undefined, { api: { method: "POST", url: "/api/order", headers: { Authorization: "Bearer {{API_TOKEN}}" }, body: '{"name":"Smoke"}', assertions: { status: 201, json: [{ path: "$.id", operator: "equals", value: "order-from-api" }] }, captures: [{ name: "orderId", path: "$.id", secret: false }, { name: "accessToken", path: "$.token" }] } });
  const mobileSteps = [apiStep, step("api-input", "input", "input[name=name]", "{{orderId}}"), step("api-assert", "assert", "input[name=name]", "order-from-api", { assertion_type: "value_equals" }), step("profile-assert", "js", "", 'if(innerWidth!==390 || navigator.maxTouchPoints<1 || navigator.language!=="fr-FR" || Intl.DateTimeFormat().resolvedOptions().timeZone!=="Europe/Paris") throw new Error("Mobile profile was not applied")')];
  const mixedFlow = await request("/api/flows", { name: "API mobile smoke", source: "test", steps: mobileSteps });
  const blockerFlow = await request("/api/flows", { name: "Snapshot queue blocker", source: "test", steps: [step("block", "wait", "", "2000")] });
  const blocker = await request(`/api/flows/${blockerFlow.id}/run`, { targetUrl: fixtureUrl, maxAttempts: 1 });
  await waitFor(async () => (await db.run.findUniqueOrThrow({ where: { id: blocker.id } })).status === "running", "snapshot blocker start");
  const frozen = await request(`/api/flows/${mixedFlow.id}/run`, { environmentId: testEnvironment.id, deviceProfileId: mobile.id, maxAttempts: 1 });
  await request(`/api/flows/${mixedFlow.id}`, { steps: [step("must-not-run", "assert", "#missing", "")] }, "PATCH");
  await request(`/api/device-profiles/${mobile.id}`, { name: "Mobile smoke", config: { ...mobileConfig, viewport: { width: 700, height: 900 }, locale: "en-US" } }, "PATCH");
  await request(`/api/environments/${testEnvironment.id}/variables/${apiSecret.id}`, { value: "rotated-api-secret", isSecret: true }, "PATCH");
  const frozenRun = await waitFor(async () => { const current = await db.run.findUniqueOrThrow({ where: { id: frozen.id }, include: { stepResults: true } }); return current.qualityFinalizedAt ? current : null; }, "frozen API mobile run");
  assert.equal(frozenRun.status, "passed", `${JSON.stringify(frozenRun)}\n${logs}`);
  assert.equal(frozenRun.stepResults.length, 4);
  assert.equal(JSON.parse(frozenRun.deviceConfig).viewport.width, 390);
  const apiEvidence = frozenRun.stepResults.find((result) => result.action === "api").apiResult;
  assert(apiEvidence && !apiEvidence.includes("runtime-api-secret") && !apiEvidence.includes("runtime-captured-token"));
  assert(JSON.parse(frozenRun.executionDefinition).steps.some((entry) => entry.id === "api-create"));
  await request(`/api/device-profiles/${mobile.id}`, { name: "Mobile smoke", config: mobileConfig }, "PATCH");
  await request(`/api/environments/${testEnvironment.id}/variables/${apiSecret.id}`, { value: "runtime-api-secret", isSecret: true }, "PATCH");
  await request(`/api/flows/${mixedFlow.id}`, { steps: mobileSteps }, "PATCH");
  const apiOnly = await request("/api/flows", { name: "API only smoke", source: "test", steps: [apiStep] });
  const apiOnlyQueued = await request(`/api/flows/${apiOnly.id}/run`, { environmentId: testEnvironment.id, maxAttempts: 1 });
  const apiOnlyRun = await waitFor(async () => { const current = await db.run.findUniqueOrThrow({ where: { id: apiOnlyQueued.id }, include: { stepResults: true } }); return current.qualityFinalizedAt ? current : null; }, "API-only execution");
  assert.equal(apiOnlyRun.status, "passed", logs);
  assert.equal(apiOnlyRun.stepResults[0].screenshotPath, null);
  const deviceSuite = await request("/api/suites", { name: "Device matrix smoke" });
  await request(`/api/suites/${deviceSuite.id}/flows`, { flowIds: [apiOnly.id] });
  const matrix = await request(`/api/suites/${deviceSuite.id}/run`, { environmentId: testEnvironment.id, executionConfig: { browsers: ["chromium"], deviceProfileIds: ["desktop", mobile.id], maxAttempts: 1 } });
  assert.equal(matrix.runs.length, 2);
  await waitFor(async () => (await db.run.count({ where: { id: { in: matrix.runs.map((run) => run.id) }, qualityFinalizedAt: { not: null }, status: "passed" } })) === 2, "two-profile device matrix");
  assert.equal(new Set((await db.run.findMany({ where: { id: { in: matrix.runs.map((run) => run.id) } } })).map((run) => run.deviceProfileKey)).size, 2);
  console.log("API-only, API-to-UI captures, redacted evidence, mobile options, frozen flow/env/profile, and device matrix passed.");

  await request("/api/quality/policy", { performanceEnabled: true, accessibilityEnabled: true, performanceBudgets: { lcp: 60_000, cls: 0.1 }, retryLimit: 0 }, "PUT");
  const qualityFlow = await request("/api/flows", { name: "Quality smoke", source: "test", steps: [step("paint", "wait", "", "150")] });
  const checked = await request(`/api/flows/${qualityFlow.id}/run`, { targetUrl: fixtureUrl, browser: "chromium", maxAttempts: 1 });
  const measured = await waitFor(async () => {
    const run = await db.run.findUniqueOrThrow({ where: { id: checked.id } });
    return run.qualityFinalizedAt ? run : null;
  }, "performance and accessibility scan");
  const metrics = JSON.parse(measured.metrics);
  const accessibility = JSON.parse(measured.accessibility);
  assert.equal(typeof metrics.lcp, "number", JSON.stringify(metrics));
  assert.equal(typeof metrics.cls, "number", JSON.stringify(metrics));
  assert.equal(metrics.budgetPassed, true, JSON.stringify(metrics));
  assert.equal(accessibility.violationCount, 0, JSON.stringify(accessibility));
  const verdictResponse = await fetch(`${env.PUBLIC_APP_URL}/api/runs/${checked.id}`, { headers: { Cookie: cookie } });
  assert.equal((await verdictResponse.json()).qualityVerdict.status, "passed");
  await request("/api/quality/policy", { performanceBudgets: { lcp: 0.001 } }, "PUT");
  const budgetFailure = await request(`/api/flows/${qualityFlow.id}/run`, { targetUrl: fixtureUrl, browser: "chromium", maxAttempts: 1 });
  await waitFor(async () => (await db.run.findUniqueOrThrow({ where: { id: budgetFailure.id } })).qualityFinalizedAt, "deliberate performance budget failure");
  const failedVerdictResponse = await fetch(`${env.PUBLIC_APP_URL}/api/runs/${budgetFailure.id}`, { headers: { Cookie: cookie } });
  const failedVerdict = (await failedVerdictResponse.json()).qualityVerdict;
  assert.equal(failedVerdict.status, "failed");
  assert(failedVerdict.reasons.includes("performance_budget_failed"));
  await request("/api/quality/policy", { performanceEnabled: false, accessibilityEnabled: false, performanceBudgets: {} }, "PUT");
  console.log("Real LCP/CLS, accessibility scan, passing quality verdict, and failing performance budget passed.");

  const suite = await request("/api/suites", { name: "Scheduled smoke" });
  await request(`/api/suites/${suite.id}/flows`, { flowIds: [flow.id] });
  const schedule = await request(`/api/suites/${suite.id}/schedules`, {
    name: "Due smoke", targetUrl: fixtureUrl, intervalMinutes: 60,
    nextRunAt: new Date(Date.now() - 1000).toISOString(), webhookUrl: `${fixtureUrl}/webhook`,
  });
  const scheduled = await waitFor(async () => {
    const run = await db.run.findFirst({ where: { suiteScheduleId: schedule.id } });
    return run?.qualityFinalizedAt ? run : null;
  }, "scheduled suite completion");
  assert.equal(scheduled.status, "passed");
  await waitFor(async () => webhookEvents.some((event) => event.event === "suite.run.started" && event.scheduleId === schedule.id), "schedule webhook");
  await db.suiteSchedule.update({ where: { id: schedule.id }, data: { active: false } });
  console.log("Scheduled suite dispatch, execution, and webhook passed.");

  const location = await request("/api/locations", { name: "Private smoke" });
  connector = spawn(process.execPath, ["--import", "tsx", "src/connector/agent.ts"], {
    env: { ...env, TESTIMPRINT_CONNECTOR_API_URL: env.PUBLIC_APP_URL, TESTIMPRINT_CONNECTOR_LOCATION_ID: location.location.id,
      TESTIMPRINT_CONNECTOR_ENROLLMENT_TOKEN: location.enrollmentToken, TESTIMPRINT_CONNECTOR_TOKEN_FILE: path.join(directory, "connector-token"), TESTIMPRINT_CONNECTOR_NAME: "runtime-smoke" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  connectorExited = new Promise((resolve) => connector.once("exit", resolve));
  for (const stream of [connector.stdout, connector.stderr]) stream.on("data", (chunk) => { logs += chunk; });
  await waitFor(async () => (await db.privateLocation.findUniqueOrThrow({ where: { id: location.location.id } })).status === "online", "connector enrollment");
  const privateRun = await request(`/api/flows/${flow.id}/run`, { targetUrl: fixtureUrl, locationId: location.location.id, maxAttempts: 1 });
  const completedPrivate = await waitFor(async () => {
    const run = await db.run.findUniqueOrThrow({ where: { id: privateRun.id }, include: { stepResults: true } });
    return run.qualityFinalizedAt ? run : null;
  }, "private connector execution");
  assert.equal(completedPrivate.status, "passed", logs);
  assert.equal(completedPrivate.executionMode, "private");
  assert.equal(completedPrivate.stepResults.length, 2);
  const privateMobile = await request(`/api/flows/${mixedFlow.id}/run`, { environmentId: testEnvironment.id, deviceProfileId: mobile.id, locationId: location.location.id, maxAttempts: 1 });
  const completedPrivateMobile = await waitFor(async () => { const current = await db.run.findUniqueOrThrow({ where: { id: privateMobile.id }, include: { stepResults: true } }); return current.qualityFinalizedAt ? current : null; }, "private API mobile execution");
  assert.equal(completedPrivateMobile.status, "passed", `${JSON.stringify(completedPrivateMobile)}\n${logs}`);
  assert.equal(completedPrivateMobile.stepResults.length, 4);
  assert.ok(completedPrivateMobile.stepResults.find((result) => result.action === "api")?.apiResult);
  connector.kill("SIGTERM");
  await connectorExited;
  connector = undefined;
  console.log("Private connector enrollment, heartbeat, claim, browser execution, and completion passed.");

  const slow = await request("/api/flows", { name: "Drain smoke", source: "test", steps: [step("wait", "wait", "", "1200")] });
  const running = await request(`/api/flows/${slow.id}/run`, { targetUrl: fixtureUrl, maxAttempts: 1 });
  await waitFor(async () => (await db.run.findUniqueOrThrow({ where: { id: running.id } })).status === "running", "worker start");
  app.kill("SIGTERM");
  const code = await Promise.race([appExited, new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`Shutdown timed out:\n${logs}`)), 15_000).unref())]);
  assert.equal(code, 0, logs);
  const drained = await db.run.findUniqueOrThrow({ where: { id: running.id } });
  assert.equal(drained.status, "passed", `shutdown should drain the active worker: ${logs}`);
  assert(drained.qualityFinalizedAt);
  console.log("Graceful drain passed with Redis disabled.");

  // Restart the disposable database with overdue work. A startup poll would pause
  // the old schedule or claim the queued record before anyone signs in.
  const { workspaceId, userId } = drained;
  const record = { workspaceId, createdById: userId, name: "Rehearsal" };
  await db.labRecord.create({ data: { ...record, kind: "security-scan-schedule", status: "active",
    expiresAt: new Date(0), data: JSON.stringify({ authorized: true, targetId: "retired",
      targetConfigHash: "removed", intervalHours: 24 }) } });
  await db.labRecord.create({ data: { ...record, kind: "quality-lab-job", status: "queued", data: "{}" } });
  const snapshot = () => db.labRecord.findMany({ where: { workspaceId }, orderBy: { id: "asc" } });
  const before = await snapshot();
  const restore = spawn(process.execPath, ["--import", "tsx", "src/server/start.ts"], {
    env: { ...env, TESTIMPRINT_RESTORE_MODE: "1", SECURITY_SCAN_SCHEDULER_DISABLED: "0", QUALITY_LAB_WORKER_DISABLED: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise(resolve => restore.once("exit", resolve));
  for (const stream of [restore.stdout, restore.stderr]) stream.on("data", chunk => { logs += chunk; });
  try {
    await waitFor(async () => {
      try { return (await fetch(env.PUBLIC_APP_URL + "/readyz")).ok; } catch { return false; }
    }, "restore readiness", 45_000, restore);
    await waitFor(() => logs.includes("Restore rehearsal mode active"), "restore mode confirmation", 5_000, restore);
    assert.equal(await workerEnabled(), false, "Restore mode should report a disabled queue worker");
    restore.kill("SIGTERM");
    assert.equal(await Promise.race([exited, new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Restore shutdown timed out")), 15_000).unref())]), 0, logs);
    assert.deepEqual(await snapshot(), before);
    console.log("Worker status matched both starts. Restore rehearsal preserved overdue schedules and queued work.");
  } finally {
    if (restore.exitCode === null) { restore.kill("SIGKILL"); await exited; }
  }
} finally {
  if (connector?.exitCode === null) { connector.kill("SIGKILL"); await connectorExited; }
  if (app.exitCode === null) { app.kill("SIGKILL"); await appExited; }
  await new Promise((resolve) => fixture.close(resolve));
  await db.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
