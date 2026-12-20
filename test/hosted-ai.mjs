import assert from "node:assert/strict";
import { Hono } from "hono";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

await withHostedAuth("test", async ({ prisma }) => {
  const origin = "https://app.example.test";
  Object.assign(process.env, {
    PUBLIC_APP_URL: origin, TESTIMPRINT_AI_API_KEY: "",
    AI_PROVIDER: "openai", AI_MODEL: "other-model", OPENAI_API_KEY: "wrong-key",
    OPENAI_BASE_URL: "https://invalid.example.test", AI_BASE_URL: "https://invalid.example.test",
    OPENAI_ORG_ID: "wrong-org", OPENAI_PROJECT_ID: "wrong-project",
  });
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { hostedPolicy } = await import("../src/server/hosted-policy.ts");
  const { aiStudioRoutes } = await import("../src/server/routes/ai-studio.ts");
  const { aiSettingsRoutes } = await import("../src/server/routes/ai-settings.ts");
  const { testCaseRoutes } = await import("../src/server/routes/test-cases.ts");
  const { getHostedAIStatus, hostedSpecPreview, isAiOptedIn, setAiOptIn } = await import("../src/server/hosted-ai.ts");
  const { resolveAI } = await import("../src/server/ai/config.ts");
  const { redact } = await import("../src/lib/ai-mask.ts");
  const api = () => new Hono().route("/api/ai-studio", aiStudioRoutes)
    .route("/api/ai", aiSettingsRoutes).route("/api/test-cases", testCaseRoutes);
  const app = new Hono().use("/api/*", hostedPolicy).route("/", api());
  const unguarded = api();

  const calls = [];
  let fail = false;
  const secret = "sk-test-disposable-pilot";
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body), headers: new Headers(init.headers), redirect: init.redirect });
    if (fail) return Response.json({ error: { message: secret + " private supplier error" } }, { status: 503 });
    const content = JSON.stringify({
      cases: [{ title: "Empty basket", steps: [{ instruction: "Remove all items", expectedResult: "Total is zero" }] }],
      warnings: ["password=provider-output"],
    });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  };

  async function member(role, team) {
    const { id: userId } = await prisma.user.create({ data: {
      email: role + "@example.test", emailVerified: new Date(), password: "", workspace: role,
    } });
    const workspaceId = team || (await prisma.workspace.create({ data: { name: role, slug: role, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: { userId, workspaceId, role } });
    return { userId, workspaceId, token: await createSessionToken(userId, workspaceId) };
  }
  const owner = await member("owner");
  const { workspaceId, userId } = owner;
  const editor = await member("editor", workspaceId);
  const viewer = await member("viewer", workspaceId);
  const key = "qvk_disposable";
  await prisma.apiKey.create({ data: { userId, workspaceId, prefix: "qvk_", name: "fixture", tokenHash: hashOpaqueToken(key) } });
  const headers = actor => ({ "Content-Type": "application/json", "X-Workspace": workspaceId,
    Authorization: "Bearer " + actor.token, Origin: origin });
  const model = "gpt-5.4-mini-2026-03-17";
  const raw = "Clear basket for customer@example.test at https://shop.test and verify total\npassword=private-value";
  const text = redact(raw);
  assert.doesNotMatch(text, /@example|shop\.test|private-value/);
  const input = { workspaceId, provider: "openai", model, task: "spec", specification: text, consent: true };
  const send = (actor = owner, changes = {}, server = app) =>
    server.request("/api/ai-studio/preview", { method: "POST", headers: headers(actor), body: JSON.stringify({ ...input, ...changes }) });
  const status = async (actor = owner) => {
    const result = await app.request("/api/ai/status", { headers: headers(actor) });
    assert.equal(result.status, 200);
    assert.match(result.headers.get("cache-control"), /no-store/);
    const data = await result.json();
    assert.equal(data.provider, null);
    assert.doesNotMatch(JSON.stringify(data), /globalSpent|globalLimit|sk-test|wrong-key/);
    return data.pilot;
  };
  const switchPilot = (key, enabled = true) => prisma.hostedPilotControl.upsert({
    where: { key }, update: { enabled }, create: { key, enabled, updatedBy: userId },
  });

  assert.equal((await app.request("/api/ai-studio/preview", { method: "POST" })).status, 401);
  for (const server of [app, unguarded]) {
    for (const path of ["ai-studio/sources", "ai-studio/runs", "ai-studio/usage", "ai/settings"]) {
      assert.equal((await server.request("/api/" + path, { headers: headers(owner) })).status, 403);
    }
    for (const path of ["ai-studio/run-preview", "ai/settings/test"]) {
      assert.equal((await server.request("/api/" + path, { method: "POST", headers: headers(owner) })).status, 403);
    }
    assert.equal((await send(owner, { task: "gaps" }, server)).status, 400);
  }
  assert.equal(await status(), null);
  assert.equal((await send()).status, 403);
  await switchPilot("ai");
  await switchPilot("ai:" + workspaceId);
  assert.equal((await getHostedAIStatus(workspaceId)).configured, false);
  await assert.rejects(resolveAI(workspaceId));
  await assert.rejects(setAiOptIn(workspaceId, true, userId));
  process.env.TESTIMPRINT_AI_API_KEY = secret;
  assert.equal((await send()).status, 403);
  await assert.rejects(setAiOptIn(workspaceId, true, editor.userId));
  assert.equal(await isAiOptedIn(workspaceId), false);
  await setAiOptIn(workspaceId, true, userId);
  assert.deepEqual(await status(editor), { workspaceId, provider: "openai", model, used: 0, limit: 25, paused: false });
  assert.equal(await status(viewer), null);
  for (const Origin of ["", "https://other.example.test"]) {
    const denied = await unguarded.request("/api/ai-studio/preview", {
      method: "POST", headers: { ...headers(owner), Origin }, body: JSON.stringify(input),
    });
    assert.equal(denied.status, 403);
  }
  await assert.rejects(hostedSpecPreview(workspaceId, userId, { ...input, consent: false }), { status: 400 });
  await assert.rejects(hostedSpecPreview(workspaceId, viewer.userId, input), { status: 403 });
  await prisma.workspace.update({ where: { id: workspaceId }, data: { ownerId: editor.userId } });
  assert.equal(await isAiOptedIn(workspaceId), false, "Ownership transfer requires consent from the new owner");
  assert.equal((await send()).status, 403);
  await prisma.workspace.update({ where: { id: workspaceId }, data: { ownerId: userId } });
  for (const control of ["ai", "ai:" + workspaceId]) {
    await switchPilot(control, false);
    assert.equal(await status(), null);
    assert.equal((await send()).status, 403);
    await switchPilot(control);
  }
  for (const change of [{ task: "automation" }, { task: "cleanup" }, { model: "arbitrary" }, { provider: "ollama" },
    { consent: false }, { consent: undefined }, { projectId: "unexpected" }]) {
    assert.equal((await send(owner, change)).status, 400);
  }
  assert.equal((await send({ token: key })).status, 403);
  assert.equal((await send(viewer)).status, 403);
  assert.equal((await send(owner, { workspaceId: "another" })).status, 409);
  assert.equal((await send(owner, { specification: raw })).status, 422);
  assert.equal((await send(owner, { specification: "文".repeat(6000) })).status, 413);
  assert.equal(calls.length, 0);
  assert.equal(await prisma.hostedAiUsage.count(), 0);

  const result = await send(editor);
  assert.equal(result.status, 200);
  const draft = await result.json();
  assert.equal(draft.cases[0].title, "Empty basket");
  assert.doesNotMatch(JSON.stringify(draft), /provider-output/);
  assert.equal(await prisma.testCase.count(), 0);
  assert.equal(calls.length, 1);
  const { url, body, headers: sentHeaders, redirect } = calls[0];
  assert.equal(url, "https://api.openai.com/v1/chat/completions");
  assert.equal(sentHeaders.get("Authorization"), "Bearer " + secret);
  assert.equal(sentHeaders.get("OpenAI-Organization"), null);
  assert.equal(sentHeaders.get("OpenAI-Project"), null);
  assert.equal(redirect, "error");
  assert.equal(body.model, model);
  assert.equal(body.store, false);
  assert.equal(body.service_tier, "default");
  assert.equal(body.max_completion_tokens, 4096);
  assert.deepEqual(body.messages.slice(1), [{ role: "user", content: JSON.stringify({ specification: text }) }]);
  assert.doesNotMatch(JSON.stringify(body), /wrong-key|customer@example|private-value|shop\.test|sk-test/);
  assert.equal((await status()).used, 1);
  const saved = await app.request("/api/test-cases", {
    method: "POST", headers: headers(editor), body: JSON.stringify({ ...draft.cases[0], workspaceId, status: "draft" }),
  });
  assert.ok(saved.ok);
  assert.equal(await prisma.testCase.count({ where: { workspaceId, status: "draft" } }), 1);

  fail = true;
  const failed = await send(editor);
  assert.equal(failed.status, 502);
  assert.doesNotMatch(await failed.text(), /sk-test|supplier/);
  assert.equal(calls.length, 2, "Never retry or fall back after provider failure");
  assert.equal((await status()).used, 2);
  fail = false;
  assert.equal((await send(editor)).status, 200);
  assert.equal((await send(editor)).status, 429);
  assert.equal(calls.length, 3);

  await setAiOptIn(workspaceId, false, userId);
  assert.equal(await status(), null);
  assert.equal((await send()).status, 403);
  await setAiOptIn(workspaceId, true, userId);
  assert.equal((await status()).used, 3, "Toggling consent must not reset usage");
  await prisma.hostedAiUsage.createMany({ data: Array.from({ length: 3 }, () => ({ workspaceId, userId: "prior" })) });
  assert.equal((await send()).status, 429, "Workspace rate limit spans multiple users");
  assert.equal(calls.length, 3);
  assert.doesNotMatch(JSON.stringify(await prisma.labRecord.findMany()), /basket|provider-output|private-value/);
  assert.doesNotMatch(JSON.stringify(await prisma.auditEvent.findMany()), /basket|provider-output|private-value/);

  // Fill from a different user to challenge the workspace cap without hitting
  // the per-user rate limit. The final request must be reserved exactly once.
  const now = new Date();
  const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  await prisma.hostedAiUsage.create({ data: { workspaceId, userId, createdAt: previousMonth } });
  assert.equal((await status()).used, 6);
  await prisma.hostedAiUsage.deleteMany({ where: { workspaceId } });
  const firstDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  await prisma.hostedAiUsage.createMany({ data: Array.from({ length: 24 }, () => ({
    workspaceId, userId: "prior", createdAt: firstDay,
  })) });
  const race = await Promise.all([send(), send()]);
  assert.deepEqual(race.map(response => response.status).sort(), [200, 429]);
  assert.equal((await status()).used, 25);
  assert.equal(calls.length, 4);
  await prisma.hostedAiUsage.deleteMany({ where: { workspaceId } });
  await prisma.hostedAiUsage.createMany({ data: Array.from({ length: 399 }, () => ({
    userId: "prior", workspaceId: "deleted-workspace",
  })) });
  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 429);
  assert.equal((await status()).paused, true);
  assert.equal(calls.length, 5);
  assert.deepEqual(await getHostedAIStatus(workspaceId), {
    configured: true, enabled: true, optedIn: true, used: 1, limit: 25, globalSpent: 20, globalLimit: 20,
  });
  await prisma.workspace.delete({ where: { id: workspaceId } });
  assert.equal(await prisma.hostedAiUsage.count(), 400);
  console.log("Hosted AI passed for consent, redaction, pinned provider, permissions, manual save and atomic limits.");
});
