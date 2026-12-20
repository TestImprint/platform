import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";

const folder = await mkdtemp(join(tmpdir(), "testimprint-system-updates-"));
const database = join(folder, "test.db");
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(),
  ENVIRONMENT_SECRET_KEY: randomUUID(), ENVIRONMENT_SECRET_KEY_ID: "default", ENVIRONMENT_SECRET_KEYRING: "{}",
  RUN_QUEUE_WORKER_DISABLED: "1", REDIS_URL: "", CHECKPOINT_DISABLE: "1",
  AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "", AI_MODEL: "", AI_BASE_URL: "https://unused.example.invalid",
  TESTIMPRINT_BUILD: "release-1", TESTIMPRINT_PREVIOUS_BUILD: "release-0",
  PUBLIC_APP_URL: "https://qa.test", TESTIMPRINT_DEPLOYMENT_MODE: "self-hosted",
  TESTIMPRINT_UPDATE_DIR: "", TESTIMPRINT_UPDATE_OPERATORS: "", DATA_STREAM_WORKER_DISABLED: "0",
});
let prisma;
try {
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    env: process.env, encoding: "utf8",
  });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken, createDesktopToken } = await import("../src/server/auth.ts");
  async function member(name, team, permissions = {}) {
    const { id: userId } = await prisma.user.create({ data: { email: name + "@example.test", password: "", workspace: name } });
    const workspaceId = team ?? (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: {
      userId, workspaceId, role: team ? "viewer" : "owner", permissionOverrides: JSON.stringify(permissions),
    } });
    return { userId, workspaceId, token: await createSessionToken(userId, workspaceId) };
  }
  const owner = await member("owner");
  const { workspaceId } = owner;
  const viewer = await member("viewer", workspaceId);
  const manager = await member("manager", workspaceId, { "operations:manage": true });
  const other = await member("other");

  const endpoint = "/api/update-center/system";
  const maintenance = async () => (await (await app.request("/readyz")).json()).checks.maintenance;
  const inbox = join(folder, "inbox"), status = join(folder, "status");
  const job = join(inbox, "job.json"), heartbeat = join(status, "status.json");
  await Promise.all([mkdir(inbox), mkdir(status)]);
  const origin = process.env.PUBLIC_APP_URL;
  const identity = { current: "release-1", workspaceId };
  const target = { build: "release-2", sha256: "a".repeat(64) };
  const previous = { build: "release-0", sha256: "b".repeat(64) };
  const check = { action: "check", ...identity };
  const apply = { ...identity, action: "apply", ...target, confirm: true };
  const rollback = { ...identity, action: "rollback", ...previous, confirm: true };
  const at = new Date().toISOString();
  const preflight = { ...target, passed: true, at, message: "Ready", migrationChange: false };
  const host = {
    current: identity.current, previous: previous.build, feedEnabled: true, updatedAt: at,
    checkedAt: at, checkError: null, recoveryRequired: false,
    release: { ...target, compatible: true, source: "feed", notes: "Security fix" },
    rollback: { ...previous, compatible: true, source: "previous", notes: "" },
    preflight, history: [], active: null, privatePath: "/must/not/appear",
  };
  const publish = changes => writeFile(heartbeat, JSON.stringify({ ...host, ...changes }));
  async function invoke(actor, path = "", body, expected = 200, headers = {}) {
    const requestHeaders = new Headers({
      Cookie: "session=" + actor.token, "Content-Type": path.startsWith("/upload") ? "application/octet-stream" : "application/json",
      Origin: origin, ...headers,
    });
    if (headers.Origin === null) requestHeaders.delete("Origin");
    const response = await app.request(endpoint + path, {
      headers: requestHeaders, method: body === undefined ? "GET" : "POST", body, duplex: "half",
    });
    const text = await response.text();
    assert.equal(response.status, expected, text.slice(0, 240));
    return JSON.parse(text);
  }
  const post = (value, expected, headers) => invoke(owner, "/jobs", JSON.stringify(value), expected, headers);
  const upload = (body, expected, headers, query = "") => invoke(owner, "/upload?" + new URLSearchParams(identity) + query, body, expected, headers);
  async function consume(input, result) {
    const command = JSON.parse(await readFile(job, "utf8"));
    assert.equal((await stat(job)).nlink, 1);
    assert.equal((await stat(job)).mode & 0o777, 0o600);
    assert.ok(Number.isFinite(Date.parse(command.createdAt)));
    assert.deepEqual(command, { ...input, id: result.id, actorId: owner.userId, createdAt: command.createdAt });
    const audits = await prisma.auditEvent.findMany({ where: { targetId: result.id } });
    assert.equal(audits.length, 1);
    assert.equal(audits[0].actorId, owner.userId);
    assert.equal(audits[0].workspaceId, workspaceId);
    assert.equal(audits[0].action, "appliance.update.requested");
    assert.deepEqual(JSON.parse(audits[0].metadata), input);
    await unlink(job);
  }

  // A role alone, an allowlisted non-owner or a purpose-limited token is insufficient.
  assert.equal((await invoke(owner)).service, "disabled");
  await invoke(viewer, "", undefined, 403);
  await invoke({ token: await createDesktopToken(owner.userId, workspaceId) }, "", undefined, 403);
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const key = "qvk_" + randomUUID();
  await prisma.apiKey.create({ data: {
    userId: owner.userId, workspaceId, tokenHash: hashOpaqueToken(key), name: "test", prefix: "qvk_",
  } });
  await invoke(owner, "", undefined, 403, { Authorization: "Bearer " + key });
  process.env.TESTIMPRINT_UPDATE_OPERATORS = " " + owner.userId + "-other," + manager.userId;
  assert.equal((await invoke(owner)).operator, false);
  await post(check, 403);
  process.env.TESTIMPRINT_UPDATE_OPERATORS = manager.userId + ", " + owner.userId;
  await post(check, 503);
  process.env.TESTIMPRINT_UPDATE_DIR = folder;
  assert.equal((await invoke(owner)).service, "unavailable");
  await symlink(database, heartbeat);
  assert.equal((await invoke(owner)).service, "unavailable");
  await unlink(heartbeat);
  await publish({ release: { ...host.release, build: "../bad" } });
  assert.equal((await invoke(owner)).service, "unavailable");
  await publish();
  const state = await invoke(owner);
  assert.equal(state.operator, true);
  assert.equal(state.service, "ready");
  assert.equal(state.host.release.build, target.build);
  assert.equal(state.host.privatePath, undefined);
  for (const actor of [manager, other]) {
    assert.equal((await invoke(actor)).host, null);
    await invoke(actor, "/jobs", JSON.stringify(check), 403);
  }
  await post(check, 403, { Origin: null });
  await post(check, 403, { Origin: "https://qa.test.attacker.test" });
  await post(check, 403, { "Sec-Fetch-Site": "cross-site" });
  await post(check, 415, { "Content-Type": "text/plain" });
  await post({ ...check, workspaceId: other.workspaceId }, 409);
  await post({ ...check, current: "changed" }, 409);
  await post({ ...check, url: "https://example.test/" }, 400);
  await invoke(owner, "/jobs?file=bad", JSON.stringify(check), 400);
  await post({ ...check, action: "upload" }, 400);
  await post({ ...apply, confirm: false }, 400);
  await post({ ...apply, build: "../bad" }, 400);
  await post({ ...apply, sha256: "c".repeat(64) }, 409);
  await post({ ...apply, scheduledAt: new Date(0).toISOString() }, 400);
  await post({ ...apply, scheduledAt: new Date(Date.now() + 31 * 86400_000).toISOString() }, 400);
  await publish({ current: "other" });
  assert.equal((await invoke(owner)).service, "stale");
  await publish({ updatedAt: new Date(Date.now() - 121_000).toISOString() });
  await post(check, 503);
  await publish({ recoveryRequired: true });
  await post(check, 409);
  await publish({ feedEnabled: false, preflight: null });
  await post(check, 409);
  await post(apply, 409);
  await publish({ preflight: { ...preflight, passed: false } });
  await post(apply, 409);
  await publish({ release: { ...host.release, compatible: false } });
  await post(apply, 409);
  await publish();
  await post(rollback, 409);
  assert.deepEqual(await readdir(inbox), []);
  const result = await post(check, 202);
  await post(check, 409);
  await upload("aaa", 409);
  await consume(check, result);
  await consume(apply, await post(apply, 202));
  const scheduledAt = new Date(Date.now() + 3600_000).toISOString();
  const schedule = { ...apply, scheduledAt };
  const queued = await post(schedule, 202);
  await consume(schedule, queued);
  const active = {
    id: queued.id, phase: "scheduled", action: "apply", build: target.build, actorId: owner.userId,
    createdAt: at, updatedAt: at, message: "Scheduled", scheduledAt,
  };
  const cancel = { ...identity, action: "cancel", jobId: queued.id };
  await publish({ active });
  await post(check, 409);
  await post({ ...cancel, jobId: randomUUID() }, 409);
  await consume(cancel, await post(cancel, 202));
  await publish({ active: { ...active, phase: "installing" }, updatedAt: new Date(Date.now() - 180_000).toISOString() });
  assert.equal((await invoke(owner)).service, "ready");
  await post(cancel, 409);
  await publish({ preflight: { ...preflight, ...previous }, rollback: { ...host.rollback, compatible: false } });
  await post(rollback, 409);
  await publish({ preflight: { ...preflight, ...previous } });
  for (const input of [{ ...identity, action: "preflight", ...target }, { ...identity, action: "preflight", ...previous }, rollback]) {
    await consume(input, await post(input, 202));
  }

  await upload("aaa", 415, { "Content-Type": "multipart/form-data" });
  await upload("aaa", 403, { Origin: null });
  await upload("aaa", 413, { "Content-Length": String(8 * 1024 ** 3) });
  await upload("aaa", 400, { "Content-Length": "4" });
  await upload("aaa", 400, {}, "&path=bad");
  await upload("aaa", 400, {}, "&current=release-2");
  const interrupted = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array([1])); },
    pull(controller) { controller.error(new Error("Disconnected")); },
  });
  await upload(interrupted, 503);
  assert.deepEqual(await readdir(inbox), []);
  // An upload finishing after the running build changed must never be queued.
  const stale = new ReadableStream({
    async pull(controller) {
      await publish({ current: "different" });
      controller.enqueue(new Uint8Array([1]));
      controller.close();
    },
  }, { highWaterMark: 0 });
  await upload(stale, 503);
  assert.deepEqual(await readdir(inbox), []);
  await publish();
  const orphan = join(inbox, randomUUID() + ".tiupdate");
  await writeFile(orphan, "orphaned");
  // Hold the stream open. Its first chunk must reach disk before EOF, and no
  // other request may displace the upload or submit a job in the meantime.
  let stream;
  const uploading = upload(new ReadableStream({
    start(controller) {
      stream = controller;
      controller.enqueue(new Uint8Array([2, 3]));
    },
  }), 202);
  let partial;
  for (let i = 0; i < 100; ++i) {
    const [file] = await readdir(inbox);
    if (file && join(inbox, file) !== orphan && (await stat(join(inbox, file))).size === 2) {
      partial = file;
      break;
    }
    await delay(10);
  }
  assert.match(partial, /^[\da-f-]{36}\.tiupdate$/);
  assert.deepEqual(await maintenance(), { active: 1, paused: false });
  await post(check, 409);
  await upload("aaa", 409);
  stream.enqueue(new Uint8Array([4]));
  stream.close();
  const submitted = await uploading;
  assert.equal(partial, submitted.id + ".tiupdate");
  assert.deepEqual(await readFile(join(inbox, partial)), Buffer.from([2, 3, 4]));
  await consume({ ...identity, action: "upload" }, submitted);
  await unlink(join(inbox, partial));
  const marker = join(status, "maintenance");
  const { attachCloudRecorder } = await import("../src/server/cloudRecorder.ts");
  const { attachElementPicker } = await import("../src/server/element-picker.ts");
  const { drainDataStreamJobs } = await import("../src/server/data-streams.ts");
  const { runOutsideMaintenance } = await import("../src/server/update-maintenance.ts");
  const server = createServer();
  attachCloudRecorder(server);
  attachElementPicker(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const open = path => new WebSocket("ws://127.0.0.1:" + server.address().port + "/api/" + path, {
    headers: { Cookie: "session=" + owner.token },
  });
  const paths = ["record-ws", "picker-ws"];
  const sockets = paths.map(open);
  try {
    await Promise.all(sockets.map(socket => once(socket, "open")));
    assert.deepEqual(await maintenance(), { active: 0, paused: false });
    await runOutsideMaintenance(async () => {
      await writeFile(marker, "hold");
      assert.deepEqual(await maintenance(), { active: 1, paused: true });
    });
    assert.deepEqual(await maintenance(), { active: 0, paused: true });
    await post(check, 503);
    assert.equal((await invoke(owner)).service, "ready");
    assert.equal((await app.request("/api/flows", { method: "POST" })).status, 503);
    for (const path of paths) {
      const [, response] = await once(open(path), "unexpected-response", { signal: AbortSignal.timeout(5000) });
      assert.equal(response.statusCode, 503);
      response.resume();
    }
    for (const socket of sockets) {
      const closed = once(socket, "close", { signal: AbortSignal.timeout(5000) });
      socket.send(JSON.stringify({ type: "start", url: "http://127.0.0.1/" }));
      assert.equal((await closed)[0], 1013);
    }
    const row = await prisma.labRecord.create({ data: { workspaceId, name: "expired", kind: "data-stream.job", status: "running" } });
    assert.equal((await maintenance()).active, 1);
    await drainDataStreamJobs();
    const readJob = () => prisma.labRecord.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal((await readJob()).status, "running");
    await unlink(marker);
    await drainDataStreamJobs();
    assert.equal((await readJob()).status, "error");
    assert.deepEqual(await maintenance(), { active: 0, paused: false });
  } finally {
    for (const socket of sockets) socket.terminate();
    server.close();
  }
  assert.deepEqual(await readdir(inbox), []);
  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "hosted";
  await invoke(owner, "", undefined, 403);
  console.log("System updates passed for appliance permissions, pinned requests, scheduling, audit, streaming and maintenance.");
} finally {
  await prisma?.$disconnect();
  await rm(folder, { recursive: true, force: true });
}
