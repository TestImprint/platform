import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Hono } from "hono";

// Disposable database and mocked GitHub transport: never uses the developer's DB or account.
const directory = await mkdtemp(path.join(tmpdir(), "testimprint-github-"));
const database = path.join(directory, "github.db");
Object.assign(process.env, {
  DATABASE_URL: `file:${database}`, NODE_ENV: "test", RUN_QUEUE_WORKER_DISABLED: "1",
  AUTH_SECRET: "github-test-auth-secret", ENVIRONMENT_SECRET_KEY: "github-test-encryption-secret",
  PUBLIC_APP_URL: "https://qa.example.test", GITHUB_APP_ID: "123", GITHUB_APP_SLUG: "testimprint-test",
  GITHUB_APP_CLIENT_ID: "Iv1.test", GITHUB_APP_CLIENT_SECRET: "test-client-secret", GITHUB_APP_WEBHOOK_SECRET: "test-webhook-secret",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }),
});
await writeFile(database, "");
const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env: process.env, encoding: "utf8" });
assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts");
const helpers = await import("../src/server/github-app.ts");
const { githubAppRoutes } = await import("../src/server/routes/github-app.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const app = new Hono().route("/api/github-app", githubAppRoutes);
const originalFetch = globalThis.fetch;
const calls = [];
let nextCheck = 100;
let failCheckNumber = null;
let recoveryExternalId = null;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  calls.push({ url: url.toString(), method: init.method || "GET", body: init.body && JSON.parse(init.body), authorization: init.headers?.Authorization });
  let result;
  if (url.pathname === "/login/oauth/access_token") result = { access_token: "mock-user-token" };
  else if (url.pathname === "/user/installations") result = { installations: [{ id: 7, account: { login: "acme" } }] };
  else if (url.pathname === "/user/installations/7/repositories") result = { repositories: [{ id: 42, full_name: "acme/app" }] };
  else if (url.pathname === "/app/installations/7/access_tokens") result = { token: "mock-installation-token" };
  else if (url.pathname === "/repos/acme/app") result = { id: 42 };
  else if (/^\/repos\/acme\/app\/commits\/[a-f0-9]+\/check-runs$/.test(url.pathname)) result = { check_runs: [{ id: 999, external_id: recoveryExternalId }] };
  else if (url.pathname === "/repos/acme/app/check-runs" && init.method === "POST") {
    if (nextCheck === failCheckNumber) throw new Error("Simulated GitHub check creation failure");
    result = { id: nextCheck++ };
  }
  else if (/^\/repos\/acme\/app\/check-runs\/\d+$/.test(url.pathname) && init.method === "PATCH") result = { id: 100 };
  else throw new Error(`Unexpected outbound request: ${url}`);
  return new Response(JSON.stringify(result), { status: 200, headers: { "Content-Type": "application/json" } });
};
try {
  const user = await prisma.user.create({ data: { email: "github@test.invalid", password: "unused", workspace: "github" } });
  const workspace = await prisma.workspace.create({ data: { name: "GitHub", slug: "github-test", ownerId: user.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role: "owner" } });
  const session = await createSessionToken(user.id, workspace.id);
  const headers = { Cookie: `session=${session}`, "Content-Type": "application/json" };
  const flow = await prisma.flow.create({ data: { name: "Login", steps: "[]", userId: user.id, workspaceId: workspace.id } });
  const suite = await prisma.suite.create({ data: { name: "PR smoke", userId: user.id, workspaceId: workspace.id, suiteFlows: { create: { flowId: flow.id, position: 0 } } } });
  const install = await app.request("/api/github-app/install", { method: "POST", headers });
  assert.equal(install.status, 200);
  const installUrl = new URL((await install.json()).url);
  assert.equal(installUrl.origin, "https://github.com");
  const state = installUrl.searchParams.get("state");
  assert.throws(() => helpers.verifyGitHubSetupState(`${state}x`), /Invalid/);
  const clock = Date.now;
  Date.now = () => clock() + 11 * 60_000;
  try { assert.throws(() => helpers.verifyGitHubSetupState(state), /Expired/); }
  finally { Date.now = clock; }
  const setup = await app.request(`/api/github-app/setup?state=${encodeURIComponent(state)}&installation_id=7`, { headers });
  assert.equal(setup.status, 302);
  const authorize = new URL(setup.headers.get("location"));
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  const callbackState = authorize.searchParams.get("state");
  const callback = await app.request(`/api/github-app/callback?state=${encodeURIComponent(callbackState)}&code=test-code`, { headers });
  assert.equal(callback.status, 302);
  assert.match(callback.headers.get("location"), /github=connected/);
  const replayCallback = await app.request(`/api/github-app/callback?state=${encodeURIComponent(callbackState)}&code=test-code`, { headers });
  assert.equal(replayCallback.status, 400, "setup authorization must be single-use");
  const connection = await prisma.integration.findFirstOrThrow({ where: { type: "github-app" } });
  assert(!connection.config.includes("acme/app"), "stored connection metadata must be encrypted");
  const mapping = { repositoryId: 42, suiteId: suite.id, previewUrlTemplate: "https://8.8.8.8/pr/{pr}/{sha}", browser: "chromium" };
  const saved = await app.request(`/api/github-app/${connection.id}/mappings`, { method: "PUT", headers, body: JSON.stringify({ mappings: [mapping] }) });
  assert.equal(saved.status, 200);
  const invalidRepo = await app.request(`/api/github-app/${connection.id}/mappings`, { method: "PUT", headers, body: JSON.stringify({ mappings: [{ ...mapping, repositoryId: 999 }] }) });
  assert.equal(invalidRepo.status, 400);
  const privateTarget = await app.request(`/api/github-app/${connection.id}/mappings`, { method: "PUT", headers, body: JSON.stringify({ mappings: [{ ...mapping, previewUrlTemplate: "https://127.0.0.1/{pr}" }] }) });
  assert.equal(privateTarget.status, 400);
  assert.throws(() => helpers.renderGitHubPreviewUrl("https://user:password@example.com/{pr}", 1, "a".repeat(40)), /credentials/);
  assert.throws(() => helpers.renderGitHubPreviewUrl("https://example.com/{branch}", 1, "a".repeat(40)), /only/);
  const payload = { action: "opened", installation: { id: 7 }, repository: { id: 42, full_name: "acme/app" }, pull_request: { number: 9, state: "open", draft: false, head: { sha: "a".repeat(40), ref: "feature/login", repo: { id: 42 } } } };
  const webhook = (value, id, signature = true) => {
    const body = JSON.stringify(value);
    return app.request("/api/github-app/webhook", { method: "POST", headers: { "x-github-delivery": id, "x-github-event": "pull_request", "x-hub-signature-256": signature ? `sha256=${createHmac("sha256", process.env.GITHUB_APP_WEBHOOK_SECRET).update(body).digest("hex")}` : "sha256=bad" }, body });
  };
  assert.equal((await webhook(payload, "invalid", false)).status, 401);
  assert.equal(await prisma.githubWebhookDelivery.count(), 0, "bad signatures must not create database rows");
  const response = await webhook(payload, "delivery-1");
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.runs.length, 1);
  const run = await prisma.run.findUniqueOrThrow({ where: { id: result.runs[0] } });
  assert.equal(run.status, "pending");
  assert.equal(run.targetUrl, `https://8.8.8.8/pr/9/${"a".repeat(40)}`);
  assert.equal(JSON.parse(run.parameters).githubApp.checkRunId, 100);
  assert.equal(calls.find((call) => call.body?.status === "queued")?.authorization, "Bearer mock-installation-token");
  assert.deepEqual(await (await webhook(payload, "delivery-1")).json(), { duplicate: true });
  assert.equal(await prisma.run.count(), 1, "replayed webhook must never duplicate runs");
  const fork = { ...payload, pull_request: { ...payload.pull_request, head: { ...payload.pull_request.head, repo: { id: 999 } } } };
  assert.deepEqual((await (await webhook(fork, "fork-delivery")).json()).runs, []);
  const draft = { ...payload, pull_request: { ...payload.pull_request, draft: true } };
  assert.deepEqual((await (await webhook(draft, "draft-delivery")).json()).runs, []);
  const event = { event: "run.completed", data: { run: { id: run.id, status: "passed", qualityVerdict: { rootRunId: run.id, terminal: false, status: "pending", reasons: ["visual_review_pending"] } }, flow: { name: "Login" } } };
  const persistedConnection = await prisma.integration.findUniqueOrThrow({ where: { id: connection.id } });
  await prisma.run.update({ where: { id: run.id }, data: { status: "passed", qualityFinalizedAt: new Date(), visualReviewStatus: "pending" } });
  await helpers.completeGitHubAppCheck(persistedConnection, event);
  assert.equal(calls.at(-1).body.status, "in_progress");
  assert(!("conclusion" in calls.at(-1).body), "pending review must not set a GitHub conclusion");
  event.data.run.qualityVerdict = { rootRunId: run.id, terminal: true, status: "failed", reasons: ["accessibility_violations"] };
  await prisma.run.update({ where: { id: run.id }, data: { visualReviewStatus: "approved", accessibility: JSON.stringify({ required: true, violationCount: 2 }) } });
  await helpers.completeGitHubAppCheck(persistedConnection, event);
  assert.equal(calls.at(-1).body.conclusion, "failure");
  assert.equal(calls.at(-1).body.status, "completed");
  event.data.run.qualityVerdict = { rootRunId: run.id, terminal: true, status: "passed", reasons: [] };
  await prisma.run.update({ where: { id: run.id }, data: { accessibility: JSON.stringify({ required: true, violationCount: 0 }) } });
  await helpers.completeGitHubAppCheck(persistedConnection, event);
  assert.equal(calls.at(-1).body.conclusion, "success");
  event.data.run.qualityVerdict = { rootRunId: run.id, terminal: false, status: "pending", reasons: ["visual_review_pending"] };
  await helpers.completeGitHubAppCheck(persistedConnection, event);
  assert.equal(calls.at(-1).body.conclusion, "success", "stale event payload must not regress a completed canonical verdict");
  const viewer = await prisma.user.create({ data: { email: "viewer@test.invalid", password: "unused", workspace: "viewer" } });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: viewer.id, role: "viewer" } });
  const viewerToken = await createSessionToken(viewer.id, workspace.id);
  assert.equal((await app.request("/api/github-app/install", { method: "POST", headers: { Cookie: `session=${viewerToken}` } })).status, 403);
  // A forged installation ID is rejected even when the browser has a valid signed setup state.
  const spoofInstall = await app.request("/api/github-app/install", { method: "POST", headers });
  const spoofState = new URL((await spoofInstall.json()).url).searchParams.get("state");
  const spoofSetup = await app.request(`/api/github-app/setup?state=${encodeURIComponent(spoofState)}&installation_id=999`, { headers });
  const spoofCallbackState = new URL(spoofSetup.headers.get("location")).searchParams.get("state");
  const spoofCallback = await app.request(`/api/github-app/callback?state=${encodeURIComponent(spoofCallbackState)}&code=test-code`, { headers });
  assert.equal(spoofCallback.status, 403);
  const secondFlow = await prisma.flow.create({ data: { name: "Checkout", steps: "[]", userId: user.id, workspaceId: workspace.id } });
  await prisma.suiteFlow.create({ data: { suiteId: suite.id, flowId: secondFlow.id, position: 1 } });
  failCheckNumber = nextCheck + 1;
  const failedDispatch = await webhook(payload, "partial-failure");
  assert.equal(failedDispatch.status, 502);
  const failedDelivery = await prisma.githubWebhookDelivery.findUniqueOrThrow({ where: { id: "partial-failure" } });
  assert.equal(failedDelivery.status, "failed");
  const failedRuns = await prisma.run.findMany({ where: { id: { not: run.id } } });
  assert.equal(failedRuns.length, 2);
  assert(failedRuns.every((item) => item.status === "error" && item.qualityFinalizedAt), "partial check preparation must fail all held rows closed");
  assert(calls.some((call) => call.method === "PATCH" && call.url.endsWith(`/check-runs/${failCheckNumber - 1}`) && call.body.conclusion === "failure"), "already-created checks must be finalized on partial setup failure");
  assert.deepEqual(await (await webhook(payload, "partial-failure")).json(), { duplicate: true });
  assert.equal(await prisma.run.count(), 3, "redelivering a partial failure must not duplicate its runs");
  const staleTime = new Date(Date.now() - 10 * 60_000);
  await prisma.githubWebhookDelivery.create({ data: { id: "crashed-dispatch", event: "pull_request", createdAt: staleTime, updatedAt: staleTime } });
  const held = await prisma.run.create({ data: { flowId: flow.id, suiteId: suite.id, userId: user.id, workspaceId: workspace.id, targetUrl: "https://8.8.8.8/", status: "preparing", commitSha: "a".repeat(40), repoSlug: "acme/app", parameters: JSON.stringify({ githubDeliveryId: "crashed-dispatch", githubApp: { integrationId: connection.id, installationId: 7, repoSlug: "acme/app" } }) } });
  recoveryExternalId = held.id;
  await Promise.all([helpers.recoverGitHubDispatches(), helpers.recoverGitHubDispatches()]);
  const recovered = await prisma.run.findUniqueOrThrow({ where: { id: held.id } });
  assert.equal(recovered.status, "error");
  assert(recovered.qualityFinalizedAt);
  assert.equal(JSON.parse(recovered.parameters).githubApp.checkRunId, 999, "recovery must find a Check created before local metadata was persisted");
  assert.equal(JSON.parse(recovered.parameters).githubDispatchRecovered, true);
  assert.equal((await prisma.githubWebhookDelivery.findUniqueOrThrow({ where: { id: "crashed-dispatch" } })).status, "failed");
  assert.equal(calls.filter((call) => call.url.endsWith("/check-runs/999") && call.method === "PATCH").length, 1, "only one recovery owner should finalize the orphan check");
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).status, "passed", "recovery must preserve dispatched work");
  await helpers.recoverGitHubDispatches();
  assert.equal(calls.filter((call) => call.url.endsWith("/check-runs/999") && call.method === "PATCH").length, 1);
  console.log("GitHub App checks passed: OAuth/PKCE binding, spoof/replay rejection, encrypted config, mapping authorization, public preview validation, signed/idempotent webhooks, fork/draft isolation, queued/completed quality checks.");
} finally {
  globalThis.fetch = originalFetch;
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
