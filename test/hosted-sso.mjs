import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";
import { fakeProvider, issuer, oidc } from "./fixtures/sso-oidc.mjs";

const origin = "https://app.example.test";
const admin = "/api/quality/admin/sso";
const sso = "/api/auth/sso";
const failure = origin + "/signin#sso-error";
const settings = origin + "/dashboard/settings?tab=sso&ssoResult=";

await withHostedAuth("production", async ({ prisma, messages }) => {
  Object.assign(process.env, {
    PUBLIC_APP_URL: origin, ALLOW_PRIVATE_WEBHOOKS: "0",
    ENVIRONMENT_SECRET_KEYRING: "{}", ENVIRONMENT_SECRET_KEY_ID: "default",
  });
  function restore() {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  try {
    let authorize = await fakeProvider();
    const { createApp } = await import("../src/server/app.ts");
    const { createSessionToken, verifySessionToken } = await import("../src/server/auth.ts");
    const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
    const app = createApp();

    async function request(path, status, cookie, method = "GET", body, headers = {}) {
      const url = new URL(path, origin);
      assert.equal(url.origin, origin);
      const response = await app.request(url.href, {
        method, body: JSON.stringify(body),
        headers: { "Content-Type": "application/json", Origin: origin, ...(cookie && { Cookie: cookie }), ...headers },
      });
      const text = await response.text();
      assert.equal(response.status, status, method + " " + url.pathname + " " + text.slice(0, 150));
      assert.match(response.headers.get("cache-control"), /no-store/);
      assert(!text.includes(oidc.clientSecret) && !text.includes("clientSecretEncrypted"));
      const location = response.headers.get("location");
      const data = response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : null;
      const cookies = response.headers.getSetCookie().map(item => item.split(";")[0]);
      const session = cookies.find(item => item.startsWith("session="));
      if (location !== origin + "/dashboard") assert.equal(session, undefined);
      return { data, location, cookies, session };
    }

    async function member(name, team, verified = true) {
      const email = name + "@example.test";
      const { id: userId } = await prisma.user.create({ data: {
        email, emailVerified: verified ? new Date() : null, password: "unused", workspace: name,
      } });
      const workspaceId = team || (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
      await prisma.workspaceMember.create({ data: { workspaceId, userId, role: team ? "admin" : "owner" } });
      return {
        userId, workspaceId, cookie: "session=" + await createSessionToken(userId, workspaceId),
        claims: { email, sub: randomUUID(), oid: randomUUID() },
      };
    }
    const owner = await member("owner");
    const teammate = await member("teammate", owner.workspaceId);
    const outsider = await member("outsider");
    const unverified = await member("unverified", owner.workspaceId, false);
    const key = "qvk_" + randomUUID();
    await prisma.apiKey.create({ data: {
      name: "test", userId: owner.userId, workspaceId: owner.workspaceId, prefix: "qvk_", tokenHash: hashOpaqueToken(key),
    } });
    await request(admin, 401);
    await request(admin, 403, undefined, "GET", undefined, { Authorization: "Bearer " + key });
    await request(admin, 403, undefined, "GET", undefined, { Authorization: "Bearer " + owner.cookie.slice(8) });
    await request(admin, 403, teammate.cookie, "POST", oidc);
    await request(admin, 403, owner.cookie, "POST", oidc, { Origin: "https://other.example.test" });
    for (const override of [
      { enforce: true }, { enabled: true }, { kind: "saml", metadataUrl: "https://example.test/idp" },
      { issuerUrl: "https://example.test" }, { issuerUrl: "https://127.0.0.1" },
      { issuerUrl: "https://accounts.google.com.invalid" }, { issuerUrl: issuer + "/../v2.0" },
      { issuerUrl: "https://login.microsoftonline.com/common/v2.0" },
      { issuerUrl: "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0" },
    ]) await request(admin, 400, owner.cookie, "POST", { ...oidc, ...override });
    assert.equal(await prisma.ssoConnection.count(), 0);

    const { data: created } = await request(admin, 201, owner.cookie, "POST", oidc);
    const base = sso + "/" + created.id;
    const path = admin + "/" + created.id;
    assert(!created.enabled && !created.enforce && !created.lastTestedAt);
    assert.equal(created.callbackUrl, origin + base + "/callback");
    const patch = async (body, status = 200) => (await request(path, status, owner.cookie, "PATCH", body)).data;
    await patch({ enabled: true }, 400);
    await patch({ issuerUrl: "https://other.example.test" }, 400);
    await patch({ issuerUrl: "https://accounts.google.com" }, 400);
    await request(path, 404, outsider.cookie, "PATCH", { name: "Denied" });
    await request(path + "/scim-token", 403, owner.cookie, "POST");
    await request(sso + "?email=" + owner.claims.email, 403);
    await request(base + "/callback", 403, undefined, "POST");
    await request(base + "/metadata", 403);
    await request(base + "/test", 403, teammate.cookie);
    await request(base + "/test", 403, owner.cookie, "GET", undefined, { "Sec-Fetch-Site": "same-site" });
    await request(base + "/test", 404, outsider.cookie);
    assert.equal((await request(base + "/start", 302)).location, failure);
    assert.equal(https.request.mock.callCount(), 0);
    restore();
    await fakeProvider({ overrides: { token_endpoint: "https://example.test/stolen" } });
    assert.equal((await request(base + "/test", 302, owner.cookie)).location, settings + "failure");
    assert.equal(https.request.mock.callCount(), 1, "Only the trusted discovery document should be fetched");
    restore();
    authorize = await fakeProvider();

    async function begin(action, claims, cookie) {
      const flow = await request(base + "/" + action, 302, cookie);
      const callback = authorize(flow.location, created.callbackUrl, claims);
      assert(flow.cookies.some(item => item.startsWith("__Host-sso_")));
      return { callback, cookie: [cookie, ...flow.cookies].filter(Boolean).join("; ") };
    }
    async function complete(action, claims, cookie) {
      const flow = await begin(action, claims, cookie);
      return request(flow.callback, 302, flow.cookie);
    }
    const link = async (member, claims = member.claims) => (await complete("link", claims, member.cookie)).location;
    const login = claims => complete("start", claims);

    assert.equal((await complete("test", owner.claims, owner.cookie)).location, settings + "success");
    assert((await patch({ enabled: true })).enabled);
    const invitation = await prisma.workspaceInvitation.create({ data: {
      email: "guest@example.test", token: randomUUID(), invitedById: owner.userId, workspaceId: owner.workspaceId,
      role: "viewer", expiresAt: new Date(Date.now() + 60_000),
    } });
    await request(base + "/start?returnTo=" + encodeURIComponent("/invite/" + invitation.token), 403);
    await request(base + "/link", 401, unverified.cookie);
    assert.equal((await login(teammate.claims)).location, failure);
    assert.equal(await link(teammate, owner.claims), settings + "failure");
    assert.equal(await prisma.account.count(), 0);
    assert.equal(await link(teammate), settings + "linked");
    const { data: mine } = await request(sso + "/mine", 200, teammate.cookie);
    assert(mine[0].linked && mine[0].startUrl === created.startUrl);
    assert.equal((await login({ ...teammate.claims, sub: randomUUID() })).location, failure);
    const flow = await begin("start", teammate.claims);
    assert.equal((await request(flow.callback, 302)).location, failure);
    const { session } = await request(flow.callback, 302, flow.cookie);
    assert.deepEqual(await verifySessionToken(session.slice(8)), {
      userId: teammate.userId, workspaceId: owner.workspaceId, sso: true,
    });
    assert.equal((await request(flow.callback, 302, flow.cookie)).location, failure);
    await request("/api/auth/me", 200, session);
    await request("/api/auth/api-keys", 403, session);
    await request("/api/workspaces/switch", 403, session, "POST", { workspaceId: owner.workspaceId });
    await request("/api/auth/me", 403, session, "PATCH", { name: "Forbidden" });
    await request(base + "/link", 403, session);
    const second = await prisma.workspaceMember.create({
      data: { workspaceId: outsider.workspaceId, userId: teammate.userId, role: "viewer" },
    });
    assert.equal(await verifySessionToken(session.slice(8)), null);
    assert.equal((await login(teammate.claims)).location, failure);
    await prisma.workspaceMember.delete({ where: { id: second.id } });

    const membership = await prisma.workspaceMember.findFirstOrThrow({ where: { userId: teammate.userId } });
    const personal = await prisma.account.create({ data: {
      userId: teammate.userId, provider: "google", providerAccountId: randomUUID(), type: "oidc",
    } });
    await request("/api/workspaces/" + owner.workspaceId + "/members/" + membership.id, 204, owner.cookie, "DELETE");
    assert.equal(await verifySessionToken(session.slice(8)), null);
    assert.deepEqual(await prisma.account.findMany(), [personal]);
    await prisma.account.delete({ where: { id: personal.id } });
    await prisma.workspaceMember.create({ data: { userId: teammate.userId, workspaceId: owner.workspaceId, role: "admin" } });
    assert.equal((await login(teammate.claims)).location, failure);
    assert.equal(await link(teammate), settings + "linked");
    assert.equal(await verifySessionToken(session.slice(8)), null, "An old cookie cannot revive after reconnection");
    const reconnected = await login(teammate.claims);
    assert(await verifySessionToken(reconnected.session.slice(8)));
    await patch({ enabled: false });
    assert.equal(await verifySessionToken(reconnected.session.slice(8)), null);
    assert.equal((await request(base + "/start", 302)).location, failure);

    // A provider change revokes all links and requires an independent test.
    restore();
    authorize = await fakeProvider({ google: true });
    await patch({ issuerUrl: "https://accounts.google.com", clientSecret: oidc.clientSecret });
    assert.equal(await prisma.account.count(), 0);
    const managed = { ...owner.claims, hd: "example.test", email_verified: true };
    assert.equal((await complete("test", { ...managed, hd: undefined }, owner.cookie)).location, settings + "failure");
    assert.equal((await complete("test", { ...managed, email_verified: false }, owner.cookie)).location, settings + "failure");
    assert.equal((await complete("test", managed, owner.cookie)).location, settings + "success");
    await patch({ enabled: true });
    assert.equal(await link(owner, managed), settings + "linked");
    const { session: googleSession } = await login(managed);
    await request(admin, 403, googleSession);
    await request(path, 403, googleSession, "PATCH", { enabled: false });
    await request(path, 204, owner.cookie, "DELETE");
    assert.equal(await verifySessionToken(googleSession.slice(8)), null);
    assert.equal(await prisma.account.count(), 0);
    assert.equal(await prisma.user.count(), 4);
    assert.equal(await prisma.workspaceMember.count(), 4);
    assert.equal((await prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: invitation.id } })).acceptedAt, null);
    assert.equal(messages.length, 0);
    console.log("Hosted SSO passed. Tested Entra, Google Workspace, membership scope, explicit linking and revocation.");
  } finally {
    restore();
  }
});
