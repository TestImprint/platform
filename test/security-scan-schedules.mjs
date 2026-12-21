import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const directory = await mkdtemp(join(tmpdir(), "qaventra-security-schedules-"));
const database = join(directory, "schedule.db");
await writeFile(database, "");
Object.assign(process.env, {
  DATABASE_URL: `file:${database}`,
  AUTH_SECRET: "security-schedule-fixture-secret-at-least32-characters",
  ENVIRONMENT_SECRET_KEY: "security-schedule-fixture-encryption-at-least32-characters",
  TESTIMPRINT_DEPLOYMENT_MODE: "self-hosted",
  QUALITY_LAB_WORKER_DISABLED: "1",
  SECURITY_SCAN_SCHEDULER_DISABLED: "1",
  RUN_QUEUE_WORKER_DISABLED: "1",
  NODE_ENV: "test",
});
const migration = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], {
  env: process.env, encoding: "utf8",
});
assert.equal(migration.status, 0, migration.stderr);

const { Hono } = await import("hono");
const { prisma } = await import("../src/server/db.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const { securityScanScheduleRoutes } = await import("../src/server/routes/security-scan-schedules.ts");
const { tickSecurityScanSchedules } = await import("../src/server/security-scan-schedules.ts");
const { runQualityLabJob } = await import("../src/server/quality-lab.ts");
const app = new Hono().route("/api/quality/security-schedules", securityScanScheduleRoutes);
const prefix = "/api/quality/security-schedules";

async function account(label, role = "owner", workspaceId) {
  const user = await prisma.user.create({ data: {
    email: `${label}@example.test`, password: "unused", workspace: label,
  } });
  const workspace = workspaceId ?? (await prisma.workspace.create({ data: {
    name: label, slug: label, ownerId: user.id,
  } })).id;
  await prisma.workspaceMember.create({ data: { workspaceId: workspace, userId: user.id, role } });
  return { id: user.id, workspaceId: workspace, token: await createSessionToken(user.id, workspace) };
}

try {
  const owner = await account("scan-schedule-owner");
  const other = await account("scan-schedule-other");
  const viewer = await account("scan-schedule-viewer", "viewer", owner.workspaceId);
  const admin = await account("scan-schedule-admin", "admin", owner.workspaceId);
  const setTargets = (ports = [443]) => {
    process.env.QUALITY_LAB_NETWORK_TARGETS = JSON.stringify({
      [owner.workspaceId]: [
        { id: "approved", name: "Fixture target", host: "198.51.100.10", ports },
        { id: "second", name: "Second fixture", host: "198.51.100.11", ports },
      ],
    });
  };
  setTargets();
  async function request(actor, method = "GET", path = "", body) {
    return app.request(prefix + path, {
      method,
      headers: { Cookie: `session=${actor?.token ?? "invalid"}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  const input = { targetId: "approved", intervalHours: 24, authorized: true };
  assert.equal((await request(null)).status, 401);
  assert.equal((await request(viewer, "POST", "", input)).status, 403);
  assert.equal((await request(owner, "POST", "", { ...input, authorized: false })).status, 400);
  assert.equal((await request(owner, "POST", "", { ...input, targetId: "guessed" })).status, 404);
  assert.equal((await request(owner, "POST", "", { ...input, intervalHours: 23 })).status, 400);
  const { securityScanCapabilities } = await import("../src/server/security-scans.ts");
  const revision = securityScanCapabilities(owner.workspaceId).targets[0].configHash;
  assert.match(revision, /^[a-f0-9]{64}$/);
  assert.equal((await request(owner, "POST", "", { ...input, targetConfigHash: "f".repeat(64) })).status, 409);
  const createdResponse = await request(owner, "POST", "", { ...input, targetConfigHash: revision });
  const created = await createdResponse.json();
  assert.equal(createdResponse.status, 201, JSON.stringify(created));
  assert.equal(created.status, "active");
  assert.equal(created.canResume, true);
  assert.equal(created.targetId, "approved");
  assert.equal(created.intervalHours, 24);
  assert(!JSON.stringify(created).includes("targetConfigHash"));
  assert(!JSON.stringify(created).includes("authorized"));
  assert(created.nextRunAt);
  const listed = (await (await request(owner)).json()).records;
  assert.equal(listed.length, 1);
  assert(!JSON.stringify(listed).includes("targetConfigHash"));
  assert(!JSON.stringify(listed).includes("authorized"));
  assert.equal((await (await request(other)).json()).records.length, 0);
  assert.equal((await request(other, "PATCH", `/${created.id}`, { version: created.version, status: "paused" })).status, 404);
  assert.equal((await request(owner, "PATCH", `/${created.id}`, { version: created.version + 1, status: "paused" })).status, 409);
  assert.equal((await request(admin, "PATCH", `/${created.id}`, {
    version: created.version, authorized: true, targetId: "second",
  })).status, 403, "Another manager cannot change the approved target");
  const paused = await (await request(admin, "PATCH", `/${created.id}`, {
    version: created.version, status: "paused",
  })).json();
  assert.equal(paused.status, "paused");
  assert.equal(paused.canResume, false);
  assert.equal((await request(admin, "PATCH", `/${created.id}`, {
    version: paused.version, authorized: true, status: "active",
  })).status, 403);
  assert.equal((await request(owner, "PATCH", `/${created.id}`, {
    version: paused.version, authorized: true, status: "active", targetConfigHash: "0".repeat(64),
  })).status, 409);
  assert.equal(paused.nextRunAt, null);
  assert.equal((await request(owner, "PATCH", `/${created.id}`, { version: paused.version, status: "active" })).status, 400);
  const activeResponse = await request(owner, "PATCH", `/${created.id}`, {
    version: paused.version, status: "active", authorized: true,
  });
  assert.equal(activeResponse.status, 200);
  const active = await activeResponse.json();
  assert.equal(active.status, "active");

  const now = new Date();
  await prisma.labRecord.update({ where: { id: created.id }, data: { expiresAt: new Date(now.getTime() - 1) } });
  const concurrent = await Promise.all([tickSecurityScanSchedules(now), tickSecurityScanSchedules(now)]);
  assert.equal(concurrent.reduce((sum, value) => sum + value.claimed, 0), 1);
  assert.equal(concurrent.reduce((sum, value) => sum + value.enqueued, 0), 1);
  assert.deepEqual(await tickSecurityScanSchedules(now), { claimed: 0, enqueued: 0, paused: 0 });
  assert.equal(await prisma.labRecord.count({ where: {
    workspaceId: owner.workspaceId, kind: "quality-lab-job", status: "queued",
  } }), 1);
  const claimed = await prisma.labRecord.findUniqueOrThrow({ where: { id: created.id } });
  assert.equal(JSON.parse(claimed.data).lastJobId?.length > 0, true);
  assert(claimed.expiresAt > now);
  const scheduledJobId = JSON.parse(claimed.data).lastJobId;
  const renamed = await (await request(owner, "PATCH", `/${created.id}`, {
    version: claimed.version, name: "Renamed",
  })).json();
  const afterRename = await prisma.labRecord.findUniqueOrThrow({ where: { id: created.id } });
  assert.equal(JSON.parse(afterRename.data).dispatchId, JSON.parse(claimed.data).dispatchId);
  assert.equal(JSON.parse(afterRename.data).approvedById, owner.id);
  const pausedBeforeExecution = await (await request(owner, "PATCH", `/${created.id}`, {
    version: renamed.version, status: "paused",
  })).json();
  assert.equal(pausedBeforeExecution.status, "paused");
  const resumed = await request(owner, "PATCH", `/${created.id}`, {
    version: pausedBeforeExecution.version, status: "active", authorized: true,
  });
  assert.equal(resumed.status, 200);
  await runQualityLabJob(scheduledJobId);
  const stoppedJob = await prisma.labRecord.findUniqueOrThrow({ where: { id: scheduledJobId } });
  assert.equal(stoppedJob.status, "error", "A pause and resume must invalidate an earlier queued occurrence");
  assert.equal(await prisma.labRecord.count({ where: { workspaceId: owner.workspaceId, kind: "security-report" } }), 0);

  await prisma.workspaceMember.delete({ where: {
    workspaceId_userId: { workspaceId: owner.workspaceId, userId: owner.id },
  } });
  await prisma.labRecord.update({ where: { id: created.id }, data: { expiresAt: new Date(now.getTime() - 1) } });
  assert.deepEqual(await tickSecurityScanSchedules(now), { claimed: 0, enqueued: 0, paused: 1 });
  assert.equal((await prisma.labRecord.findUniqueOrThrow({ where: { id: created.id } })).status, "paused");
  assert.equal(await prisma.labRecord.count({ where: { workspaceId: owner.workspaceId, kind: "quality-lab-job" } }), 1);

  await prisma.workspaceMember.create({ data: { workspaceId: owner.workspaceId, userId: owner.id, role: "owner" } });
  const latest = await prisma.labRecord.findUniqueOrThrow({ where: { id: created.id } });
  const reactivated = await request(owner, "PATCH", `/${created.id}`, {
    version: latest.version, status: "active", authorized: true,
  });
  assert.equal(reactivated.status, 200);
  setTargets([443, 8443]);
  await prisma.labRecord.update({ where: { id: created.id }, data: { expiresAt: new Date(now.getTime() - 1) } });
  assert.deepEqual(await tickSecurityScanSchedules(now), { claimed: 0, enqueued: 0, paused: 1 });
  assert.equal(await prisma.labRecord.count({ where: { workspaceId: owner.workspaceId, kind: "quality-lab-job" } }), 1);

  // RC7 never recorded who renewed the target. Such records must stay idle until confirmed.
  setTargets();
  const legacy = JSON.parse(claimed.data);
  delete legacy.approvedById;
  const old = await prisma.labRecord.create({ data: {
    workspaceId: owner.workspaceId, kind: claimed.kind, createdById: owner.id, name: "Legacy",
    data: JSON.stringify(legacy), status: "active", expiresAt: now, createdAt: new Date(0),
  } });
  assert.deepEqual(await tickSecurityScanSchedules(now), { claimed: 0, enqueued: 0, paused: 1 });
  const pausedOld = await prisma.labRecord.findUniqueOrThrow({ where: { id: old.id } });
  assert.equal((await request(owner, "PATCH", `/${old.id}`, {
    version: pausedOld.version, status: "active", authorized: true, targetConfigHash: revision,
  })).status, 200);
  // Identical timestamps exercise the secondary sort and page boundary.
  await prisma.labRecord.createMany({ data: Array.from({length:199}, (_, i) => ({
    workspaceId: owner.workspaceId, kind: claimed.kind, createdById: owner.id, name: "Page " + i,
    data: claimed.data, status: "paused", createdAt: new Date(1),
  })) });
  const first = await (await request(owner)).json();
  assert.equal(first.records.length, 200);
  assert.equal(first.nextCursor, first.records.at(-1).id);
  const cursor = "?cursor=" + first.nextCursor;
  assert.equal((await request(other, "GET", cursor)).status, 404);
  assert.equal((await request(owner, "GET", "?cursor=")).status, 400);
  const second = await (await request(owner, "GET", cursor)).json();
  assert.equal(second.nextCursor, undefined);
  assert.deepEqual(second.records.map(row => row.id), [old.id]);
  assert.equal(new Set([...first.records, ...second.records].map(row => row.id)).size, 201);
  assert.equal((await request(admin, "PATCH", "/" + old.id, {
    version: second.records[0].version, status: "paused",
  })).status, 200);

  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "hosted";
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: new Date() } });
  const hostedOwner = { ...owner, token: await createSessionToken(owner.id, owner.workspaceId) };
  assert.equal((await request(hostedOwner)).status, 404);
  assert.equal((await request(hostedOwner, "POST", "", input)).status, 404);
  assert.deepEqual(await tickSecurityScanSchedules(now), { claimed: 0, enqueued: 0, paused: 0 });
  console.log("Security scan schedule checks passed: scope, authorization, versioning, due claims, permission and target drift, hosted exclusion.");
} finally {
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
