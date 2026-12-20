import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";

const directory = await mkdtemp(join(tmpdir(), "testimprint-investigation-lab-"));
Object.assign(process.env, { DATABASE_URL: `file:${join(directory, "test.db")}`, AUTH_SECRET: "investigation-test-secret-more-than-32-characters", ENVIRONMENT_SECRET_KEY: "investigation-environment-secret-more-than-32", RUN_QUEUE_WORKER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", NODE_ENV: "test", ANTHROPIC_API_KEY: "", SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots"), ARTIFACT_STORAGE_PROVIDER: "local" });
await writeFile(join(directory, "test.db"), "");
const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env: process.env, encoding: "utf8" });
assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts");
const { app } = await import("../src/server/app.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
let regression = false;
const fixture = createServer((request, response) => {
  if (request.url === "/api/order") { response.writeHead(200, { "Content-Type": "application/json", traceparent: "00-1234567890abcdef1234567890abcdef-1234567890abcdef-01" }); response.end(JSON.stringify({ text: regression ? "declined" : "confirmed" })); return; }
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end('<!doctype html><html><head><style>body{font:16px sans-serif}button{padding:16px}</style></head><body><h1>Investigation fixture</h1><button id="confirm">Pay now</button><button id="unused">Unused control</button><p id="receipt" hidden></p><input type="password" value="private-test-value"><script>function untouched(){return 42}document.querySelector("#confirm").onclick=async()=>{const result=await fetch("/api/order").then(r=>r.json());const receipt=document.querySelector("#receipt");receipt.textContent=result.text;receipt.hidden=false;};</script></body></html>');
});
await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
const targetUrl = `http://127.0.0.1:${fixture.address().port}/checkout`;
const children = new Set();
const logs = new Map();
function worker(runId) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/lib/runner/execute.ts", runId], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child); logs.set(child, "");
  child.stdout.on("data", (value) => logs.set(child, logs.get(child) + value)); child.stderr.on("data", (value) => logs.set(child, logs.get(child) + value));
  const done = new Promise((resolve) => child.once("exit", (code) => { children.delete(child); resolve(code); }));
  return { child, done };
}
async function until(check, description, timeout = 60_000) { const deadline = Date.now() + timeout; while (Date.now() < deadline) { const value = await check(); if (value) return value; await new Promise((resolve) => setTimeout(resolve, 100)); } throw new Error(`Timed out: ${description}\n${[...logs.values()].join("\n").slice(-8000)}`); }
try {
  const owner = await prisma.user.create({ data: { email: "owner@investigation.test", password: "unused", workspace: "Investigation" } });
  const viewer = await prisma.user.create({ data: { email: "viewer@investigation.test", password: "unused", workspace: "Investigation" } });
  const workspace = await prisma.workspace.create({ data: { ownerId: owner.id, name: "Investigation", slug: "investigation" } });
  const other = await prisma.workspace.create({ data: { ownerId: owner.id, name: "Other", slug: "investigation-other" } });
  await prisma.workspaceMember.createMany({ data: [{ workspaceId: workspace.id, userId: owner.id, role: "owner" }, { workspaceId: workspace.id, userId: viewer.id, role: "viewer" }, { workspaceId: other.id, userId: owner.id, role: "owner" }] });
  const token = await createSessionToken(owner.id, workspace.id), readToken = await createSessionToken(viewer.id, workspace.id), otherToken = await createSessionToken(owner.id, other.id);
  async function api(path, method = "GET", body, auth = token) { const response = await app.request(`/api/investigations${path}`, { method, headers: { Cookie: `session=${auth}`, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json() }; }
  const steps = [{ id: "pay", action: "click", selector: "#confirm" }, { id: "ready", action: "wait", selector: "#receipt" }, { id: "verify", action: "assert", selector: "#receipt", assertion_type: "text_equals", value: "confirmed" }].map((step) => ({ ...step, tag_name: "", source: "manual", timestamp: 0, url: targetUrl }));
  const flow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Investigate checkout", steps: JSON.stringify(steps), stepCount: steps.length } });
  assert.equal((await api("/sessions", "POST", { flowId: flow.id, targetUrl }, readToken)).status, 403);
  const started = await api("/sessions", "POST", { flowId: flow.id, targetUrl }); assert.equal(started.status, 201, JSON.stringify(started.body));
  const sessionId = started.body.session.id, runId = started.body.runId;
  const execution = worker(runId);
  const paused = await until(async () => { const result = await api(`/sessions/${sessionId}`); return result.body.status === "paused" && result.body.data.cursor?.index === 0 && result.body.data.screenshot ? result.body : null; }, "debug pause before first action and retained viewport");
  assert(!JSON.stringify(paused).includes("workerClaimHash")); assert(paused.data.screenshot?.startsWith("data:image/jpeg;base64,"));
  assert.equal((await api(`/sessions/${sessionId}`, "GET", undefined, otherToken)).status, 404);
  assert.equal((await api(`/sessions/${sessionId}/commands`, "POST", { version: paused.version - 1, kind: "resume" })).status, 409);
  assert.equal((await api(`/sessions/${sessionId}/commands`, "POST", { version: paused.version, kind: "probe", selector: "#confirm" })).status, 200);
  const probed = await until(async () => { const result = await api(`/sessions/${sessionId}`); return result.body.data.probe?.count === 1 ? result.body : null; }, "read-only selector probe");
  await api(`/sessions/${sessionId}/commands`, "POST", { version: probed.version, kind: "step" });
  const next = await until(async () => { const result = await api(`/sessions/${sessionId}`); return result.body.data.cursor?.index === 1 && result.body.status === "paused" ? result.body : null; }, "single-step pauses before the next action");
  await api(`/sessions/${sessionId}/commands`, "POST", { version: next.version, kind: "resume" });
  assert.equal(await execution.done, 0, logs.get(execution.child));
  const finished = await prisma.run.findUniqueOrThrow({ where: { id: runId } }); assert.equal(finished.status, "passed", logs.get(execution.child));
  const coverage = await api(`/coverage/${runId}`); assert.equal(coverage.status, 200); assert.equal(coverage.body.available, true); assert(coverage.body.telemetry.routes.includes(targetUrl)); assert(coverage.body.telemetry.controls.some((control) => control.key === "#confirm" && control.used)); assert(coverage.body.telemetry.controls.some((control) => control.key === "#unused" && !control.used)); assert(coverage.body.telemetry.code.files.some((file) => file.functions > file.executedFunctions));
  assert.equal((await api("/coverage/catalog", "POST", { flowId: flow.id, routes: [targetUrl, `${targetUrl}/missing`], endpoints: [] })).status, 201);
  assert.deepEqual((await api(`/coverage/${runId}`)).body.missing.routes, [`${targetUrl}/missing`]);
  assert.equal((await api("/traces/import", "POST", { runId, spans: [{ traceId: "1234567890abcdef1234567890abcdef", spanId: "abcdef1234567890", service: "orders", operation: "database insert", durationMs: 12, status: "ok" }] })).status, 201);
  const traces = await api(`/traces/${runId}`); assert(traces.body.correlations.some((trace) => trace.spans.some((span) => span.operation === "database insert")));
  assert.equal((await api("/traces/import", "POST", { runId, spans: [] }, otherToken)).status, 400);
  regression = true;
  const failing = await prisma.run.create({ data: { workspaceId: workspace.id, userId: owner.id, flowId: flow.id, targetUrl, environment: finished.environment, browser: finished.browser, deviceConfig: finished.deviceConfig, deviceProfileKey: finished.deviceProfileKey, executionDefinition: finished.executionDefinition, definitionRevisionId: finished.definitionRevisionId, environmentSnapshot: finished.environmentSnapshot, parameters: "{}", maxAttempts: 1 } });
  const failure = worker(failing.id); assert.equal(await failure.done, 0, logs.get(failure.child));
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: failing.id } })).status, "failed");
  const comparison = await api(`/workbench/${failing.id}`); assert.equal(comparison.body.available, true); assert.equal(comparison.body.baselineRunId, runId); assert(comparison.body.firstDifference); assert.equal(comparison.body.pairs.length, 3); assert.equal(comparison.body.incompleteBeforeDifference, false);
  regression = false;
  const experiment = await api("/experiments", "POST", { runId: failing.id, repetitions: 2, latencyMs: 150 }); assert.equal(experiment.status, 201);
  const inputs = experiment.body.data.runIds; assert.equal(inputs.length, 4);
  for (const input of inputs) { const frozen = await prisma.run.findUniqueOrThrow({ where: { id: input.id } }); assert.equal(frozen.executionDefinition, failing.executionDefinition); assert.equal(frozen.environmentSnapshot, failing.environmentSnapshot); assert.equal(frozen.maxAttempts, 1); assert.equal(JSON.parse(frozen.parameters).__testimprint.debugSessionId, undefined); const repeated = worker(input.id); assert.equal(await repeated.done, 0, logs.get(repeated.child)); }
  const report = await api(`/experiments/${experiment.body.id}`); assert.equal(report.body.data.complete, true); assert.equal(report.body.data.results.length, 4); assert.equal(report.body.data.cohorts.length, 2); assert(report.body.data.cohorts.every((cohort) => cohort.passed === 2), JSON.stringify(report.body));
  console.log("Investigation Lab passed: real worker pause/probe/step/resume, fenced frozen runs, canonical snapshot alignment/first difference, observed controls/code/endpoints, trace correlation, controlled latency cohorts, viewer denial, workspace isolation and optimistic conflicts.");
} finally {
  await Promise.all([...children].map((child) => new Promise((resolve) => { const timer = setTimeout(() => child.kill("SIGKILL"), 3000); child.once("exit", () => { clearTimeout(timer); resolve(); }); child.kill("SIGTERM"); })));
  await new Promise((resolve) => fixture.close(resolve));
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
