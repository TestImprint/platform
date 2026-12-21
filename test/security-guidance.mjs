import assert from "node:assert/strict";
import { Hono } from "hono";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

await withHostedAuth("test", async ({ prisma }) => {
  const origin = "https://app.example.test";
  Object.assign(process.env, {
    PUBLIC_APP_URL: origin, TESTIMPRINT_AI_API_KEY: "sk-fixture-hosted", TESTIMPRINT_AI_SECURITY_GUIDANCE: "",
    AI_PROVIDER: "openai", AI_MODEL: "fixture-local", AI_BASE_URL: "https://local-provider.example.test",
    OPENAI_API_KEY: "sk-fixture-self-hosted", OPENAI_BASE_URL: "https://ignored.example.test",
  });
  const { createDesktopToken, createSessionToken } = await import("../src/server/auth.ts");
  const { hostedPolicy } = await import("../src/server/hosted-policy.ts");
  const { securityGuidanceRoutes } = await import("../src/server/routes/security-guidance.ts");
  const { getHostedAIStatus, setAiOptIn } = await import("../src/server/hosted-ai.ts");
  const { updateBudget, usage } = await import("../src/server/ai/usage.ts");
  const { hostedSpecModel } = await import("../src/server/ai/config.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const url = "/api/security-guidance";
  const app = new Hono().use("/api/*", hostedPolicy).route(url, securityGuidanceRoutes);

  async function account(name, role, team) {
    const { id } = await prisma.user.create({ data: {
      email: name + "@example.test", emailVerified: new Date(), password: "", workspace: name,
    } });
    const ws = team || (await prisma.workspace.create({ data: { name, slug: name, ownerId: id } })).id;
    await prisma.workspaceMember.create({ data: { userId: id, workspaceId: ws, role } });
    return { id, ws, token: await createSessionToken(id, ws) };
  }
  const owner = await account("owner", "owner");
  const workspaceId = owner.ws;
  const other = await account("other", "owner");
  const viewer = await account("viewer", "viewer", workspaceId);
  const editor = await account("editor", "editor", workspaceId);
  const key = "qvk_test_fixture";
  await prisma.apiKey.create({ data: {
    userId: owner.id, workspaceId, name: "fixture", prefix: "qvk_", tokenHash: hashOpaqueToken(key), scopes: '["*"]',
  } });
  const report = await prisma.labRecord.create({ data: {
    workspaceId, kind: "security-report", name: "confidential-title", status: "failed",
    data: JSON.stringify({
      commitSha: "feedfacedeadbeef", format: "sarif", findings: [
        { severity: "high", id: "CWE-862", fingerprint: "customer-sensitive", message: "ignored text" },
        { severity: "low", id: "Rule 11" },
      ],
    }),
  } });
  const path = "/" + report.id + "/0";
  const approve = { workspaceId, consent: true, version: report.version, provider: "openai", model: hostedSpecModel };
  const send = (actor, method = "GET", route = path, data, site = origin) => app.request(url + route, {
    method, headers: { Origin: site, Authorization: "Bearer " + actor.token, "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const submit = (user = editor, override = {}) => send(user, "POST", path, { ...approve, ...override });
  const toggle = (actor, enabled) => send(actor, "PUT", "/consent", { workspaceId, enabled });
  const pilot = (key, enabled) => prisma.hostedPilotControl.upsert({
    where: { key }, update: { enabled }, create: { key, enabled, updatedBy: owner.id },
  });

  const calls = [];
  let malformed = false;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    const choices = body.response_format.json_schema.schema.properties;
    const response = Object.fromEntries(Object.entries(choices).map(([name, field]) => [name, field.enum[0]]));
    if (malformed) response.action = "unreviewed provider text";
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(response) } }] });
  };

  assert.equal((await app.request(url + path)).status, 401);
  assert.equal((await send(other)).status, 404);
  assert.equal((await send(owner, "GET", "/" + report.id + "/1")).status, 200);
  assert.equal((await send(owner, "GET", "/" + report.id + "/2")).status, 404);
  assert.equal((await send(owner, "GET", "/" + report.id + "/-1")).status, 400);
  const view = await send(viewer);
  assert.match(view.headers.get("cache-control"), /no-store/);
  const local = await view.json();
  assert.equal(local.destination, null);
  assert.match(local.local, /permissions/);
  assert.equal((await submit(viewer)).status, 403);
  assert.equal((await submit({ token: key })).status, 403);

  await pilot("ai", true);
  await pilot("ai:" + workspaceId, true);
  await setAiOptIn(workspaceId, true, owner.id);
  assert.equal((await toggle(owner, true)).status, 403, "The separate deployment opt-in is required");
  process.env.TESTIMPRINT_AI_SECURITY_GUIDANCE = "1";
  assert.equal((await submit()).status, 403, "Draft consent does not enable security guidance");
  assert.equal((await toggle(editor, true)).status, 403);
  assert.equal((await toggle(owner, true)).status, 200);
  await setAiOptIn(workspaceId, false, owner.id);
  assert.equal((await getHostedAIStatus(workspaceId)).optedIn, false);
  const ready = await (await send(editor)).json();
  assert.deepEqual(ready.destination, { provider: "openai", model: hostedSpecModel });
  assert.equal(ready.pilot.owner, false);
  assert.equal((await submit(other, { workspaceId: other.ws })).status, 404);
  assert.equal((await submit(owner, { workspaceId: other.ws })).status, 409);
  assert.equal((await submit(owner, { version: 55 })).status, 409);
  assert.equal((await submit(owner, { model: "changed" })).status, 409);
  assert.equal((await submit(owner, { consent: false })).status, 400);
  assert.equal((await submit(owner, { prompt: "unapproved" })).status, 400);
  assert.equal((await send(editor, "POST", path, approve, "")).status, 403);
  await pilot("ai", false);
  assert.equal((await submit()).status, 403);
  await pilot("ai", true);
  await prisma.workspace.update({ where: { id: workspaceId }, data: { ownerId: editor.id } });
  assert.equal((await submit()).status, 403, "Consent is tied to the current owner");
  await prisma.workspace.update({ where: { id: workspaceId }, data: { ownerId: owner.id } });
  assert.equal(calls.length, 0);
  assert.equal((await getHostedAIStatus(workspaceId)).used, 0);

  const response = await submit();
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(await response.json()), ["reason", "action", "verification"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions");
  const body = calls[0].body;
  assert.equal(body.store, false);
  assert.equal(body.model, hostedSpecModel);
  assert.equal(body.max_completion_tokens, 512);
  assert.deepEqual(body.messages.slice(1), [{ role: "user", content: JSON.stringify({
    format: "sarif", severity: "high", category: "authorization",
  }) }]);
  assert.doesNotMatch(JSON.stringify(body), /CWE-|confidential|sensitive-title|customer-sensitive|feedface|ignored text|sk-fixture/);
  assert.equal((await getHostedAIStatus(workspaceId)).used, 1);
  malformed = true;
  const bad = await submit();
  assert.equal(bad.status, 502);
  assert.doesNotMatch(await bad.text(), /unreviewed provider text/);
  malformed = false;
  assert.equal((await getHostedAIStatus(workspaceId)).used, 2, "No refund for invalid responses");
  assert.equal((await submit()).status, 200);
  assert.equal((await submit()).status, 429);
  assert.equal(calls.length, 3);
  assert.equal((await toggle(owner, false)).status, 200);
  assert.equal((await submit(owner)).status, 403);
  assert.equal((await getHostedAIStatus(workspaceId)).used, 3);

  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "self-hosted";
  const model = "fixture-local";
  assert.equal((await submit({ token: await createDesktopToken(editor.id, workspaceId) }, { model })).status, 403);
  assert.equal((await toggle(owner, true)).status, 404);
  assert.equal((await submit(editor)).status, 409);
  assert.equal((await submit(editor, { model })).status, 200);
  assert.equal(calls.at(-1).url, "https://local-provider.example.test/chat/completions");
  assert.equal((await usage(workspaceId)).rows[0].requests, 1);
  const network = await prisma.labRecord.create({ data: {
    workspaceId, kind: "security-report", name: "private-network-report", status: "failed",
    data: JSON.stringify({
      format: "network", targetId: "private-target", commitSha: null,
      findings: [{ id: "private-service", severity: "moderate", message: "private-finding" }],
    }),
  } });
  const networkPath = "/" + network.id + "/0";
  const preview = await (await send(editor, "GET", networkPath)).json();
  const evidence = { format: "network", severity: "moderate", category: "network" };
  assert.deepEqual(preview.evidence, evidence);
  assert.match(preview.local, /ports/i);
  assert.match(preview.local, /TLS/);
  assert.match(preview.local, /same (approved )?target/i);
  assert.doesNotMatch(preview.local, /\bCI\b|commit|private-/i);
  assert.equal(calls.length, 4, "Viewing guidance must not contact a provider");
  const reviewed = await send(editor, "POST", networkPath, { ...approve, version: network.version, model });
  assert.equal(reviewed.status, 200);
  const request = calls.at(-1).body;
  assert.deepEqual(request.messages.slice(1), [{ role: "user", content: JSON.stringify(evidence) }]);
  assert.doesNotMatch(JSON.stringify(request), /private-|\bCI\b|commit/);
  assert.match((await reviewed.json()).verification, /same (approved )?target/i);
  await updateBudget(workspaceId, owner.id, { tokenLimit: 1, dollarLimit: 0, rates: {} }, 0);
  assert.equal((await submit(editor, { model })).status, 409);
  await prisma.workspace.update({ where: { id: workspaceId }, data: { activeAiProvider: "disabled" } });
  assert.equal((await submit(editor, { model })).status, 503);
  const fallback = await (await send(editor)).json();
  assert.equal(fallback.destination, null);
  assert.equal(fallback.local, local.local);
  assert.equal(calls.length, 5);
  assert.deepEqual(await prisma.labRecord.findUnique({ where: { id: report.id } }), report);
});
console.log("Security guidance passed for local fallback, separate consent, limits, reviewer access and trusted metadata.");
