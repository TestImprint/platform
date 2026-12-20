import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "testimprint-hosted-quotas-"));
const database = join(directory, "quota.db");
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: `file:${database}`, REDIS_URL: "",
  AUTH_SECRET: "test-only".repeat(5), ENVIRONMENT_SECRET_KEY: "test-only".repeat(5),
  TESTIMPRINT_DEPLOYMENT_MODE: "hosted",
  TESTIMPRINT_HOSTED_MAX_CONCURRENT_RUNS: "1",
  TESTIMPRINT_HOSTED_MAX_RUN_SECONDS: "30",
  TESTIMPRINT_HOSTED_MONTHLY_RUN_MINUTES: "1",
  TESTIMPRINT_HOSTED_MAX_PENDING_RUNS: "2",
});
await writeFile(database, "");
const migrate = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env: process.env, encoding: "utf8" });
assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
const { prisma } = await import("../src/server/db.ts");
const { app } = await import("../src/server/app.ts");
const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
const { checkHostedRunQuota, hostedRunUsage, validateHostedQuotas } = await import("../src/server/hosted-quotas.ts");
const capabilities = { managedRunner: true, hostedDeadline: true, evidence: true };
const request = (path, body, token = "") => app.request("/api/connectors" + path, {
  method: "POST",
  headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
  body: JSON.stringify(body),
});

try {
  const user = await prisma.user.create({ data: { email: "meter@example.invalid", password: "unused", workspace: "quota" } });
  const workspace = await prisma.workspace.create({ data: { name: "Quota", slug: "quota", ownerId: user.id } });
  const workspaceId = workspace.id;
  const enrollmentToken = "test-hosted-enrollment";
  const location = await prisma.privateLocation.create({ data: {
    name: "Managed", workspaceId, userId: user.id, enrollmentTokenHash: hashOpaqueToken(enrollmentToken),
  } });
  const targetUrl = "https://example.invalid";
  const steps = [{ id: "visit", action: "navigate", selector: "", value: targetUrl, url: targetUrl }];
  const flow = await prisma.flow.create({ data: { name: "Quota", workspaceId, userId: user.id, steps: JSON.stringify(steps) } });
  const runData = { flowId: flow.id, workspaceId, userId: user.id, executionMode: "private", privateLocationId: location.id, targetUrl };
  const check = (count) => prisma.$transaction((tx) => checkHostedRunQuota(workspaceId, count, tx));
  process.env.TESTIMPRINT_HOSTED_RUNNERS_JSON = "{}";
  await assert.rejects(check(1), { status: 403 });
  process.env.TESTIMPRINT_HOSTED_RUNNERS_JSON = JSON.stringify({ [workspaceId]: location.id });
  process.env.TESTIMPRINT_HOSTED_MAX_CONCURRENT_RUNS = "0";
  assert.throws(validateHostedQuotas, /MAX_CONCURRENT_RUNS/);
  process.env.TESTIMPRINT_HOSTED_MAX_CONCURRENT_RUNS = "1";
  validateHostedQuotas();
  await check(2);
  await assert.rejects(check(3), { status: 429 });
  const enroll = () => request("/enroll", { locationId: location.id, enrollmentToken });
  const { connectorToken } = await (await enroll()).json();
  assert.ok(connectorToken);
  assert.equal((await enroll()).status, 409, "mapped token cannot be rotated by repeat enrollment");
  const post = (path, body) => request(path, body, connectorToken);
  assert.equal((await post("/heartbeat", {})).status, 200);
  const claim = async () => {
    const response = await post("/jobs/claim", capabilities);
    assert.equal(response.status, 200);
    return (await response.json()).job;
  };
  const invalid = await prisma.run.create({ data: { ...runData, targetUrl: "http://localhost" } });
  assert.equal(await claim(), null, "managed targets are checked again before dispatch");
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: invalid.id } })).status, "error");
  assert.equal((await hostedRunUsage(workspaceId)).usedMs, 0, "pre-dispatch failures release the reservation");
  const customer = await prisma.privateLocation.create({ data: {
    name: "Customer", workspaceId, userId: user.id,
    enrollmentTokenHash: hashOpaqueToken("private-test"), connectorTokenHash: hashOpaqueToken("customer"),
  } });
  await prisma.run.create({ data: { ...runData, privateLocationId: customer.id } });
  assert.equal((await request("/jobs/claim", capabilities, "customer")).status, 403);
  assert.deepEqual(await (await request("/data-lifecycle/cleanup/claim", {}, "customer")).json(), { task: null });
  const ownJob = await request("/jobs/claim", {}, "customer");
  assert.ok((await ownJob.json()).job, "hosted customers can still use their private connector");
  assert.equal((await hostedRunUsage(workspaceId)).active, 0, "private claims do not occupy managed slots");
  await prisma.run.createMany({ data: [runData, runData] });
  await assert.rejects(check(1), { status: 429 });
  assert.equal((await post("/jobs/claim", { evidence: true })).status, 403);
  const jobs = (await Promise.all([claim(), claim(), claim()])).filter(Boolean);
  assert.equal(jobs.length, 1, "concurrent claims cannot oversubscribe a workspace");
  const job = jobs[0];
  assert.equal(await prisma.run.count({ where: { status: "pending" } }), 1, "a blocked claim rolls back");
  const reservation = await hostedRunUsage(workspaceId);
  assert.equal(reservation.active, 1);
  assert.equal(reservation.reservedMs, 30_000);
  assert.equal(reservation.usedMs, 0);
  const heartbeat = await post(`/jobs/${job.runId}/heartbeat`, { claimToken: job.claimToken });
  assert.equal(heartbeat.status, 200);
  const claimed = await prisma.run.findUniqueOrThrow({ where: { id: job.runId } });
  assert.equal(claimed.workerLeaseExpiresAt.toISOString(), job.deadlineAt, "heartbeat cannot extend a managed deadline");
  const completion = {
    status: "passed", duration: 999_999, claimToken: job.claimToken,
    stepResults: [{ stepIndex: 0, stepId: job.steps[0].id, action: job.steps[0].action, status: "passed" }],
  };
  const complete = (body) => post(`/jobs/${job.runId}/complete`, body);
  assert.equal((await complete({ ...completion, claimToken: "wrong" })).status, 409);
  assert.equal((await complete(completion)).status, 200);
  const settled = await hostedRunUsage(workspaceId);
  assert.equal(settled.active, 0);
  assert.equal(settled.reservedMs, 0);
  assert.ok(settled.usedMs > 0 && settled.usedMs < 30_000, "actual usage comes from server time");
  assert.equal((await complete(completion)).status, 200);
  assert.deepEqual(await hostedRunUsage(workspaceId), settled, "replayed completion does not spend allowance twice");
  await prisma.run.delete({ where: { id: job.runId } });
  assert.deepEqual(await hostedRunUsage(workspaceId), settled, "deleting test history cannot erase metering");

  // Only ten seconds are left. Reserve exactly that amount, then model a
  // disconnected agent whose deadline passes without a completion.
  const now = new Date();
  await prisma.hostedRunUsage.create({ data: {
    runId: "previous", workspaceId, startedAt: now, deadlineAt: now, finishedAt: now, durationMs: 50_000 - settled.usedMs,
  } });
  const last = await claim();
  const exhausted = await hostedRunUsage(workspaceId);
  assert.equal(exhausted.reservedMs, 10_000);
  await assert.rejects(check(1), { status: 429 });
  await prisma.hostedRunUsage.update({ where: { runId: last.runId }, data: { deadlineAt: now } });
  assert.equal((await hostedRunUsage(workspaceId)).usedMs, 60_000);
  await prisma.run.create({ data: runData });
  assert.equal(await claim(), null, "already queued jobs cannot exceed the cap");
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  assert.equal((await hostedRunUsage(workspaceId, nextMonth)).usedMs, 0);
  assert.equal((await hostedRunUsage("other-workspace")).usedMs, 0);
  process.env.TESTIMPRINT_HOSTED_RUNNERS_JSON = "{}";
  assert.equal((await post("/jobs/claim", capabilities)).status, 403, "no managed fallback after unmapping");
  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "self-hosted";
  await check(100);
  const privateClaim = await post("/jobs/claim", {});
  assert.ok((await privateClaim.json()).job, "legacy private claims remain available");
  assert.equal((await hostedRunUsage(workspaceId)).usedMs, 60_000);
  console.log("Hosted runner quota, deadline, idempotent completion and private compatibility checks passed.");
} finally {
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
