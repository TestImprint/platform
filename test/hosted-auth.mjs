import assert from "node:assert/strict";
import { Hono } from "hono";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

const owner = "first@example.test";
const guest = "tester@example.test";
const password = "Temporary test password";
await withHostedAuth("test", async ({ prisma, messages }) => {
  const { authRoutes } = await import("../src/server/routes/auth.ts");
  const { workspaceRoutes } = await import("../src/server/routes/workspaces.ts");
  const { hostedPolicy } = await import("../src/server/hosted-policy.ts");
  const app = new Hono().use("/api/*", hostedPolicy)
    .route("/api/auth", authRoutes).route("/api/workspaces", workspaceRoutes);
  async function request(endpoint, status, body, cookie, method = body ? "POST" : "GET") {
    const path = endpoint.startsWith("/") ? endpoint : "/api/auth/" + endpoint;
    const result = await app.request(path, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) },
      body: JSON.stringify(body),
    });
    assert.equal(result.status, status, method + " " + path);
    const session = result.headers.get("set-cookie")?.split(";")[0];
    if (status >= 400 || ["signup-code", "forgot-password", "reset-password"].includes(endpoint)) {
      assert(!session, "Unexpected session");
    }
    const data = result.headers.get("content-type")?.includes("application/json") ? await result.json() : null;
    return { data, session };
  }
  async function requestCode(endpoint, body, eligible) {
    const before = messages.length;
    const { data } = await request(endpoint, 200, body);
    assert.deepEqual(data, { ok: true });
    assert.equal(messages.length, before + Number(eligible), "Unexpected email count for " + endpoint);
    if (!eligible) return;
    const message = messages.at(-1);
    assert.equal([message.to].flat()[0], body.email.trim().toLowerCase());
    const code = message.text.match(/\b\d{8}\b/)?.[0];
    assert(code);
    return code;
  }
  const wrong = code => code === "00000000" ? "00000001" : "00000000";
  assert.deepEqual((await request("signup-policy", 200)).data, { hosted: true, policy: "invite-only", bootstrap: false });
  await requestCode("signup-code", { email: guest }, false);
  await requestCode("forgot-password", { email: guest }, false);
  await request("signup", 400, { email: owner, password });
  await request("signup", 400, { email: guest, password, code: "12345678" });
  assert.equal(await prisma.user.count(), 0);

  const firstCode = await requestCode("signup-code", { email: " First@example.test " }, true);
  const challenge = await prisma.hostedAuthChallenge.findFirstOrThrow({ where: { email: owner } });
  assert.match(challenge.digest, /^[0-9a-f]{64}$/);
  await request("signup", 400, { email: owner, code: firstCode, password: "short" });
  await request("signup", 400, { email: owner, code: firstCode, password: "€".repeat(25) });
  await request("signup", 400, { email: owner, code: wrong(firstCode), password });
  assert.equal((await prisma.hostedAuthChallenge.findUniqueOrThrow({ where: { id: challenge.id } })).attempts, 1);
  const account = await request("signup", 200, { email: owner, code: firstCode, password });
  assert(account.session);
  assert.equal((await request("me", 200, undefined, account.session)).data.hosted, true);
  await request("desktop-handoff", 409, {}, account.session);
  await request("desktop-exchange", 400, {});
  await request("/api/workspaces", 403, { name: "Other" }, account.session);
  assert((await prisma.user.findUniqueOrThrow({ where: { email: owner } })).emailVerified);
  await request("signup", 400, { email: owner, code: firstCode, password });
  await requestCode("signup-code", { email: owner }, false);
  await request("me", 403, { email: guest }, account.session, "PATCH");
  await request("me", 200, { email: owner, name: "QA" }, account.session, "PATCH");

  const invitations = "/api/workspaces/" + account.data.workspaceId + "/invitations";
  const { data: invite } = await request(invitations, 201, { email: guest, role: "viewer" }, account.session);
  const invited = { email: guest, inviteToken: invite.token };
  await request("signup", 400, { ...invited, password });
  await requestCode("signup-code", { ...invited, email: "mismatch@example.test" }, false);
  const guestCode = await requestCode("signup-code", invited, true);
  await request("signup", 400, { email: guest, password, code: guestCode });
  const joined = await request("signup", 200, { ...invited, password, code: guestCode });
  assert.equal(joined.data.workspaceId, account.data.workspaceId);
  assert.equal((await request("me", 200, undefined, joined.session)).data.activeWorkspace.role, "viewer");
  assert.equal(await prisma.workspace.count(), 1);
  assert.equal(await prisma.hostedAuthChallenge.count(), 0);

  const replacement = "A different temporary password";
  const resetCode = await requestCode("forgot-password", { email: owner }, true);
  await request("reset-password", 400, { email: owner, code: resetCode, password: "short" });
  await request("signup", 400, { email: owner, code: resetCode, password });
  for (let i = 0; i < 5; i++) {
    await request("reset-password", 400, { email: owner, code: wrong(resetCode), password: replacement });
  }
  await request("reset-password", 400, { email: owner, code: resetCode, password: replacement });
  await request("me", 200, undefined, account.session);
  const nextCode = await requestCode("forgot-password", { email: owner }, true);
  const reset = { email: owner, password: replacement, code: nextCode };
  await request("reset-password", 200, reset);
  await request("reset-password", 400, reset);
  await request("me", 401, undefined, account.session);
  await request("me", 200, undefined, joined.session);
  await request("signin", 401, { email: owner, password });
  assert((await request("signin", 200, { email: owner, password: replacement })).session);

  const expired = await requestCode("forgot-password", { email: guest }, true);
  await prisma.hostedAuthChallenge.updateMany({ where: { email: guest }, data: { expiresAt: new Date(0) } });
  await request("reset-password", 400, { email: guest, code: expired, password: replacement });
  await request("me", 200, undefined, joined.session);
  const removed = "second@example.test";
  const removedCode = await requestCode("signup-code", { email: removed }, true);
  process.env.TESTIMPRINT_BETA_EMAILS = "";
  await request("signup", 400, { email: removed, password, code: removedCode });
  assert.equal(await prisma.user.count(), 2);

  const blocked = "unknown@example.test";
  for (let i = 0; i < 3; i++) await requestCode("forgot-password", { email: blocked }, false);
  await request("forgot-password", 429, { email: blocked.toUpperCase() });
  for (let i = 0; i < 10; i++) await request("signin", 401, { email: blocked, password });
  await request("signin", 429, { email: blocked.toUpperCase(), password });

  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "self-hosted";
  assert.equal((await request("signup-policy", 200)).data.policy, "open");
  for (const endpoint of ["signup-code", "forgot-password", "reset-password"]) {
    await request(endpoint, 404, { email: blocked });
  }
  const legacy = await request("signup", 200, { email: "legacy@example.test", password: "legacy" });
  assert.equal((await request("me", 200, undefined, legacy.session)).data.hosted, undefined);
  const { data: key } = await request("api-keys", 201, { name: "Legacy CI" }, legacy.session);
  const apiClient = () => app.request("/api/auth/whoami", { headers: { Authorization: "Bearer " + key.token } });
  assert.equal((await apiClient()).status, 200);
  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "hosted";
  await request("me", 401, undefined, legacy.session);
  await request("signin", 401, { email: legacy.data.email, password: "legacy" });
  await requestCode("forgot-password", { email: legacy.data.email }, false);
  assert.equal((await apiClient()).status, 401);
  console.log("Hosted signup, verification, password recovery, rate limits and self-hosted compatibility passed.");
});
