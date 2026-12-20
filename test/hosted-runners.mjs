import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "testimprint-hosted-runners-"));
const database = join(directory, "dispatch.db");
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, CHECKPOINT_DISABLE: "1",
  TESTIMPRINT_DEPLOYMENT_MODE: "hosted", TESTIMPRINT_HOSTED_RUNNERS_JSON: "{}",
  TESTIMPRINT_HOSTED_MAX_PENDING_RUNS: "25", PUBLIC_APP_URL: "https://testimprint.example.test",
  AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(), REDIS_URL: "", RESEND_API_KEY: "",
});
let prisma;
try {
  await writeFile(database, "");
  const migrate = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { encoding: "utf8" });
  assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { validateHostedRunners, hostedRunnerLocationId } = await import("../src/server/hosted-runners.ts");
  const { processDueSchedules } = await import("../src/server/suite-scheduler.ts");
  const { createRetryRun } = await import("../src/server/quality-intelligence.ts");
  const { startRunQueueWorker, stopRunQueueWorker } = await import("../src/server/run-launcher.ts");
  for (const invalid of ["invalid", "null", "[]", '{"shop":""}', '{"shop":42}', '{"shop":"same","other":"same"}']) {
    process.env.TESTIMPRINT_HOSTED_RUNNERS_JSON = invalid;
    assert.throws(validateHostedRunners, /TESTIMPRINT_HOSTED_RUNNERS_JSON/);
  }
  process.env.TESTIMPRINT_HOSTED_RUNNERS_JSON = "{}";
  const user = await prisma.user.create({ data: {
    email: "beta@example.test", password: "", workspace: "Shop", emailVerified: new Date(),
  } });
  const shop = await prisma.workspace.create({ data: { name: "Shop", slug: "shop", ownerId: user.id } });
  const other = await prisma.workspace.create({ data: { name: "Other", slug: "other", ownerId: user.id } });
  const actor = { workspaceId: shop.id, userId: user.id };
  await prisma.workspaceMember.create({ data: { ...actor, role: "owner" } });
  const token = await createSessionToken(user.id, shop.id);
  const request = async (path, body, status = 201, method = "POST") => {
    const response = await app.request("/api" + path, {
      method, headers: { "Content-Type": "application/json", Cookie: "session=" + token },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, status, method + " " + path + " " + text.slice(0, 300));
    return text ? JSON.parse(text) : null;
  };
  const targetUrl = "https://shop.example.test";
  const target = { targetUrl };
  const flow = (name, steps) => prisma.flow.create({ data: {
    ...actor, name, steps: JSON.stringify(steps), stepCount: steps.length,
  } });
  const browse = await flow("Browse", [{ id: "open", action: "navigate", value: targetUrl, url: targetUrl }]);
  const wait = await flow("Wait", [{ id: "wait", action: "wait", value: "1" }]);
  const script = await flow("Script", [{ id: "custom", action: "js", value: "true" }]);
  const suite = await prisma.suite.create({ data: { ...actor, name: "Smoke" } });
  await prisma.suiteFlow.createMany({ data: [browse, wait].map(({ id }, position) => ({
    suiteId: suite.id, flowId: id, position,
  })) });
  const location = (name, workspaceId = shop.id) => prisma.privateLocation.create({ data: {
    workspaceId, userId: user.id, enrollmentTokenHash: randomUUID(), connectorTokenHash: randomUUID(),
    status: "online", name, lastSeenAt: new Date(),
  } });
  const managed = await location("Operator"), privateRunner = await location("Customer"), foreign = await location("Other", other.id);
  const run = "/flows/" + browse.id + "/run";
  const batch = "/suites/" + suite.id + "/run";
  const schedules = "/suites/" + suite.id + "/schedules";
  const schedule = { ...target, intervalMinutes: 5, nextRunAt: new Date(0).toISOString() };
  const assign = id => { process.env.TESTIMPRINT_HOSTED_RUNNERS_JSON = JSON.stringify({ [shop.id]: id }); };
  await request(run, target, 409);
  await request(batch, target, 409);
  await request(schedules, schedule, 409);
  await request(run, { ...target, locationId: foreign.id }, 404);
  assign(foreign.id);
  await request(run, target, 404);
  await request(batch, target, 404);
  assert.equal(await prisma.run.count(), 0);

  assign(managed.id);
  assert.equal(hostedRunnerLocationId(other.id), null);
  const managedPath = "/locations/" + managed.id;
  await request(managedPath, { active: false }, 403, "PATCH");
  await request(managedPath + "/rotate-enrollment-token", {}, 403);
  for (const invalid of [
    { browser: "webkit" }, { browser: "unknown" }, { executionMode: "cloud" },
    { browserCloudTargetId: "vendor" }, { mobileDeviceId: "device" }, { locationId: 123 },
    { parameters: { __testimprint: { managedData: { factoryIds: ["example"] } } } },
  ]) await request(run, { ...target, ...invalid }, 400);
  for (const targetUrl of ["http://127.0.0.1", "http://localhost", "http://[::1]", "file:///tmp", "https://user:password@shop.example.test"]) {
    await request(run, { targetUrl }, 400);
  }
  await request("/flows/" + script.id + "/run", target, 400);
  await request(schedules, { ...schedule, webhookUrl: targetUrl }, 400);
  await request(schedules, { ...schedule, browser: "firefox" }, 400);
  await request(batch, { ...target, executionConfig: { browsers: ["chromium", "firefox"] } }, 400);
  await request(batch, { ...target, executionConfig: { browserCloudTargetIds: ["vendor"] } }, 400);
  await request("/quality/suites/" + suite.id + "/execution", { browsers: ["webkit"] }, 400, "PUT");
  await prisma.suite.update({ where: { id: suite.id }, data: { executionConfig: '{"mobileDeviceIds":["device"]}' } });
  await request(batch, target, 400);
  await request(schedules, schedule, 400);
  await request("/quality/suites/" + suite.id + "/execution", { browsers: ["chromium"] }, 200, "PUT");
  await prisma.privateLocation.update({ where: { id: managed.id }, data: { status: "offline" } });
  await request(run, target, 409);
  await request(batch, target, 400);
  await prisma.privateLocation.update({ where: { id: managed.id }, data: { status: "online" } });
  assert.equal(await prisma.run.count(), 0);

  const first = await request(run, { ...target, maxAttempts: 10 });
  const saved = await prisma.run.findUniqueOrThrow({ where: { id: first.id } });
  assert.equal(saved.privateLocationId, managed.id);
  assert.equal(saved.maxAttempts, 1);
  assert.equal(await createRetryRun(first.id), null);
  process.env.TESTIMPRINT_HOSTED_MAX_PENDING_RUNS = "2";
  await request(batch, target, 429);
  assert.equal(await prisma.run.count(), 1, "an oversized matrix must roll back in full");
  await request(run, { ...target, locationId: managed.id });
  await request(run, target, 429);
  const self = await request(run, { targetUrl: "http://intranet", locationId: privateRunner.id });
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: self.id } })).privateLocationId, privateRunner.id);
  process.env.TESTIMPRINT_HOSTED_MAX_PENDING_RUNS = "25";
  const matrix = await request(batch, target);
  assert.equal(matrix.runs.length, 2);
  const scheduled = await request(schedules, schedule);
  assert.equal(scheduled.privateLocationId, managed.id);
  await request(schedules + "/" + scheduled.id, { browser: "webkit" }, 400, "PATCH");
  await processDueSchedules();
  assert.equal(await prisma.run.count({ where: { suiteScheduleId: scheduled.id, privateLocationId: managed.id } }), 2);
  const paused = await request(schedules, schedule);
  process.env.TESTIMPRINT_HOSTED_RUNNERS_JSON = "{}";
  await processDueSchedules();
  assert.equal((await prisma.suiteSchedule.findUniqueOrThrow({ where: { id: paused.id } })).active, false);
  assert.equal(await prisma.run.count({ where: { suiteScheduleId: paused.id } }), 0);
  await request(schedules + "/" + paused.id, { active: true }, 409, "PATCH");
  await request(schedules + "/" + paused.id, { active: true, locationId: privateRunner.id }, 200, "PATCH");
  await processDueSchedules();
  assert.equal(await prisma.run.count({ where: { suiteScheduleId: paused.id, privateLocationId: privateRunner.id } }), 2);
  assert.equal(await prisma.run.count({ where: { NOT: { executionMode: "private" } } }), 0);

  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "self-hosted";
  assign(managed.id);
  assert.equal(hostedRunnerLocationId(shop.id), null);
  const cloud = await request(run, { ...target, browser: "firefox" });
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: cloud.id } })).executionMode, "cloud");
  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "hosted";
  assert.equal(await createRetryRun(cloud.id), null);
  process.env.RUN_QUEUE_WORKER_DISABLED = "0";
  startRunQueueWorker();
  await new Promise(resolve => setTimeout(resolve, 100));
  await stopRunQueueWorker();
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: cloud.id } })).dispatchAttempts, 0);
  console.log("Hosted runner assignment, schedule binding, private dispatch and managed quotas passed.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
