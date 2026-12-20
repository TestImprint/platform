import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "testimprint-ai-"));
const database = join(directory, "fixture.db");
const operatorKey = "operator-test-secret";
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(),
  ENVIRONMENT_SECRET_KEY_ID: "default", ENVIRONMENT_SECRET_KEYRING: "{}",
  NODE_ENV: "test", REDIS_URL: "", RUN_QUEUE_WORKER_DISABLED: "1", CHECKPOINT_DISABLE: "1",
  AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: operatorKey, AI_MODEL: "operator-test-model",
  AI_BASE_URL: "https://operator.example.invalid", ANTHROPIC_BASE_URL: "https://operator.example.invalid",
  OLLAMA_BASE_URL: "https://local.example.invalid/v1", OLLAMA_API_KEY: "local-test-secret",
});

const originalFetch = globalThis.fetch;
const calls = [];
let answer = { status: "ok" };
let failed = false;
globalThis.fetch = async (url, init) => {
  const headers = new Headers(init.headers);
  const body = JSON.parse(init.body);
  calls.push({ url: String(url), body, headers });
  if (failed) return Response.json({ error: { message: "provider-secret-echo " + headers.get("authorization") } }, { status: 401 });
  const text = JSON.stringify(answer);
  if (String(url).endsWith("/messages")) {
    return Response.json({ content: [{ type: "text", text }], stop_reason: "end_turn" });
  }
  return Response.json({ choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }] });
};
let prisma;
try {
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    env: process.env, encoding: "utf8",
  });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { resolveAI, AIUnavailable } = await import("../src/server/ai/config.ts");
  const { runTriageForRun } = await import("../src/server/ai/runTriage.ts");
  const { decryptSecret } = await import("../src/server/secret-crypto.ts");

  async function member(name, team, role = "owner", grants = {}) {
    const { id: userId } = await prisma.user.create({ data: { email: name + "@example.test", password: "", workspace: name } });
    const workspaceId = team ?? (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: {
      userId, workspaceId, role, permissionOverrides: JSON.stringify(grants),
    } });
    return { userId, workspaceId, token: await createSessionToken(userId, workspaceId) };
  }
  const owner = await member("owner");
  const { workspaceId, userId } = owner;
  const other = await member("other");
  const viewer = await member("viewer", workspaceId, "viewer");
  const delegated = await member("delegate", workspaceId, "editor", { "integrations:manage": true });
  const restricted = await member("restricted", workspaceId, "admin", { "integrations:manage": false });
  const key = { token: "qvk_" + randomUUID() };
  await prisma.apiKey.create({ data: {
    name: "fixture", prefix: key.token.slice(0, 12), userId, workspaceId,
    tokenHash: hashOpaqueToken(key.token), scopes: JSON.stringify(["*"]),
  } });

  const secretPattern = /test-secret|encryptedApiKey|apiKey"|qv2:|provider-secret-echo/i;
  async function api(actor, method, body, expected = 200, path = "/api/ai/settings") {
    const response = await app.request(path, {
      method, body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + actor.token },
    });
    const text = await response.text();
    assert.doesNotMatch(text, secretPattern, "Never echo provider credentials");
    assert.equal(response.status, expected, method + " " + path + " " + text.slice(0, 300));
    if (path.startsWith("/api/ai/") && expected === 200) assert.match(response.headers.get("Cache-Control"), /no-store/);
    return JSON.parse(text);
  }
  const put = (body, status, actor = owner) => api(actor, "PUT", body, status);
  const probe = (body, status, actor = owner) => api(actor, "POST", body, status, "/api/ai/settings/test");
  const settings = () => api(owner, "GET");
  const status = () => api(viewer, "GET", undefined, 200, "/api/ai/status");
  const remove = (provider, actor = owner) => api(actor, "DELETE", { workspaceId, provider });
  const anth = { provider: "anthropic", model: "anth-test", workspaceId };
  const oai = { provider: "openai", model: "openai-test", workspaceId };
  const aKey = "anthropic-test-secret";
  const oKey = "openai-test-secret";
  const another = { ...oai, workspaceId: other.workspaceId };

  assert.equal((await settings()).source, "server");
  assert.equal((await resolveAI(workspaceId)).apiKey, operatorKey);
  await api({ token: "invalid" }, "GET", undefined, 401);
  for (const actor of [viewer, restricted, key]) {
    await api(actor, "GET", undefined, 403);
    await put({ ...oai, apiKey: oKey }, 403, actor);
    await probe({ ...oai, apiKey: oKey }, 403, actor);
    await api(actor, "DELETE", { workspaceId, provider: "openai" }, 403);
  }
  await put({ ...another, apiKey: oKey }, 409);
  await probe({ ...another, apiKey: oKey }, 409);
  await api(owner, "DELETE", { workspaceId: other.workspaceId, provider: "openai" }, 409);
  await put({ ...oai, apiKey: oKey, baseURL: "https://wrong.example.invalid" }, 400);
  await put({ ...oai, apiKey: oKey, provider: "unknown" }, 400);
  await put({ ...oai, apiKey: oKey, model: "sk-" + oKey }, 400);
  await put(oai, 400);
  await probe(oai, 400);
  assert.equal(calls.length, 0);

  // A draft connection test sends a tiny synthetic probe, with no persistent change.
  assert.deepEqual(await probe({ ...oai, apiKey: oKey }), { ok: true });
  assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions");
  assert.equal(calls[0].headers.get("authorization"), "Bearer " + oKey);
  assert.ok(!JSON.stringify(calls[0].body).includes(workspaceId));
  assert.deepEqual((await settings()).saved, []);
  await put({ ...oai, apiKey: oKey }, 200, delegated);
  const first = await prisma.workspaceAiProvider.findFirstOrThrow({ where: { workspaceId } });
  assert.ok(!first.encryptedApiKey.includes(oKey));
  assert.equal(decryptSecret(first.encryptedApiKey), oKey);
  assert.equal((await resolveAI(workspaceId)).baseURL, "https://api.openai.com/v1");
  await assert.rejects(resolveAI(workspaceId, undefined, true), AIUnavailable);
  assert.deepEqual(await status(), { source: "workspace", provider: "openai", model: oai.model, configurableModel: false });

  const secondKey = "second-test-secret";
  await put(another, 400, other);
  await put({ ...another, apiKey: secondKey }, 200, other);
  assert.equal((await resolveAI(other.workspaceId)).apiKey, secondKey);
  assert.equal((await resolveAI(workspaceId)).apiKey, oKey);
  await put({ ...anth, apiKey: aKey });
  assert.equal((await settings()).saved.length, 2);
  assert.equal((await resolveAI(workspaceId)).apiKey, aKey);
  assert.equal((await resolveAI(workspaceId)).baseURL, "https://api.anthropic.com");
  await probe(oai);
  assert.equal(calls.at(-1).headers.get("authorization"), "Bearer " + oKey);
  assert.equal((await status()).provider, "anthropic");
  failed = true;
  await probe(oai, 502);
  failed = false;
  assert.equal((await status()).provider, "anthropic");
  const chosen = { ...oai, model: "updated-model" };
  await put(chosen);
  assert.equal((await resolveAI(workspaceId)).model, chosen.model);
  assert.equal((await resolveAI(workspaceId)).apiKey, oKey);
  assert.equal((await prisma.workspaceAiProvider.findUniqueOrThrow({ where: { id: first.id } })).encryptedApiKey, first.encryptedApiKey);

  // Exercise an actual AI workflow and policy-gated background analysis.
  const generated = {
    title: "Saved cart", description: null, priority: "high", tags: ["checkout"],
    steps: [{ instruction: "Open cart", expectedResult: "Cart visible" }], suggestedFlowId: null,
  };
  answer = { testCases: [generated], notes: "Fixture" };
  const cases = await api(owner, "POST", { mode: "from-prompt", prompt: "Cart" }, 200, "/api/test-cases/generate");
  assert.deepEqual(cases.testCases, [generated]);
  assert.equal(calls.at(-1).body.model, chosen.model);
  assert.equal(calls.at(-1).headers.get("authorization"), "Bearer " + oKey);
  const cloudPrompt = calls.at(-1).body.messages[0].content;
  const cloudFormat = calls.at(-1).body.response_format;

  answer = { assertions: [{ assertion_type: "visible", selector: ".cart", value: "Saved", afterStepIndex: 0, rationale: "Confirmed" }] };
  const suggested = await api(owner, "POST", { steps: [{ action: "click", selector: "#save" }], snapshots: {} }, 200, "/api/flows/suggest-assertions");
  assert.deepEqual(suggested.assertions, answer.assertions);
  assert.equal(calls.at(-1).body.model, chosen.model);
  assert.equal(calls.at(-1).headers.get("authorization"), "Bearer " + oKey);

  const { suggestSelector } = await import("../src/lib/runner/healer.ts");
  const fakePage = { evaluate: async () => '<div>secret-fixture-value</div>', url: () => "https://example.test/cart" };
  const failedClick = { action: "click", selector: ".add", tag_name: "button", value: "typed-fixture-value" };
  const heal = () => suggestSelector(fakePage, failedClick, workspaceId, ["secret-fixture-value"]);
  const beforeHealing = calls.length;
  assert.equal(await heal(), null);
  assert.equal(calls.length, beforeHealing);

  const flow = await prisma.flow.create({ data: { name: "Cart", userId, workspaceId, steps: "[]" } });
  const run = await prisma.run.create({ data: {
    userId, workspaceId, flowId: flow.id, targetUrl: "https://cart.example.test", status: "failed",
    stepResults: { create: { stepId: "cart", stepIndex: 0, action: "assert", selector: "#cart", status: "failed" } },
  } });
  const prior = calls.length;
  await assert.rejects(runTriageForRun(run.id, undefined, true), AIUnavailable);
  assert.equal(calls.length, prior);
  answer = { category: "unknown", summary: "Cart", evidence: "No match", suggestedAction: "Inspect", confidence: 0.75 };
  assert.equal((await runTriageForRun(run.id)).model, chosen.model);
  const rotated = "replacement-test-secret";
  await put({ ...chosen, automatic: true, apiKey: rotated });
  assert.equal((await runTriageForRun(run.id, undefined, true)).model, chosen.model);
  assert.equal(calls.at(-1).headers.get("authorization"), "Bearer " + rotated);
  assert.equal((await settings()).saved.find(row => row.provider === "openai").automatic, true);
  answer = { suggestedSelector: ".add-item", confidence: 0.95, reasoning: "Match" };
  const healed = await heal();
  assert.equal(healed.suggestedSelector, ".add-item");
  assert.doesNotMatch(healed.domSnapshot, /secret-fixture-value/);
  assert.doesNotMatch(JSON.stringify(calls.at(-1).body), /typed-fixture-value|secret-fixture-value/);
  assert.equal(calls.at(-1).headers.get("authorization"), "Bearer " + rotated);

  await put({ workspaceId, provider: "disabled" });
  const beforeDisabled = calls.length;
  assert.equal(await heal(), null);
  await api(owner, "POST", { prompt: "Cart", targetUrl: "https://example.test" }, 409, "/api/flows/generate");
  assert.equal(calls.length, beforeDisabled);
  await assert.rejects(resolveAI(workspaceId), AIUnavailable);
  assert.equal((await status()).source, "disabled");
  await put({ workspaceId, provider: "server" });
  assert.equal((await resolveAI(workspaceId)).apiKey, operatorKey);
  await put(chosen);
  assert.equal((await resolveAI(workspaceId)).apiKey, rotated);
  await remove("anthropic");
  assert.equal((await status()).provider, "openai");
  assert.equal((await remove("openai")).source, "disabled");
  await assert.rejects(resolveAI(workspaceId), AIUnavailable);
  assert.equal((await settings()).saved.length, 0);
  assert.equal((await resolveAI(other.workspaceId)).apiKey, secondKey);

  // Use the real generator and HTTP handlers, intercepting only the model.
  await put({ workspaceId, provider: "ollama", model: "qwen2.5:7b" });
  const generationPath = "/api/test-cases/generate";
  const intent = { mode: "from-prompt", prompt: "Visit example.com and make sure the text is readable on the page and find text on the page" };
  answer = { testCases: [generated], notes: "Fixture" };
  const draft = await api(owner, "POST", intent, 200, generationPath);
  assert.deepEqual(draft.testCases, [generated]);
  const local = calls.at(-1);
  assert.equal(local.url, "https://local.example.invalid/v1/chat/completions");
  assert.equal(local.headers.get("authorization"), "Bearer local-test-secret");
  assert.ok(local.body.messages[0].content.length < cloudPrompt.length / 5);
  assert.equal(JSON.parse(local.body.messages[1].content).prompt, intent.prompt);
  const format = local.body.response_format;
  assert.equal(format.type, "json_schema");
  assert.equal(format.json_schema.strict, true);
  const draftSchema = format.json_schema.schema.properties.testCases;
  assert.equal(draftSchema.maxItems, 5);
  assert.equal(draftSchema.items.properties.steps.minItems, 1);
  assert.equal(draftSchema.items.properties.tags.maxItems, 6);
  assert.equal(draftSchema.items.properties.title.maxLength, 200);
  assert.deepEqual(draftSchema.items.properties.priority.enum, ["critical", "high", "medium", "low"]);
  assert.equal(format.json_schema.name, cloudFormat.json_schema.name);
  // Some compatible endpoints ignore schema constraints. Never save or
  // silently remap an ambiguous priority, and don't expose the raw response.
  const validAnswer = answer;
  answer = { testCases: [{ ...generated, priority: "P1" }], notes: "provider-secret-echo" };
  const invalid = await api(owner, "POST", intent, 502, generationPath);
  assert.match(invalid.error, /required format/);
  assert.doesNotMatch(invalid.error, /P1|connectivity/);
  answer = validAnswer;
  const recording = { mode: "from-flow", flowId: flow.id };
  await api(owner, "POST", recording, 200, generationPath);
  const evidence = JSON.parse(calls.at(-1).body.messages[1].content).flow;
  assert.equal(evidence.id, flow.id);
  assert.deepEqual(evidence.runs, ["failed"]);
  answer = generated;
  const revision = { current: generated, nudge: "Check page zoom", context: intent };
  const revised = await api(owner, "POST", revision, 200, generationPath + "/refine");
  assert.deepEqual(revised.testCase, generated);
  assert.deepEqual(calls.at(-1).body.response_format.json_schema.schema.properties.priority.enum,
    ["critical", "high", "medium", "low"]);
  assert.equal(JSON.parse(calls.at(-1).body.messages[1].content).nudge, revision.nudge);
  assert.equal(await prisma.testCase.count({ where: { workspaceId } }), 0, "Drafts must be explicitly saved");

  const mock = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ error: { message: "provider-secret-echo" } }, { status: 504 });
  assert.match((await api(owner, "POST", intent, 504, generationPath)).error, /timed out/);
  assert.match((await api(owner, "POST", revision, 504, generationPath + "/refine")).error, /timed out/);
  const controller = new AbortController();
  let providerAborted = false;
  globalThis.fetch = async (_url, init) => {
    controller.abort();
    providerAborted = init.signal.aborted;
    init.signal.throwIfAborted();
    throw new Error("Unexpected live request");
  };
  const cancelled = await app.request(generationPath, {
    method: "POST", signal: controller.signal, body: JSON.stringify(intent),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + owner.token },
  });
  globalThis.fetch = mock;
  assert.equal(cancelled.status, 499);
  assert.ok(providerAborted, "Cancel must reach the provider");
  const { usage } = await import("../src/server/ai/usage.ts");
  assert.equal((await usage(workspaceId)).reserved, 0, "Cancelled requests must release token reservations");

  const audit = await prisma.auditEvent.findMany({ where: { workspaceId } });
  assert.ok(audit.some(row => row.action === "ai.settings"));
  assert.ok(audit.some(row => row.action === "ai.remove"));
  assert.doesNotMatch(JSON.stringify(audit), secretPattern);
  console.log("AI settings passed for workspace permissions, encrypted secrets, model selection, safe tests, generation, background triage and removal.");
} finally {
  globalThis.fetch = originalFetch;
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
