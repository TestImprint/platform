import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

await withHostedAuth("test", async ({ prisma, messages }) => {
  const origin = "https://app.example.test";
  const path = process.env.DATABASE_URL.slice(5) + ".requests";
  process.env.PUBLIC_APP_URL = origin;
  process.env.TESTIMPRINT_REQUESTS_DB = path;
  process.env.TESTIMPRINT_AI_API_KEY = "local-mock-do-not-send";
  const queue = new DatabaseSync(path);
  queue.exec("CREATE TABLE beta_requests(email TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP) STRICT");
  const email = "request@example.test";
  queue.prepare("INSERT INTO beta_requests(email) VALUES (?)").run(email);
  queue.close();
  const { createApp } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { provisionUser } = await import("../src/server/signup.ts");
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
  const { isApprovedBetaOwner } = await import("../src/server/beta-control.ts");
  const app = createApp();
  async function owner(name) {
    const { user, workspaceId } = await prisma.$transaction(tx => provisionUser(tx, name + "@example.test", name, ""));
    return { id: user.id, workspaceId, cookie: "session=" + await createSessionToken(user.id, workspaceId) };
  }
  const admin = await owner("admin");
  const customer = await owner("customer");
  process.env.TESTIMPRINT_PLATFORM_ADMIN_ID = admin.id;
  const request = (path, user = admin, body, method = "PUT", extra = {}) =>
    app.request("/api/" + path, {
      method: body ? method : "GET", body: body && JSON.stringify(body),
      headers: { "Content-Type": "application/json", Origin: origin, Cookie: user?.cookie ?? "", ...extra },
    });
  const base = "hosted/administration";
  const manage = (body, user = admin, extra) => request(base + "/requests", user, body, "POST", extra);
  const decide = action => manage({ email, action });
  const testStatus = async (response, expected) => {
    const r = await response;
    assert.equal(r.status, expected, await r.text());
  };
  await testStatus(request(base, null), 401);
  await testStatus(request(base, customer), 403);
  const raw = "qvk_mocked";
  await prisma.apiKey.create({ data: {
    name: "mock", prefix: raw, tokenHash: hashOpaqueToken(raw), userId: admin.id, workspaceId: admin.workspaceId,
  } });
  await testStatus(request(base, admin, undefined, undefined, { Authorization: "Bearer " + raw }), 403);
  const access = await (await request("auth/me")).json();
  assert.equal(access.platformAdmin, true);
  assert.equal((await (await request("auth/me", customer)).json()).platformAdmin, undefined);
  const status = await (await request(base)).json();
  assert.equal(status.requests[0].status, "pending");
  assert.equal(status.requests[0].email, email);
  assert.equal(status.ai.enabled, false);
  assert.equal(status.ai.budget, 20);
  await testStatus(manage({ email, action: "approve" }, customer), 403);
  await testStatus(manage({ email, action: "approve" }, admin, { Origin: "" }), 403);
  await testStatus(manage({ email: "stranger@example.test", action: "approve" }), 404);
  await testStatus(decide("decline"), 200);
  assert.equal(await isApprovedBetaOwner(email), false);
  await testStatus(decide("reopen"), 200);
  assert.equal(messages.length, 0);
  await testStatus(decide("approve"), 200);
  await testStatus(decide("approve"), 409);
  await testStatus(decide("retry"), 409);
  assert.equal(await isApprovedBetaOwner(email), true);
  assert.equal(messages.length, 1);
  assert.ok(messages[0].text.includes(origin + "/signup"));
  await testStatus(request("auth/signup-code", null, { email }, "POST"), 200);
  assert.equal(messages.length, 2);
  await testStatus(decide("revoke"), 200);
  assert.equal(await isApprovedBetaOwner(email), false);
  await testStatus(request("auth/signup", null, {
    email, code: messages[1].text.match(/\d{8}/)[0], password: "fake_test_password",
  }, "POST"), 400);
  assert.equal(await prisma.user.count({ where: { email } }), 0);
  const { workspaceId } = customer;
  const opt = enabled => request("hosted/pilot", customer, { enabled, workspaceId });
  await testStatus(opt(true), 403);
  await testStatus(request(base + "/ai", customer, { enabled: true }), 403);
  await testStatus(request(base + "/ai", admin, { enabled: true }), 200);
  await testStatus(opt(true), 403);
  await testStatus(request(base + "/ai", admin, { enabled: true, workspaceId }), 200);
  await testStatus(request("hosted/pilot", admin, { enabled: true, workspaceId }), 409);
  await testStatus(opt(true), 200);
  const pilot = await (await request("hosted/pilot", customer)).json();
  assert.equal(pilot.optedIn, true);
  assert.equal(pilot.limit, 25);
  assert.equal(pilot.globalSpent, undefined);
  await testStatus(request(base + "/ai", admin, { enabled: false }), 200);
  assert.equal((await (await request("hosted/pilot", customer)).json()).available, false);
  await testStatus(opt(false), 200);
  delete process.env.TESTIMPRINT_PLATFORM_ADMIN_ID;
  await testStatus(request(base), 403);
  console.log("Hosted operator, approvals, revocation, owner consent and pilot tests passed.");
});
