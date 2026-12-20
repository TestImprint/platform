import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  selectorAdvisor, repeatClickDetector, navigationWatch, assertionCoach, builtInAddons, reviewRulesFromAddons,
} from "../src/lib/addons.ts";

const directory = await mkdtemp(join(tmpdir(), "testimprint-addons-"));
const database = join(directory, "fixture.db");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(),
  NODE_ENV: "test", REDIS_URL: "", RUN_QUEUE_WORKER_DISABLED: "1", CHECKPOINT_DISABLE: "1",
});
let prisma;
try {
  await writeFile(database, "");
  function deploy(schema) {
    const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy", "--schema", schema], {
      env: process.env, encoding: "utf8",
    });
    assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  }
  // Start with the shipped one-advisor index, then upgrade actual existing rows.
  const legacySchema = join(directory, "schema.prisma");
  await copyFile("prisma/schema.prisma", legacySchema);
  await cp("prisma/migrations", join(directory, "migrations"), {
    recursive: true,
    filter: source => !/^\d{14}_/.test(basename(source)) || basename(source) < "20261215020000_addon_capabilities",
  });
  deploy(legacySchema);
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { activeRecorderRules, activeRecorderAddons } = await import("../src/server/addons.ts");

  async function member(name, role, team) {
    // Seed only the columns present before the add-on capabilities migration.
    // The current Prisma client also writes defaults for columns added later.
    const userId = randomUUID();
    const workspaceId = team ?? randomUUID();
    await prisma.$executeRaw`INSERT INTO "User" (id, email, password, workspace, updatedAt)
      VALUES (${userId}, ${name + "@example.test"}, '', ${name}, CURRENT_TIMESTAMP)`;
    if (!team) {
      await prisma.$executeRaw`INSERT INTO "Workspace" (id, name, slug, ownerId, updatedAt)
        VALUES (${workspaceId}, ${name}, ${name}, ${userId}, CURRENT_TIMESTAMP)`;
    }
    await prisma.$executeRaw`INSERT INTO "WorkspaceMember" (id, workspaceId, userId, role)
      VALUES (${randomUUID()}, ${workspaceId}, ${userId}, ${role})`;
    return { userId, workspaceId };
  }
  async function apiKey(actor, scope) {
    const token = "qvk_" + randomUUID();
    await prisma.apiKey.create({ data: {
      name: scope, prefix: token.slice(0, 8), userId: actor.userId, workspaceId: actor.workspaceId,
      scopes: JSON.stringify([scope]), tokenHash: hashOpaqueToken(token),
    } });
    return token;
  }
  const owner = await member("owner", "owner");
  const team = owner.workspaceId;
  const admin = await member("admin", "admin", team);
  const editor = await member("editor", "editor", team);
  const viewer = await member("viewer", "viewer", team);
  const other = await member("other", "owner");

  async function request(token, method = "GET", id = "", body, expected = 200, headers = {}) {
    const path = "/api/addons" + (id ? "/" + id : "");
    const response = await app.request(path, {
      method, body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }), ...headers },
    });
    assert.match(response.headers.get("content-type"), /application\/json/);
    const data = await response.json();
    if (expected) assert.equal(response.status, expected, method + " " + path + " " + JSON.stringify(data));
    if (response.status >= 400) assert.equal(typeof data.error, "string");
    return { status: response.status, data };
  }
  const install = async (body, status = 201, token = owner.token) =>
    (await request(token, "POST", "", body, status)).data;
  const patch = async (id, body, status = 200, token = admin.token) =>
    (await request(token, "PATCH", id, body, status)).data;
  const { id, recorder } = selectorAdvisor;
  const enable = { enabled: true };
  const rollback = { rollback: true };

  const legacy = await member("legacy", "owner");
  const invalid = await member("invalid", "owner");
  const legacyRow = await prisma.workspaceAddon.create({ data: {
    workspaceId: legacy.workspaceId, id, enabled: true, manifest: JSON.stringify(selectorAdvisor),
    previousManifest: JSON.stringify({ ...selectorAdvisor, version: "0.9.0" }),
  } });
  await prisma.workspaceAddon.create({ data: { workspaceId: invalid.workspaceId, id, enabled: true, manifest: "{" } });
  await prisma.$disconnect();
  deploy("prisma/schema.prisma");
  for (const actor of [owner, admin, editor, viewer, other, legacy, invalid]) {
    actor.token = await createSessionToken(actor.userId, actor.workspaceId);
  }
  assert.deepEqual(await prisma.workspaceAddon.findFirst({ where: { workspaceId: legacy.workspaceId } }), legacyRow);
  assert.deepEqual(await activeRecorderAddons(legacy.workspaceId), { recorderRules: recorder, reviewRules: {} });
  assert.equal(await activeRecorderRules(invalid.workspaceId), undefined);
  await install(repeatClickDetector, 201, legacy.token);
  await patch(repeatClickDetector.id, enable, 200, legacy.token);
  assert.deepEqual(await activeRecorderAddons(legacy.workspaceId), {
    recorderRules: recorder, reviewRules: { repeatClicks: { windowMs: 1000 } },
  });
  await prisma.workspace.deleteMany({ where: { id: { in: [legacy.workspaceId, invalid.workspaceId] } } });

  await request(null, "GET", "", undefined, 401);
  assert.deepEqual((await request(viewer.token)).data, { addons: [] });
  assert.equal(await activeRecorderRules(team), undefined);
  for (const token of [viewer.token, editor.token, await apiKey(editor, "admin"), await apiKey(owner, "write")]) {
    await install(selectorAdvisor, 403, token);
    await patch(id, enable, 403, token);
    await request(token, "DELETE", id, undefined, 403);
  }
  await patch("run", enable, 403, await apiKey(owner, "run"));
  for (const invalid of [
    "{", null, [], { ...selectorAdvisor, workspaceId: other.workspaceId }, { ...selectorAdvisor, enabled: true },
    { ...selectorAdvisor, code: "untrusted" }, { ...selectorAdvisor, capabilities: ["execute"] },
    { ...selectorAdvisor, recorder: { ...recorder, script: "untrusted" } },
    { ...selectorAdvisor, recorder: { ...recorder, preferredAttributes: ["value"] } },
    { ...selectorAdvisor, recorder: { ...recorder, preferredAttributes: ["data-qa", "data-qa"] } },
    { ...selectorAdvisor, id: "../other" }, { ...selectorAdvisor, version: "latest" },
    { ...repeatClickDetector, recorder },
    { ...repeatClickDetector, capabilities: ["recorder.navigationWatch"] },
    { ...repeatClickDetector, capabilities: ["recorder.repeatClicks", "recorder.navigationWatch"] },
    { ...repeatClickDetector, repeatClicks: { windowMs: 5001 } },
    { ...repeatClickDetector, repeatClicks: { windowMs: 100.5 } },
    { ...repeatClickDetector, repeatClicks: { windowMs: 100, script: "untrusted" } },
    { ...navigationWatch, navigationWatch: { warnOnHttp: true } },
    { ...assertionCoach, assertionCoach: { checkAfterLastAction: "yes" } },
    { ...assertionCoach, assertionCoach: { checkAfterLastAction: true, url: "https://example.test" } },
  ]) await install(invalid, 400);
  assert.match((await install({ ...repeatClickDetector, repeatClicks: { windowMs: 99 } }, 400)).error, /100 ms/);
  assert.match((await install({ ...repeatClickDetector, repeatClicks: { windowMs: "slow" } }, 400)).error, /windowMs/);
  assert.match((await install({ ...navigationWatch, navigationWatch: { warnOnHttp: false, warnOnHostChange: false } }, 400)).error, /at least one/);
  await install(" ".repeat(16_384) + JSON.stringify(selectorAdvisor), 413);
  await request(owner.token, "POST", "", selectorAdvisor, 413, { "Content-Length": "16385" });
  assert.equal(await prisma.workspaceAddon.count(), 0);

  const initial = await install(selectorAdvisor, 201, await apiKey(owner, "admin"));
  assert.deepEqual(initial.manifest, selectorAdvisor);
  assert.equal(initial.enabled, false);
  assert.equal(initial.previousVersion, null);
  assert(Date.parse(initial.updatedAt));
  assert.deepEqual((await request(await apiKey(viewer, "read"))).data.addons, [initial]);
  await install(selectorAdvisor, 409);
  await patch(id, rollback, 409);
  for (const body of [{}, { rollback: false }, { enabled: "false" }, { ...enable, ...rollback }, { ...enable, version: "2.0.0" }]) {
    await patch(id, body, 400);
  }

  assert.deepEqual((await request(other.token)).data.addons, []);
  await patch(id, enable, 404, other.token);
  await request(other.token, "DELETE", id, undefined, 404);
  await install(selectorAdvisor, 201, other.token);
  await patch(id, enable, 200, other.token);
  assert.equal(await activeRecorderRules(team), undefined);
  assert.equal(await activeRecorderRules(undefined), undefined);

  const second = { ...selectorAdvisor, id: "example.second" };
  await install(second);
  const results = await Promise.all([id, second.id].map(key => request(admin.token, "PATCH", key, enable, null)));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(await prisma.workspaceAddon.count({ where: { workspaceId: team, enabled: true } }), 1);
  await patch(second.id, { enabled: false });
  await patch(id, enable);
  assert.deepEqual(await activeRecorderRules(team), recorder);
  await install(selectorAdvisor, 409);
  assert.deepEqual(await activeRecorderRules(team), recorder);

  assert.deepEqual(builtInAddons, [selectorAdvisor, repeatClickDetector, navigationWatch, assertionCoach]);
  const reviewPacks = builtInAddons.slice(1);
  for (const pack of reviewPacks) assert.equal((await install(pack)).enabled, false);
  await Promise.all(reviewPacks.map(pack => patch(pack.id, enable)));
  const allRules = {
    repeatClicks: { windowMs: 1000 }, navigationWatch: { warnOnHttp: true, warnOnHostChange: true },
    assertionCoach: { checkAfterLastAction: true },
  };
  const snapshot = await activeRecorderAddons(team);
  assert.deepEqual(snapshot, { recorderRules: recorder, reviewRules: allRules });
  assert.deepEqual(reviewRulesFromAddons((await request(viewer.token)).data.addons), allRules);
  assert.deepEqual(await activeRecorderAddons(other.workspaceId), { recorderRules: recorder, reviewRules: {} });
  const alternate = { ...repeatClickDetector, id: "example.alternate", repeatClicks: { windowMs: 100 } };
  await install(alternate);
  await patch(alternate.id, enable, 409);
  await patch(repeatClickDetector.id, { enabled: false });
  const competing = await Promise.all([alternate, repeatClickDetector].map(pack => request(admin.token, "PATCH", pack.id, enable, null)));
  assert.deepEqual(competing.map(r => r.status).sort(), [200, 409]);
  await patch(repeatClickDetector.id, { enabled: false });
  await patch(alternate.id, enable);
  assert.equal((await activeRecorderAddons(team)).reviewRules.repeatClicks.windowMs, 100);
  assert.deepEqual(snapshot.reviewRules, allRules, "later configuration changes cannot modify an open recording");
  await install({ ...alternate, repeatClicks: { windowMs: 5000 } }, 200);
  assert.equal((await activeRecorderAddons(team)).reviewRules.repeatClicks, undefined);
  await patch(alternate.id, enable);
  assert.equal((await activeRecorderAddons(team)).reviewRules.repeatClicks.windowMs, 5000);
  assert.deepEqual((await patch(alternate.id, rollback)).manifest, alternate);
  await install({ ...assertionCoach, assertionCoach: { checkAfterLastAction: false } }, 200);
  await patch(assertionCoach.id, enable);
  await install({ ...navigationWatch, navigationWatch: { warnOnHttp: true, warnOnHostChange: false } }, 200);
  await patch(navigationWatch.id, enable);
  assert.deepEqual((await activeRecorderAddons(team)).reviewRules, {
    navigationWatch: { warnOnHttp: true, warnOnHostChange: false }, assertionCoach: { checkAfterLastAction: false },
  });
  assert.deepEqual(reviewRulesFromAddons((await request(viewer.token)).data.addons), (await activeRecorderAddons(team)).reviewRules);
  for (const pack of [...reviewPacks, alternate]) await request(owner.token, "DELETE", pack.id);
  assert.deepEqual(await activeRecorderAddons(team), { recorderRules: recorder, reviewRules: {} });

  const revised = { ...selectorAdvisor, version: "2.0.0", recorder: { ...recorder, preferredAttributes: ["data-pw"] } };
  const updated = await install(revised, 200, admin.token);
  assert.equal(updated.previousVersion, "1.0.0");
  assert.equal(updated.enabled, false);
  assert.equal(await activeRecorderRules(team), undefined);
  await patch(id, enable);
  assert.deepEqual(await activeRecorderRules(team), revised.recorder);
  const restored = await patch(id, rollback);
  assert.deepEqual(restored.manifest, selectorAdvisor);
  assert.equal(restored.previousVersion, "2.0.0");
  assert.equal(restored.enabled, false);
  assert.equal(await activeRecorderRules(team), undefined);
  const configOnly = await install({ ...selectorAdvisor, recorder: revised.recorder }, 200);
  assert.equal(configOnly.previousVersion, "1.0.0");
  assert.deepEqual((await patch(id, rollback)).manifest, selectorAdvisor);

  for (let index = 2; index < 20; index++) await install({ ...second, id: "pack." + index });
  await install({ ...second, id: "pack.overflow" }, 409);
  await install(revised, 200);
  assert.equal((await request(editor.token)).data.addons.length, 20);
  await patch(id, enable);
  assert.deepEqual((await request(owner.token, "DELETE", id)).data, { ok: true });
  assert.equal(await activeRecorderRules(team), undefined);
  assert.deepEqual(await activeRecorderRules(other.workspaceId), recorder);
  await request(owner.token, "DELETE", id, undefined, 404);
  const events = await prisma.auditEvent.findMany({ where: { workspaceId: team, targetId: id } });
  for (const action of ["install", "enable", "update", "rollback", "remove"]) {
    assert(events.some(event => event.action === "addon." + action));
  }
  assert(events.every(event => [owner.userId, admin.userId].includes(event.actorId)));
  assert(!JSON.stringify(events).includes("preferredAttributes"));
  await prisma.workspace.delete({ where: { id: team } });
  assert.equal(await prisma.workspaceAddon.count({ where: { workspaceId: team } }), 0);
  console.log("Workspace add-ons passed permissions, validation, isolation, concurrent enable, revision history, limits and audit.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
