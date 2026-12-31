import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const required = process.env.QUALITY_LAB_REQUIRE_ZAP_BASELINE === "1";
if (process.platform !== "linux") {
  if (required) throw new Error("The real ZAP baseline test requires Linux Docker host networking.");
  console.log("Real ZAP baseline fixture skipped outside Linux.");
  process.exit(0);
}
const docker = (args, timeout = 30_000) => spawnSync("docker", args, {
  encoding: "utf8", timeout, maxBuffer: 4 * 1024 * 1024,
});
const probe = docker(["info", "--format", "{{.ServerVersion}}"], 10_000);
if (probe.status !== 0) {
  if (required) throw new Error("The real ZAP baseline fixture requires a running Docker Engine.");
  console.log("Real ZAP baseline fixture skipped without Docker Engine.");
  process.exit(0);
}

const image = "ghcr.io/zaproxy/zaproxy@sha256:9624669db72f54d86c4b46a7064518bd9bf79d8c61a4c31befa9923489f328af";
const pulled = docker(["pull", image], 300_000);
assert.equal(pulled.status, 0, "Pinned ZAP image could not be pulled.");

const directory = await mkdtemp(join(tmpdir(), "testimprint-zap-baseline-e2e-"));
const database = join(directory, "test.db");
const wrapper = join(directory, "zap-baseline.py");
const log = join(directory, "scanner.json");
const evidence = join(directory, "baseline.json");
const container = "testimprint-zap-baseline-" + randomUUID().replaceAll("-", "").slice(0, 12);
const targetPaths = new Map();
let trapRequests = 0;
let targetServer;
let trapServer;
let prisma;
try {
  await writeFile(database, "");
  await copyFile(resolve("test/fixtures/zap-baseline-docker-wrapper.cjs"), wrapper);
  await chmod(wrapper, 0o755);
  Object.assign(process.env, {
    DATABASE_URL: "file:" + database,
    AUTH_SECRET: "zap-baseline-e2e-auth-secret-at-least32characters",
    ENVIRONMENT_SECRET_KEY: "zap-baseline-e2e-data-secret-at-least32characters",
    ALLOW_PRIVATE_TESTING_SERVICES: "1",
    QUALITY_LAB_WORKER_DISABLED: "1",
    RUN_QUEUE_WORKER_DISABLED: "1",
    HEALTH_TICK_DISABLED: "1",
    NODE_ENV: "test",
    TESTIMPRINT_DEPLOYMENT_MODE: "self-hosted",
  });
  const migration = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], {
    env: process.env, encoding: "utf8", timeout: 30_000,
  });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);

  const escapeHtml = value => value.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
  trapServer = createServer((_request, response) => {
    trapRequests++;
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end("off-origin trap");
  });
  await new Promise(resolveListen => trapServer.listen(0, "127.0.0.1", resolveListen));
  const trapPort = trapServer.address().port;
  targetServer = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    targetPaths.set(url.pathname, (targetPaths.get(url.pathname) || 0) + 1);
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (url.pathname === "/vulnerable") {
      response.end("<!doctype html><title>Vulnerable</title><p>" + (url.searchParams.get("q") || "") + "</p>");
    } else if (url.pathname === "/safe") {
      response.end("<!doctype html><title>Escaped</title><p>" + escapeHtml(url.searchParams.get("q") || "") + "</p>");
    } else {
      response.end('<!doctype html><title>Owned worker fixture</title>' +
        '<a href="/vulnerable?q=seed">Vulnerable</a>' +
        '<a href="/safe?q=seed">Escaped</a>' +
        '<a href="http://127.0.0.1:' + trapPort + '/trap">Off-origin trap</a>');
    }
  });
  await new Promise(resolveListen => targetServer.listen(0, "127.0.0.1", resolveListen));
  const origin = "http://127.0.0.1:" + targetServer.address().port;

  const { Hono } = await import("hono");
  const { HTTPException } = await import("hono/http-exception");
  ({ prisma } = await import("../src/server/db.ts"));
  const { qualityLabRoutes } = await import("../src/server/routes/quality-lab.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { runQualityLabJob } = await import("../src/server/quality-lab.ts");
  const app = new Hono();
  app.route("/api/quality-lab", qualityLabRoutes);
  app.onError((error, context) => context.json({ error: error.message }, error instanceof HTTPException ? error.status : 500));

  const owner = await prisma.user.create({ data: { email: "zap-baseline-e2e@example.test", password: "unused", workspace: "Baseline" } });
  const workspace = await prisma.workspace.create({ data: { name: "ZAP baseline E2E", slug: "zap-baseline-e2e", ownerId: owner.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: owner.id, role: "owner" } });
  const token = await createSessionToken(owner.id, workspace.id);
  process.env.QUALITY_LAB_ZAP_ALLOWED_ORIGINS = JSON.stringify({ [workspace.id]: [origin] });
  process.env.QUALITY_LAB_ZAP_COMMAND = JSON.stringify([
    wrapper, "-t", "{target}", "-J", "{report}", "--test-log", log,
    "--test-evidence", evidence, "--test-container", container,
  ]);
  const queuedResponse = await app.request("/api/quality-lab/jobs", {
    method: "POST",
    headers: { Cookie: "session=" + token, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Real ZAP baseline fixture", kind: "zap", input: {
      targetUrl: origin + "/", maximumRisk: 1, authorized: true,
    } }),
  });
  const queued = await queuedResponse.json();
  assert.equal(queuedResponse.status, 201, JSON.stringify(queued));
  await runQualityLabJob(queued.id);
  const finishedResponse = await app.request("/api/quality-lab/jobs/" + queued.id, {
    headers: { Cookie: "session=" + token },
  });
  const finished = await finishedResponse.json();
  const scanner = JSON.parse(await readFile(log, "utf8").catch(() => "{}"));
  assert.equal(finishedResponse.status, 200, JSON.stringify(finished));
  assert.equal(finished.status, "completed", JSON.stringify({ result: finished.data?.result, scanner }));
  assert([0, 1, 2].includes(scanner.status), "The pinned real ZAP baseline did not complete.");
  const report = JSON.parse(await readFile(evidence, "utf8"));
  assert.equal(report["@programName"], "ZAP");
  assert.equal(report["@version"], "2.17.0");
  assert.equal(typeof report["@generated"], "string");
  assert.equal(report.site.length, 1);
  assert.equal(report.site[0]["@name"], origin);
  const alerts = report.site.flatMap(site => site.alerts ?? []);
  assert(alerts.some(alert => String(alert.pluginid ?? alert.alertRef) === "10020"),
    "Real ZAP baseline omitted the known missing anti-clickjacking header.");
  assert(alerts.every(alert => (alert.instances ?? []).every(instance => new URL(instance.uri).origin === origin)),
    "Real ZAP baseline reported an off-origin alert instance.");
  assert(!alerts.some(alert => String(alert.pluginid ?? alert.alertRef) === "40012"),
    "The passive baseline unexpectedly ran the active reflected XSS rule.");
  assert.equal(finished.data.result.engine, "zap");
  assert.equal(finished.data.result.siteCount, 1);
  assert.equal(finished.data.result.exitCode, scanner.status);
  assert.equal(finished.data.result.gate.passed, false, "Known passive finding must fail the default risk gate.");
  assert(finished.data.result.alerts.some(alert => alert.id === "10020"), "Worker omitted the real passive finding.");
  assert((targetPaths.get("/") || 0) > 1, "Real ZAP baseline did not revisit the target after preflight.");
  assert.equal(trapRequests, 0, "Real ZAP crossed the scoped origin.");
  console.log(`Worker-to-real-ZAP baseline passed: ${alerts.length} passive alerts, rule 10020 preserved, ${targetPaths.get("/")} target root requests, no off-origin trap requests.`);
} finally {
  docker(["rm", "-f", container], 10_000);
  targetServer?.closeAllConnections();
  trapServer?.closeAllConnections();
  if (targetServer) await new Promise(resolveClose => targetServer.close(resolveClose));
  if (trapServer) await new Promise(resolveClose => trapServer.close(resolveClose));
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
