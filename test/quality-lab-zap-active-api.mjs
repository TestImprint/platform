import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "testimprint-zap-active-api-"));
const database = join(directory, "test.db");
await writeFile(database, "");
Object.assign(process.env, {
  DATABASE_URL: `file:${database}`,
  AUTH_SECRET: "zap-active-api-test-secret-at-least32characters",
  ENVIRONMENT_SECRET_KEY: "zap-active-api-encryption-at-least32characters",
  ALLOW_PRIVATE_TESTING_SERVICES: "1",
  QUALITY_LAB_WORKER_DISABLED: "1",
  RUN_QUEUE_WORKER_DISABLED: "1",
  HEALTH_TICK_DISABLED: "1",
  NODE_ENV: "test",
});
const migration = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], { env: process.env, encoding: "utf8" });
assert.equal(migration.status, 0, migration.stderr);

const { Hono } = await import("hono");
const { HTTPException } = await import("hono/http-exception");
const { prisma } = await import("../src/server/db.ts");
const { qualityLabRoutes } = await import("../src/server/routes/quality-lab.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const { runQualityLabJob, createQualityLabJob } = await import("../src/server/quality-lab.ts");
const { qualityEngineCapabilities } = await import("../src/lib/quality-lab/runtime.ts");
const app = new Hono();
app.route("/api/quality-lab", qualityLabRoutes);
app.onError((error, context) => context.json({ error: error.message }, error instanceof HTTPException ? error.status : 500));

let requests = 0;
const servers = [];
const originByScenario = {};
for (const scenario of ["safe", "vulnerable", "missing", "failed", "wrong-origin", "no-site-name", "no-metadata", "malformed", "preflight-404", "slow"]) {
  const server = createServer((_request, response) => {
    requests++;
    response.writeHead(scenario === "preflight-404" ? 404 : 200, { "Content-Type": "text/html" });
    response.end("<!doctype html><title>Owned active scan adapter fixture</title>");
  });
  await new Promise(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
  servers.push(server);
  originByScenario[`/${scenario}`] = `http://127.0.0.1:${server.address().port}`;
}
const origin = originByScenario["/safe"];
const scenarioByOrigin = Object.fromEntries(Object.entries(originByScenario).map(([scenario, value]) => [value, scenario]));
const commandPath = join(directory, "zap-full-scan.py");
const invocationLog = join(directory, "invocations.log");
const script = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv;
const target = args[args.indexOf("-t") + 1];
const report = args[args.indexOf("-J") + 1];
const scenario = ${JSON.stringify(scenarioByOrigin)}[new URL(target).origin];
fs.appendFileSync(${JSON.stringify(invocationLog)}, target + "\\n");
if (scenario === "/failed") process.exit(3);
if (scenario === "/missing") process.exit(0);
const vulnerable = scenario === "/vulnerable" || scenario === "/slow";
const site = { "@name": scenario === "/wrong-origin" ? "http://unapproved.example" : new URL(target).origin,
  alerts: vulnerable ? [{ pluginid: "40012", name: "Cross Site Scripting (Reflected)", riskcode: "3",
    confidence: "High", instances: [{ uri: target, attack: "PRIVATE_ATTACK_PROBE" }] }] : [] };
if (scenario === "/malformed") site.alerts = [{ riskcode: null, instances: [] }];
if (scenario === "/no-site-name") delete site["@name"];
const document = { "@programName": "ZAP", "@version": "2.17.0", "@generated": "Sun, 20 Dec 2026 12:00:00", site: [site] };
if (scenario === "/no-metadata") delete document["@generated"];
fs.writeFileSync(report, JSON.stringify(document));
if (scenario === "/slow") {
  process.on("SIGTERM", () => setTimeout(() => process.exit(0), 100));
  setTimeout(() => process.exit(0), 2000);
} else process.exit(vulnerable ? 1 : 0);
`;
await writeFile(commandPath, script);
await chmod(commandPath, 0o755);
const activeCommand = JSON.stringify([commandPath, "-t", "{target}", "-J", "{report}"]);
const activeJob = (scenario, extra = {}) => ({ name: `Active ${scenario}`, kind: "zap-active", input: {
  targetUrl: originByScenario[scenario] + "/", maximumRisk: 1, authorized: true, activeAuthorized: true, ...extra,
} });

try {
  const owner = await prisma.user.create({ data: { email: "active-owner@lab.test", password: "unused", workspace: "Active" } });
  const editor = await prisma.user.create({ data: { email: "active-editor@lab.test", password: "unused", workspace: "Active" } });
  const viewer = await prisma.user.create({ data: { email: "active-viewer@lab.test", password: "unused", workspace: "Active" } });
  const workspace = await prisma.workspace.create({ data: { name: "Active", slug: "active-api-test", ownerId: owner.id } });
  const foreign = await prisma.workspace.create({ data: { name: "Foreign", slug: "foreign-active-api-test", ownerId: owner.id } });
  const member = await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: owner.id, role: "owner" } });
  await prisma.workspaceMember.createMany({ data: [
    { workspaceId: workspace.id, userId: editor.id, role: "editor" },
    { workspaceId: workspace.id, userId: viewer.id, role: "viewer" },
    { workspaceId: foreign.id, userId: owner.id, role: "owner" },
  ] });
  const token = await createSessionToken(owner.id, workspace.id);
  const editorToken = await createSessionToken(editor.id, workspace.id);
  const viewerToken = await createSessionToken(viewer.id, workspace.id);
  const foreignToken = await createSessionToken(owner.id, foreign.id);
  async function api(path, body, expected, session = token) {
    const response = await app.request(`/api/quality-lab${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Cookie: `session=${session}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  const invocations = async () => (await readFile(invocationLog, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).length;
  assert.equal((await api("/", undefined, 200)).capabilities.zapActive.configured, false);
  process.env.QUALITY_LAB_ZAP_COMMAND = JSON.stringify([commandPath, "-t", "{target}", "-J", "{report}"]);
  process.env.QUALITY_LAB_ZAP_ALLOWED_ORIGINS = JSON.stringify({ [workspace.id]: [origin] });
  assert.equal((await api("/", undefined, 200)).capabilities.zapActive.configured, false, "Passive ZAP settings must not enable active scanning.");
  process.env.QUALITY_LAB_ZAP_ACTIVE_COMMAND = activeCommand;
  process.env.QUALITY_LAB_ZAP_ACTIVE_ALLOWED_ORIGINS = JSON.stringify({ [workspace.id]: Object.values(originByScenario) });
  assert.equal((await api("/", undefined, 200)).capabilities.zapActive.configured, true);
  assert.equal((await api("/", undefined, 200, foreignToken)).capabilities.zapActive.configured, false);
  for (const malformed of [
    [commandPath, commandPath, "-t", "{target}", "-J", "{report}"],
    ["-t", "{target}", commandPath, "-J", "{report}"],
    ["sh", "-c", "echo noop", commandPath, "-t", "{target}", "-J", "{report}"],
  ]) {
    process.env.QUALITY_LAB_ZAP_ACTIVE_COMMAND = JSON.stringify(malformed);
    assert.equal((await api("/", undefined, 200)).capabilities.zapActive.configured, false);
    await api("/jobs", activeJob("/safe"), 409);
  }
  process.env.QUALITY_LAB_ZAP_ACTIVE_COMMAND = activeCommand;
  await api("/jobs", activeJob("/safe"), 403, editorToken);
  await api("/jobs", activeJob("/safe"), 403, viewerToken);
  await api("/jobs", activeJob("/safe"), 404, foreignToken);
  await api("/jobs", activeJob("/safe", { authorized: false }), 400);
  await api("/jobs", activeJob("/safe", { activeAuthorized: false }), 400);
  await api("/jobs", { ...activeJob("/safe"), kind: "zap", input: { ...activeJob("/safe").input } }, 400);
  await api("/jobs", activeJob("/safe", { targetUrl: `${origin}/nested` }), 400);
  await api("/jobs", activeJob("/safe", { targetUrl: `${origin}/safe?q=one` }), 400);
  assert.equal(await invocations(), 0, "Invalid requests must not dispatch the engine.");

  const vulnerable = await api("/jobs", activeJob("/vulnerable"), 201);
  process.env.QUALITY_LAB_ZAP_COMMAND = JSON.stringify(["unconfigured-baseline"]);
  process.env.QUALITY_LAB_ZAP_ALLOWED_ORIGINS = "{}";
  await runQualityLabJob(vulnerable.id);
  const measured = await api(`/jobs/${vulnerable.id}`, undefined, 200);
  assert.equal(measured.status, "completed", JSON.stringify(measured.data.result));
  assert.equal(measured.data.result.engine, "zap");
  assert.equal(measured.data.result.mode, "active");
  assert.equal(measured.data.result.gate.passed, false);
  assert(measured.data.result.alerts.some(alert => alert.id === "40012"));
  assert(!JSON.stringify(measured).includes("PRIVATE_ATTACK_PROBE"), "Raw attack details must stay out of public results.");
  const safe = await api("/jobs", activeJob("/safe"), 201);
  await runQualityLabJob(safe.id);
  const safeResult = await api(`/jobs/${safe.id}`, undefined, 200);
  assert.equal(safeResult.status, "completed");
  assert.equal(safeResult.data.result.mode, "active");
  assert.equal(safeResult.data.result.alerts.length, 0);
  assert.equal(safeResult.data.result.gate.passed, false, "A zero-alert traditional report cannot prove active coverage.");
  assert.equal(await invocations(), 2);

  for (const path of ["/missing", "/failed", "/wrong-origin", "/no-site-name", "/no-metadata", "/malformed"]) {
    const queued = await api("/jobs", activeJob(path), 201);
    await runQualityLabJob(queued.id);
    const failed = await api(`/jobs/${queued.id}`, undefined, 200);
    assert.equal(failed.status, "error", `A ${path} engine outcome must fail closed.`);
    assert.equal(failed.data.result.gate.passed, false);
  }
  const priorInvocations = await invocations();
  const unreachable = await api("/jobs", activeJob("/preflight-404"), 201);
  await runQualityLabJob(unreachable.id);
  const preflightFailed = await api(`/jobs/${unreachable.id}`, undefined, 200);
  assert.equal(preflightFailed.status, "error");
  assert.equal(preflightFailed.data.result.mode, undefined);
  assert.equal(await invocations(), priorInvocations, "Failed target preflight must stop engine dispatch.");
  const drift = await api("/jobs", activeJob("/safe"), 201);
  process.env.QUALITY_LAB_ZAP_ACTIVE_ALLOWED_ORIGINS = JSON.stringify({ [workspace.id]: [...Object.values(originByScenario), "http://127.0.0.1:1"] });
  await runQualityLabJob(drift.id);
  assert.equal((await api(`/jobs/${drift.id}`, undefined, 200)).status, "error");
  assert.equal(await invocations(), priorInvocations, "Changed active allowlist must stop dispatch.");
  process.env.QUALITY_LAB_ZAP_ACTIVE_ALLOWED_ORIGINS = JSON.stringify({ [workspace.id]: Object.values(originByScenario) });
  const commandDrift = await api("/jobs", activeJob("/safe"), 201);
  process.env.QUALITY_LAB_ZAP_ACTIVE_COMMAND = JSON.stringify([commandPath, "-t", "{target}", "-J", "{report}", "-s"]);
  await runQualityLabJob(commandDrift.id);
  assert.equal((await api(`/jobs/${commandDrift.id}`, undefined, 200)).status, "error");
  assert.equal(await invocations(), priorInvocations, "Changed active command must stop dispatch.");
  process.env.QUALITY_LAB_ZAP_ACTIVE_COMMAND = activeCommand;
  const revoked = await api("/jobs", activeJob("/safe"), 201);
  await prisma.workspaceMember.update({ where: { id: member.id }, data: { role: "viewer" } });
  await runQualityLabJob(revoked.id);
  assert.equal((await api(`/jobs/${revoked.id}`, undefined, 200)).status, "error");
  assert.equal(await invocations(), priorInvocations, "Revoked creator permission must stop dispatch.");
  await prisma.workspaceMember.update({ where: { id: member.id }, data: { role: "owner" } });
  const cancel = await api("/jobs", activeJob("/safe"), 201);
  await api(`/jobs/${cancel.id}/cancel`, { version: cancel.version }, 403, editorToken);
  await api(`/jobs/${cancel.id}/cancel`, { version: cancel.version }, 200);
  assert.equal(await invocations(), priorInvocations);
  const slow = await api("/jobs", activeJob("/slow"), 201);
  const executing = runQualityLabJob(slow.id);
  for (let attempt = 0; attempt < 100 && await invocations() === priorInvocations; attempt++) {
    await new Promise(resolveWait => setTimeout(resolveWait, 20));
  }
  assert.equal(await invocations(), priorInvocations + 1, "Slow engine did not start.");
  const running = await api(`/jobs/${slow.id}`, undefined, 200);
  await api(`/jobs/${slow.id}/cancel`, { version: running.version }, 200);
  await executing;
  const interrupted = await api(`/jobs/${slow.id}`, undefined, 200);
  assert.equal(interrupted.status, "cancelled");
  assert.equal(interrupted.data.cleanupRequired, true);
  assert.equal(interrupted.data.result.mode, undefined, "Cancelled scan cannot publish active success from an already written report.");

  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "hosted";
  assert.equal(qualityEngineCapabilities(workspace.id).zapActive.configured, false);
  await assert.rejects(createQualityLabJob(workspace.id, owner.id, activeJob("/safe")), error => error.status === 404);
  delete process.env.TESTIMPRINT_DEPLOYMENT_MODE;
  assert(requests >= 4, "Accepted adapter jobs must preflight the owned target.");
  console.log("Active ZAP API contract passed: consent, permissions, workspace scope, config drift, fail-closed reports, and hosted denial.");
} finally {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise(resolveClose => server.close(resolveClose));
  }
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
