import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
const directory = await mkdtemp(join(tmpdir(), "testimprint-platform-ops-"));
Object.assign(process.env, { DATABASE_URL: `file:${join(directory, "test.db")}`, AUTH_SECRET: "platform-test-auth-more-than-thirty-two", ENVIRONMENT_SECRET_KEY: "platform-test-secret-more-than-thirty-two", NODE_ENV: "test", RUN_QUEUE_WORKER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", ALLOW_PRIVATE_WEBHOOKS: "1", TESTIMPRINT_GIT_DIR: join(directory, "git"), TESTIMPRINT_BACKUP_DIR: join(directory, "backups") });
await writeFile(join(directory, "test.db"), "");
const migration = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], { encoding: "utf8", env: process.env }); assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts"), { platformOpsRoutes } = await import("../src/server/routes/platform-ops.ts"), { createSessionToken } = await import("../src/server/auth.ts"), { hashOpaqueToken } = await import("../src/server/connector-auth.ts"), { encryptSecret, decryptSecret } = await import("../src/server/secret-crypto.ts"), { emit } = await import("../src/server/events/emitter.ts"), { drainIntegrationOutbox } = await import("../src/server/platform-outbox.ts"), { definitionHash } = await import("../src/server/definitions.ts"), { tickPlatformOps } = await import("../src/server/platform-ops.ts"), { claimNextRun, clearRunClaimData } = await import("../src/server/run-queue.ts");
const { connectorRoutes } = await import("../src/server/routes/connectors.ts");
const app = new Hono().route("/api/platform-ops", platformOpsRoutes).route("/api/connectors", connectorRoutes);
let requests = [], fail = true;
const receiver = createServer(async (request, response) => { let body = ""; for await (const chunk of request) body += chunk; requests.push({ headers: request.headers, body }); if (request.url.startsWith("/v1/")) { assert.equal(request.headers["x-vault-token"], "vault-test-only"); response.end(JSON.stringify({ data: { data: { password: "vault-resolved-test-password" } } })); return; } response.statusCode = fail ? 503 : 200; response.end("fixture"); });
await new Promise((done) => receiver.listen(0, "127.0.0.1", done)); const origin = `http://127.0.0.1:${receiver.address().port}`;
try {
  const user = await prisma.user.create({ data: { email: "ops-owner@example.test", password: "unused", workspace: "Ops fixture", name: "Operator" } }), viewer = await prisma.user.create({ data: { email: "ops-viewer@example.test", password: "unused", workspace: "Ops fixture" } }), foreignUser = await prisma.user.create({ data: { email: "ops-foreign@example.test", password: "unused", workspace: "Ops fixture" } });
  const workspace = await prisma.workspace.create({ data: { name: "Ops fixture", ownerId: user.id, slug: "ops-fixture", members: { create: [{ userId: user.id, role: "owner" }, { userId: viewer.id, role: "viewer" }] } } }), foreign = await prisma.workspace.create({ data: { name: "Foreign", ownerId: foreignUser.id, slug: "ops-foreign", members: { create: { userId: foreignUser.id, role: "owner" } } } });
  const token = await createSessionToken(user.id, workspace.id), viewerToken = await createSessionToken(viewer.id, workspace.id), foreignToken = await createSessionToken(foreignUser.id, foreign.id);
  const request = async (path, method = "GET", body, auth = token) => { const response = await app.request(path.startsWith("/api/") ? path : `/api/platform-ops/${path}`, { method, headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, data: await response.json() }; };
  assert.equal((await request("options", "GET", undefined, null)).status, 401);
  assert.equal((await request("fleet", "POST", { minWorkers: 1, maxWorkers: 3 }, viewerToken)).status, 403);
  const key = "qvk_platform_write_only"; await prisma.apiKey.create({ data: { workspaceId: workspace.id, userId: user.id, name: "Narrow", prefix: "qvk_platform", tokenHash: hashOpaqueToken(key), scopes: '["read","write"]' } });
  assert.equal((await request("secrets/rotate", "POST", {}, key)).status, 403);
  const step = { id: "inspect", action: "assert", selector: "#done", url: "https://journey.test", tag_name: "div", timestamp: 0, source: "test" };
  const flow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: user.id, name: "Journey", steps: JSON.stringify([step, { ...step, id: "sensitive-entry", action: "input", selector: "#password", value: "must-not-reach-git-manifest", sensitive: true }]) } });
  const otherFlow = await prisma.flow.create({ data: { workspaceId: foreign.id, userId: foreignUser.id, name: "Foreign", steps: JSON.stringify([step]) } });
  assert.equal((await request("git", "POST", { name: "Forbidden", flowIds: [otherFlow.id] })).status, 404);
  const project = await request("git", "POST", { name: "Reviewed tests", flowIds: [flow.id] }); assert.equal(project.status, 201, JSON.stringify(project.data));
  const exported = await request(`git/${project.data.record.id}/export`, "POST", { version: 1 }); assert.equal(exported.status, 200, JSON.stringify(exported.data)); assert.match(exported.data.commit, /^[0-9a-f]{40}$/); assert(!JSON.stringify(exported.data.manifest).includes("must-not-reach-git-manifest"));
  assert.equal((await request(`git/${project.data.record.id}`, "GET", undefined, foreignToken)).status, 404);
  assert.equal((await request(`git/${project.data.record.id}/export`, "POST", { version: 1 })).status, 409);
  let inspected = await request(`git/${project.data.record.id}/inspect`, "POST", {}); assert.equal(inspected.status, 200); assert.deepEqual(inspected.data.drift, []);
  const file = join(directory, "git", workspace.id, project.data.record.id, "testimprint.manifest.json"), manifest = JSON.parse(await readFile(file, "utf8")); manifest.definitions[0].definition.steps[0].selector = "#reviewed"; manifest.definitions[0].hash = definitionHash(manifest.definitions[0].definition); await writeFile(file, JSON.stringify(manifest));
  inspected = await request(`git/${project.data.record.id}/inspect`, "POST", {}); assert.equal(inspected.data.drift.length, 1);
  assert.equal((await request(`git/${project.data.record.id}/import`, "POST", { manifestHash: "0".repeat(64) })).status, 409);
  const imported = await request(`git/${project.data.record.id}/import`, "POST", { manifestHash: inspected.data.manifestHash }); assert.equal(imported.status, 200, JSON.stringify(imported.data)); assert.equal(imported.data.draftIds.length, 1); assert.equal(JSON.parse((await prisma.flow.findUniqueOrThrow({ where: { id: flow.id } })).steps)[0].selector, "#done", "Git import cannot bypass review/publish");
  const bareRemote = join(directory, "review-remote.git"); assert.equal(spawnSync("git", ["init", "--bare", bareRemote], { encoding: "utf8" }).status, 0); process.env.TESTIMPRINT_GIT_REMOTE_FIXTURE = bareRemote;
  const remoteProject = await request("git", "POST", { name: "Configured remote adapter", flowIds: [flow.id], remoteAdapter: "FIXTURE" }); assert.equal(remoteProject.status, 201);
  const pushed = await request(`git/${remoteProject.data.record.id}/export`, "POST", { version: 1, push: true }); assert.equal(pushed.status, 200, JSON.stringify(pushed.data)); assert.equal(pushed.data.pushed, true);
  const remoteManifest = spawnSync("git", ["--git-dir", bareRemote, "show", `${pushed.data.branch}:testimprint.manifest.json`], { encoding: "utf8" }); assert.equal(remoteManifest.status, 0, remoteManifest.stderr); assert(JSON.parse(remoteManifest.stdout).definitions.some((item) => item.id === flow.id));
  const integration = await prisma.integration.create({ data: { userId: user.id, workspaceId: workspace.id, name: "Local fixture receiver", type: "generic", url: origin, secret: "fixture-hmac-key", events: '["heal.approved"]' } });
  const payload = { event: "heal.approved", data: { healId: "heal-fixture", runId: "run-fixture", flowId: flow.id, flowName: "Journey", stepIndex: 0, originalSelector: "#old", suggestedSelector: "#new", confidence: 1, status: "approved" } };
  await Promise.all([emit(workspace.id, payload), emit(workspace.id, payload)]); let outbox = await prisma.integrationOutbox.findMany({ where: { workspaceId: workspace.id } }); assert.equal(outbox.length, 1); assert.equal(outbox[0].status, "pending"); assert(!outbox[0].payload.includes("heal-fixture")); assert.equal(requests.length, 1, "CAS prevents concurrent delivery of one event");
  fail = false; await Promise.all([drainIntegrationOutbox(new Date(Date.now() + 60000)), drainIntegrationOutbox(new Date(Date.now() + 60000))]); outbox = await prisma.integrationOutbox.findMany({ where: { workspaceId: workspace.id } }); assert.equal(outbox[0].status, "delivered"); assert.equal(requests.length, 2); assert.equal(requests[0].headers["idempotency-key"], requests[1].headers["idempotency-key"]);
  const exposed = await request("outbox"); assert(!JSON.stringify(exposed).includes("suggestedSelector")); assert(!JSON.stringify(exposed).includes("fixture-hmac-key")); assert.equal((await request("outbox", "GET", undefined, foreignToken)).data.items.length, 0);
  await prisma.integrationOutbox.update({ where: { id: outbox[0].id }, data: { status: "pending", attempts: 7, nextAttemptAt: new Date(0) } }); fail = true; await drainIntegrationOutbox(); assert.equal((await prisma.integrationOutbox.findUniqueOrThrow({ where: { id: outbox[0].id } })).status, "dead"); fail = false; assert.equal((await request(`outbox/${outbox[0].id}/replay`, "POST", {})).status, 200); assert.equal((await prisma.integrationOutbox.findUniqueOrThrow({ where: { id: outbox[0].id } })).status, "delivered");
  // Protect both newly queued events and unsanitized ciphertext from older releases.
  const { enqueueIntegration } = await import("../src/server/platform-outbox.ts");
  const { formatPayload, formatEmail, formatGitHubCheckRun } = await import("../src/server/events/formatters.ts");
  const targetUrl = "https://user:canary@example.test:8443/canary?access_token=canary#canary";
  const data = {
    run: { id: "failed-run", status: "failed", environment: "test", browser: "chromium", targetUrl, duration: 20,
      createdAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
      metrics: { budgetPassed: false, fcp: 145, lcp: "canary", extra: { token: "canary" } },
      accessibility: { violationCount: 2, violations: [{ nodes: [{ target: "canary" }] }] },
      failureCluster: { id: "cluster", title: "canary", category: "real_regression" } },
    failedStep: { action: "click", stepIndex: 2, selector: 'input[value="canary"]', errorMessage: "canary" },
    flow: { id: flow.id, name: "Checkout", source: "web" }, suite: null,
    ci: { commitSha: "a".repeat(40), repoSlug: "acme/app" },
  };
  const events = [
    { event: "run.completed", data }, { event: "run.failed", data },
    { event: "schedule.fired", data: { scheduleId: "id", scheduleName: "Nightly", suiteId: "suite", suiteName: "Tests",
      environment: "test", browser: "chromium", runIds: ["failed-run"], targetUrl } },
    ...["heal.approved", "heal.suggested"].map(event => ({ event, data: { ...payload.data, originalSelector: "canary", suggestedSelector: "canary" } })),
  ];
  for (const raw of events) {
    const row = await enqueueIntegration(workspace.id, integration.id, raw);
    const safe = JSON.parse(decryptSecret(row.payload));
    assert.doesNotMatch(JSON.stringify(safe), /canary/);
    if (raw.event.startsWith("run.")) {
      assert.equal(safe.data.run.targetUrl, "https://example.test:8443");
      assert.deepEqual(safe.data.run.metrics, { budgetPassed: false, fcp: 145 });
      assert.deepEqual(safe.data.run.accessibility, { violationCount: 2 });
      assert.equal(safe.data.failedStep.stepIndex, 2);
      assert.equal(safe.data.run.failureCluster.category, "real_regression");
      assert.equal(safe.data.flow.name, "Checkout");
    }
    const rendered = ["generic", "slack", "discord", "pagerduty"].map(type => formatPayload(type, safe));
    rendered.push(formatEmail(safe, origin), formatGitHubCheckRun(safe, origin));
    assert.doesNotMatch(JSON.stringify(rendered), /canary/);
    assert.match(JSON.stringify(raw), /canary/);
    await prisma.integrationOutbox.update({ where: { id: row.id }, data: { attempts: 1, payload: encryptSecret(JSON.stringify(raw)) } });
    const result = await drainIntegrationOutbox();
    assert.equal(result.delivered, 1);
    const body = JSON.parse(requests.at(-1).body);
    assert.doesNotMatch(requests.at(-1).body, /canary/);
    assert.equal(body.event, raw.event);
    assert.deepEqual(body.data, safe.data);
  }
  // Old ciphertext survives key rollout; rotation preserves values and scope.
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(process.env.ENVIRONMENT_SECRET_KEY).digest(), iv), encrypted = Buffer.concat([cipher.update("legacy-password"), cipher.final()]), legacy = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64"); assert.equal(decryptSecret(legacy), "legacy-password");
  const environment = await prisma.environment.create({ data: { workspaceId: workspace.id, name: "ops-test", label: "Ops", baseUrl: "https://journey.test", variables: { create: { key: "PASSWORD", isSecret: true, value: legacy } } } });
  process.env.ENVIRONMENT_SECRET_KEYRING = JSON.stringify({ next: "next-platform-test-key-more-than-thirty-two" }); process.env.ENVIRONMENT_SECRET_KEY_ID = "next";
  assert.equal(decryptSecret(legacy), "legacy-password"); assert(encryptSecret("new-password").startsWith("qv2:next:")); const rotated = await request("secrets/rotate", "POST", {}); assert.equal(rotated.status, 200, JSON.stringify(rotated.data)); assert.deepEqual(rotated.data.failures, []); const variable = await prisma.environmentVariable.findFirstOrThrow({ where: { environmentId: environment.id } }); assert(variable.value.startsWith("qv2:next:")); assert.equal(decryptSecret(variable.value), "legacy-password");
  process.env.TESTIMPRINT_VAULT_ADDR = origin; process.env.TESTIMPRINT_VAULT_TOKEN = "vault-test-only"; const { resolveSecretValue } = await import("../src/server/platform-secrets.ts"); assert.equal(await resolveSecretValue("vault://secret/qa/account#password"), "vault-resolved-test-password"); await assert.rejects(() => resolveSecretValue("vault://secret/../account#password"));
  const backup = await request("backups", "POST", { drill: true }); assert.equal(backup.status, 201, JSON.stringify(backup.data)); assert.equal(backup.data.record.status, "drilled"); assert(!JSON.stringify(backup.data).includes("fileName")); assert.equal((await request(`backups/${backup.data.record.id}/drill`, "POST", {})).data.status, "passed"); assert.equal((await request(`backups/${backup.data.record.id}/drill`, "POST", {}, foreignToken)).status, 404); const backupRow = await prisma.labRecord.findUniqueOrThrow({ where: { id: backup.data.record.id } }); await writeFile(join(directory, "backups", JSON.parse(backupRow.data).fileName), "corrupt fixture"); assert.equal((await request(`backups/${backupRow.id}/drill`, "POST", {})).status, 503); assert.equal((await prisma.labRecord.findUniqueOrThrow({ where: { id: backupRow.id } })).status, "drill-failed"); assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email, "ops-owner@example.test");
  const plan = await request("fleet/plan", "POST", { flowIds: [flow.id, otherFlow.id], workers: 2 }); assert.equal(plan.status, 200); assert.equal(plan.data.bins.flatMap((bin) => bin.flows).length, 1, "Plans never include foreign definitions");
  // Fair queue does not give a busy tenant every slot; stale aging remains bounded.
  process.env.RUN_WORKER_CONCURRENCY = "4"; const active = await prisma.run.create({ data: { workspaceId: workspace.id, userId: user.id, flowId: flow.id, targetUrl: "https://journey.test", status: "running", workerClaimToken: "fixture-active", workerLeaseExpiresAt: new Date(Date.now() + 60000) } }); const ownQueued = await prisma.run.create({ data: { workspaceId: workspace.id, userId: user.id, flowId: flow.id, targetUrl: "https://journey.test" } }), foreignQueued = await prisma.run.create({ data: { workspaceId: foreign.id, userId: foreignUser.id, flowId: otherFlow.id, targetUrl: "https://journey.test" } }); assert.equal((await request("fleet", "POST", { minWorkers: 1, maxWorkers: 1, targetQueuePerWorker: 2, adapter: "process" })).status, 200); assert.equal(await claimNextRun(prisma, ownQueued.id), null, "The workspace maxWorkers cap is enforced in the atomic claim, not only in the plan"); const claim = await claimNextRun(prisma); assert.equal(claim.runId, foreignQueued.id); await prisma.run.updateMany({ where: { id: { in: [active.id, ownQueued.id, foreignQueued.id] } }, data: { status: "error", qualityFinalizedAt: new Date(), ...clearRunClaimData } });
  const { runnerEnvironment } = await import("../src/server/platform-runner-env.ts");
  const isolated = runnerEnvironment("fixture-child-token", { ...process.env, NODE_ENV: "production", ANTHROPIC_API_KEY: "must-not-inherit-ai-key", RESEND_API_KEY: "must-not-inherit-email-key", GITHUB_TOKEN: "must-not-inherit-git-key" });
  assert.equal(isolated.AUTH_SECRET, undefined); assert.equal(isolated.ANTHROPIC_API_KEY, undefined); assert.equal(isolated.TESTIMPRINT_VAULT_TOKEN, undefined);
  const dbFactoryUrl = pathToFileURL(resolve("src/server/platform-runner-env.ts")).href, cryptoUrl = pathToFileURL(resolve("src/server/secret-crypto.ts")).href;
  const inspectionCode = `import 'dotenv/config'; import {createRuntimePrismaClient} from ${JSON.stringify(dbFactoryUrl)}; import {encryptSecret,decryptSecret} from ${JSON.stringify(cryptoUrl)}; const p=createRuntimePrismaClient(); await p.$connect(); console.log(JSON.stringify({auth:!!process.env.AUTH_SECRET,ai:!!process.env.ANTHROPIC_API_KEY,email:!!process.env.RESEND_API_KEY,git:!!process.env.GITHUB_TOKEN,vault:!!process.env.TESTIMPRINT_VAULT_TOKEN,engineKeys:Object.keys(p._engineConfig.env),decrypts:decryptSecret(encryptSecret('fixture'))==='fixture'})); await p.$disconnect();`;
  const inspectedEnv = await promisify(execFile)(process.execPath, ["--import", resolve("src/server/platform-runner-bootstrap.mjs"), "--import", "tsx", "--input-type=module", "--eval", inspectionCode], { env: isolated, timeout: 90000, maxBuffer: 1024 * 1024 });
  const envReceipt = JSON.parse(inspectedEnv.stdout); assert.deepEqual({ ...envReceipt, engineKeys: undefined }, { auth: false, ai: false, email: false, git: false, vault: false, decrypts: true, engineKeys: undefined }); assert(!envReceipt.engineKeys.includes("AUTH_SECRET"), "Prisma must not reload API secrets from the repository .env");
  // A configured process fleet actually executes a frozen API journey in an
  // isolated child and publishes its canonical outcome; this is not a plan-only test.
  process.env.ALLOW_PRIVATE_API_TARGETS = "1";
  const apiFlow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: user.id, name: "Fleet API fixture", steps: JSON.stringify([{ ...step, id: "fleet-api", action: "api", selector: "", api: { method: "GET", url: origin + "/fleet-probe", assertions: { status: 200 } } }]) } });
  const { freezeFlowDefinition, freezeRunEnvironment } = await import("../src/server/definitions.ts"), { spawnFleetWorker } = await import("../src/server/platform-fleet.ts"), { getQualityVerdict } = await import("../src/server/quality-verdict.ts");
  const frozen = await prisma.$transaction((tx) => freezeFlowDefinition(tx, workspace.id, apiFlow.id, user.id));
  const fleetRun = await prisma.run.create({ data: { workspaceId: workspace.id, userId: user.id, flowId: apiFlow.id, targetUrl: origin, ...frozen, environmentSnapshot: await freezeRunEnvironment(prisma, workspace.id) } });
  const fleetClaim = await claimNextRun(prisma, fleetRun.id); assert(fleetClaim);
  const worker = await spawnFleetWorker(fleetClaim), workerTimeout = setTimeout(() => worker.kill("SIGKILL"), 90000);
  const workerExit = await new Promise((done, reject) => { worker.once("exit", done); worker.once("error", reject); }); clearTimeout(workerTimeout); assert.equal(workerExit, 0);
  assert.equal((await getQualityVerdict(workspace.id, fleetRun.id)).status, "passed");
  await prisma.qualityPolicy.upsert({ where: { workspaceId: workspace.id }, create: { workspaceId: workspace.id, retryLimit: 0 }, update: { retryLimit: 0 } });
  const syntheticConnectorToken = "synthetic-private-fixture-only";
  const suite = await prisma.suite.create({ data: { workspaceId: workspace.id, userId: user.id, name: "Regional journey", suiteFlows: { create: { flowId: flow.id, position: 0 } } } }); const location = await prisma.privateLocation.create({ data: { workspaceId: workspace.id, userId: user.id, name: "EU fixture region", enrollmentTokenHash: "unused", connectorTokenHash: hashOpaqueToken(syntheticConnectorToken), status: "online", lastSeenAt: new Date(), capabilities: '["chromium"]' } });
  const journey = await request("synthetics", "POST", { name: "Checkout SLO", suiteId: suite.id, targetUrl: "https://journey.test", regions: [{ name: "EU", locationId: location.id }], enabled: false }); assert.equal(journey.status, 201, JSON.stringify(journey.data)); const dispatched = await request(`synthetics/${journey.data.record.id}/run`, "POST", { version: 1 }); assert.equal(dispatched.status, 200, JSON.stringify(dispatched.data)); const sample = dispatched.data.samples[0]; assert.equal(sample.status, "pending"); assert.equal(sample.data.runIds.length, 1); const run = await prisma.run.findUniqueOrThrow({ where: { id: sample.data.runIds[0] } }); assert.equal(run.privateLocationId, location.id); assert(run.executionDefinition, "synthetics dispatch a real frozen journey run");
  const privateClaim = await request("/api/connectors/jobs/claim", "POST", { evidence: true }, syntheticConnectorToken); assert.equal(privateClaim.status, 200); assert.equal(privateClaim.data.job.runId, run.id);
  const privateCompletion = await request(`/api/connectors/jobs/${run.id}/complete`, "POST", { claimToken: privateClaim.data.job.claimToken, status: "failed", duration: 100, stepResults: [{ stepIndex: 0, stepId: "inspect", action: "assert", selector: "#done", status: "failed", duration: 100, errorMessage: "Fixture observed journey assertion failed" }] }, syntheticConnectorToken); assert.equal(privateCompletion.status, 200, JSON.stringify(privateCompletion.data)); await tickPlatformOps(); const slo = await request(`synthetics/${journey.data.record.id}/slo`); assert.equal(slo.data.breached, true); assert.equal((await request("incidents")).data.records.length, 1);
  const currentJourney = await prisma.labRecord.findUniqueOrThrow({ where: { id: journey.data.record.id } }); assert.equal((await request(`synthetics/${currentJourney.id}/maintenance`, "POST", { minutes: 10, reason: "Fixture maintenance" })).status, 201); assert.equal((await request(`synthetics/${currentJourney.id}/run`, "POST", { version: currentJourney.version })).status, 409);
  await prisma.integration.update({ where: { id: integration.id }, data: { enabled: false } });
  console.log("Platform operations API passed: Git review/drift, outbox retries/CAS/DLQ/replay, key rollout/Vault, verified online backup/drill/corruption, queue fairness and real isolated process execution, actual synthetic dispatch/SLO/maintenance and workspace/role/API scopes.");
} finally { await prisma.$disconnect(); await new Promise((done) => receiver.close(done)); await rm(directory, { recursive: true, force: true }); }
