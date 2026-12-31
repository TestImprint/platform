import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "testimprint-network-api-"));
const database = join(directory, "test.db");
await writeFile(database, "");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, NODE_ENV: "test", QUALITY_LAB_WORKER_DISABLED: "1",
  RUN_QUEUE_WORKER_DISABLED: "1", HEALTH_TICK_DISABLED: "1",
  AUTH_SECRET: "security-network-test-secret-at-least32characters",
  ENVIRONMENT_SECRET_KEY: "security-network-encryption-at-least32characters",
});
const migration = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], {
  env: process.env, encoding: "utf8",
});
assert.equal(migration.status, 0, migration.stderr);

const { Hono } = await import("hono");
const { HTTPException } = await import("hono/http-exception");
const { prisma } = await import("../src/server/db.ts");
const { qualityRoutes } = await import("../src/server/routes/quality.ts");
const { qualityLabRoutes } = await import("../src/server/routes/quality-lab.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const { requiredApiScope } = await import("../src/server/authorization.ts");
const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
const { runQualityLabJob } = await import("../src/server/quality-lab.ts");
const app = new Hono();
app.route("/api/quality", qualityRoutes);
app.route("/api/quality-lab", qualityLabRoutes);
app.onError((error, c) => c.json({ error: error.message }, error instanceof HTTPException ? error.status : 500));
assert.equal(requiredApiScope("POST", "/api/quality/security-scans"), "admin");
assert.equal(requiredApiScope("POST", "/api/quality/security-scans/one/cancel"), "admin");
assert.equal(requiredApiScope("PATCH", "/api/quality/security-schedules/one"), "admin");

const sockets = new Set();
const fixture = createServer(socket => socket.end());
fixture.on("connection", socket => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
});
await new Promise(resolveListen => fixture.listen(0, "127.0.0.1", resolveListen));
const port = fixture.address().port;
let hits = 0;
fixture.on("connection", () => hits++);

try {
  async function account(name, role = "owner", workspaceId) {
    const user = await prisma.user.create({ data: {
      name, email: name + "@network.test", password: "", workspace: "Fixture",
    } });
    const workspace = workspaceId ? { id: workspaceId } : await prisma.workspace.create({ data: {
      name: "Fixture " + name, slug: "network-" + name, ownerId: user.id,
    } });
    await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role } });
    return { workspaceId: workspace.id, userId: user.id, token: await createSessionToken(user.id, workspace.id) };
  }
  const owner = await account("owner");
  const viewer = await account("viewer", "viewer", owner.workspaceId);
  const foreign = await account("foreign");
  async function key(scope) {
    const token = `qvk_network_${scope}_fixture`;
    await prisma.apiKey.create({ data: {
      name: scope, userId: owner.userId, workspaceId: owner.workspaceId,
      tokenHash: hashOpaqueToken(token), prefix: token.slice(0, 10), scopes: JSON.stringify([scope]),
    } });
    return { token };
  }
  const writeKey = await key("write");
  const adminKey = await key("admin");
  const target = { id: "fixture", name: "127.0.0.1", host: "127.0.0.1", ports: [port], tlsPorts: [] };
  process.env.QUALITY_LAB_NETWORK_TARGETS = JSON.stringify({ [owner.workspaceId]: [target] });

  async function api(path, { as = owner, method = "GET", body, status = 200 } = {}) {
    const response = await app.request("http://localhost" + path, {
      method, headers: { Authorization: "Bearer " + as.token, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(value)}`);
    return value;
  }

  const capabilities = await api("/api/quality/security-scans/capabilities");
  const { configHash } = capabilities.targets[0];
  assert.match(configHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(capabilities.targets, [{ id: target.id, name: target.name, host: target.host, ports: [port], configHash }]);
  assert.deepEqual((await api("/api/quality/security-scans/capabilities", { as: foreign })).targets, []);
  const launch = { targetId: target.id, authorized: true };
  await api("/api/quality/security-scans", { method: "POST", body: { ...launch, targetConfigHash: "f".repeat(64) }, status: 409 });
  await api("/api/quality/security-scans", { as: viewer, method: "POST", body: launch, status: 403 });
  await api("/api/quality/security-scans", { as: foreign, method: "POST", body: launch, status: 404 });
  await api("/api/quality/security-scans", { method: "POST", body: { targetId: target.id }, status: 400 });
  await api("/api/quality/security-scans", { method: "POST", body: { ...launch, ports: [22] }, status: 400 });
  await api("/api/quality/security-scans", { as: writeKey, method: "POST", body: launch, status: 403 });
  await api("/api/quality-lab/jobs", { as: viewer, method: "POST", body: {
    kind: "network-scan", name: "Bypass", input: launch,
  }, status: 403 });

  const adminQueued = (await api("/api/quality/security-scans", { as: adminKey,
    method: "POST", body: launch, status: 201 })).scan;
  await api("/api/quality/security-scans/" + adminQueued.id + "/cancel", {
    as: writeKey, method: "POST", body: { version: adminQueued.version }, status: 403,
  });
  assert.equal((await api("/api/quality/security-scans/" + adminQueued.id + "/cancel", {
    as: adminKey, method: "POST", body: { version: adminQueued.version },
  })).scan.status, "canceled");

  const queued = (await api("/api/quality/security-scans", {
    method: "POST", body: { ...launch, targetConfigHash: configHash }, status: 201,
  })).scan;
  assert.equal(queued.status, "queued");
  assert.equal((await api("/api/quality/security-scans", { as: foreign })).scans.length, 0);
  await runQualityLabJob(queued.id);
  const finished = (await api("/api/quality/security-scans/" + queued.id)).scan;
  assert.equal(finished.status, "completed");
  assert.equal(finished.summary.openPorts, 1);
  assert.equal(finished.summary.findings, 0);
  assert.equal(finished.summary.coverageComplete, true);
  assert.equal(finished.observations[0].status, "open");
  assert(hits >= 1);
  assert(finished.reportId);
  assert.equal((await api("/api/quality/security-scans/" + queued.id, { as: foreign, status: 404 })).error, "Lab record not found.");
  const reports = (await api("/api/quality/security-reports")).reports;
  const report = reports.find(row => row.id === finished.reportId);
  assert.equal(report.format, "network");
  assert.equal(report.status, "passed");
  assert.equal(report.coverageComplete, true);
  assert.equal(report.total, 0);
  assert.equal(report.hostCount, 1);
  assert(!JSON.stringify(report).includes(target.host));

  process.env.QUALITY_LAB_NETWORK_TARGETS = JSON.stringify({ [owner.workspaceId]: [{ ...target, tlsPorts: [port] }] });
  await api("/api/quality/security-scans", { method: "POST", body: { ...launch, targetConfigHash: configHash }, status: 409 });
  const incomplete = (await api("/api/quality/security-scans", { method: "POST", body: launch, status: 201 })).scan;
  await runQualityLabJob(incomplete.id);
  const unavailable = (await api("/api/quality/security-scans/" + incomplete.id)).scan;
  assert.equal(unavailable.observations[0].tls.status, "unavailable");
  assert.equal(unavailable.summary.coverageComplete, false);
  const incompleteReport = (await api("/api/quality/security-reports")).reports.find(row => row.id === unavailable.reportId);
  assert.equal(incompleteReport.coverageComplete, false);
  assert.equal(incompleteReport.status, "reported", "Unavailable TLS evidence cannot produce a passing report");
  const { compareReports } = await import("../src/lib/security-center.ts");
  assert.match(compareReports(incompleteReport, report).reason, /Incomplete coverage/);

  const toCancel = (await api("/api/quality/security-scans", { method: "POST", body: launch, status: 201 })).scan;
  await api("/api/quality-lab/jobs/" + toCancel.id + "/cancel", {
    method: "POST", body: { version: toCancel.version }, status: 403,
  });
  await api("/api/quality/security-scans/" + toCancel.id + "/cancel", {
    as: viewer, method: "POST", body: { version: toCancel.version }, status: 403,
  });
  const canceled = (await api("/api/quality/security-scans/" + toCancel.id + "/cancel", {
    method: "POST", body: { version: toCancel.version },
  })).scan;
  assert.equal(canceled.status, "canceled");
  assert.equal(canceled.reportId, undefined);

  const drift = (await api("/api/quality/security-scans", { method: "POST", body: launch, status: 201 })).scan;
  process.env.QUALITY_LAB_NETWORK_TARGETS = JSON.stringify({ [owner.workspaceId]: [{ ...target, ports: [port, 65000], tlsPorts: [port] }] });
  const beforeDrift = hits;
  await runQualityLabJob(drift.id);
  const drifted = (await api("/api/quality/security-scans/" + drift.id)).scan;
  assert.equal(drifted.status, "failed");
  assert.equal(drifted.reportId, undefined);
  assert.equal(hits, beforeDrift, "Changed target configuration must not reach the network");
  assert.equal((await api("/api/quality/security-reports")).reports.length, reports.length + 1);
  const revoked = (await api("/api/quality/security-scans", { method: "POST", body: launch, status: 201 })).scan;
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: owner.workspaceId, userId: owner.userId } },
    data: { role: "viewer" },
  });
  const beforeRevoke = hits;
  await runQualityLabJob(revoked.id);
  const denied = (await api("/api/quality/security-scans/" + revoked.id)).scan;
  assert.equal(denied.status, "failed");
  assert.equal(denied.reportId, undefined);
  assert.equal(hits, beforeRevoke, "Revoked scan permission must prevent network connections");
  console.log("Approved network scan routes, permissions, isolation, job execution, report persistence and config drift passed.");
} finally {
  for (const socket of sockets) socket.destroy();
  await new Promise(resolveClose => fixture.close(resolveClose));
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
