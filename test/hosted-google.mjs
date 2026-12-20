import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

const origin = "https://app.example.test";
const base = "/api/auth/google";
const callback = base + "/callback";
const clientId = randomUUID() + ".apps.googleusercontent.com";
const secret = randomUUID();
const owner = { sub: randomUUID(), email: "owner@gmail.com", email_verified: true };
const local = { sub: randomUUID(), email: "first@example.test", hd: "example.test", email_verified: true };
const invited = { sub: randomUUID(), email: "guest@example.test", hd: "example.test", email_verified: true };
const password = "Test-only local password";

// Only the HTTP transport is replaced. openid-client validates a real signed
// response and exchanges each authorization code with its original verifier.
async function mockProvider() {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const key = { ...await exportJWK(publicKey), kid: randomUUID(), use: "sig", alg: "RS256" };
  const codes = new Map();
  const mailFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (new URL(input).hostname === "api.resend.com") return mailFetch(input, init);
    if (String(input) === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [key] });
    assert.equal(String(input), "https://oauth2.googleapis.com/token");
    assert.equal(init.method, "POST");
    const body = new URLSearchParams(init.body);
    const code = body.get("code");
    const grant = codes.get(code);
    assert(grant && codes.delete(code));
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.equal(body.get("client_id"), clientId);
    assert.equal(body.get("client_secret"), secret);
    assert.equal(body.get("redirect_uri"), origin + callback);
    assert.equal(createHash("sha256").update(body.get("code_verifier")).digest("base64url"), grant.challenge);
    const { wrongKey, ...claims } = grant.claims;
    const signer = wrongKey ? (await generateKeyPair("RS256")).privateKey : privateKey;
    const jwt = await new SignJWT({
      nonce: grant.nonce, iss: "https://accounts.google.com", aud: clientId, ...claims,
    }).setProtectedHeader({ alg: "RS256", kid: key.kid }).setIssuedAt().setExpirationTime("5m").sign(signer);
    return Response.json({ token_type: "Bearer", access_token: randomUUID(), id_token: jwt, expires_in: 300 });
  };
  return (authUrl, claims) => {
    const url = new URL(authUrl);
    assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    const p = url.searchParams;
    assert.equal(p.get("client_id"), clientId);
    assert.equal(p.get("redirect_uri"), origin + callback);
    assert.equal(p.get("response_type"), "code");
    assert.equal(p.get("scope"), "openid email");
    assert.equal(p.get("code_challenge_method"), "S256");
    assert(!p.has("client_secret") && !p.has("invite") && !p.has("login_hint"));
    for (const name of ["state", "nonce", "code_challenge"]) assert(p.get(name));
    const code = randomUUID();
    codes.set(code, { nonce: p.get("nonce"), challenge: p.get("code_challenge"), claims });
    return callback + "?state=" + p.get("state") + "&code=" + code;
  };
}

await withHostedAuth("production", async ({ prisma, messages }) => {
  process.env.PUBLIC_APP_URL = origin;
  process.env.TESTIMPRINT_GOOGLE_CLIENT_ID = clientId;
  delete process.env.TESTIMPRINT_GOOGLE_CLIENT_SECRET;
  const { authRoutes } = await import("../src/server/routes/auth.ts");
  const { googleAuthRoutes } = await import("../src/server/routes/google-auth.ts");
  const { hostedPolicy } = await import("../src/server/hosted-policy.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { redactRequestSecrets } = await import("../src/server/audit.ts");
  const { hostedSsoVersion } = await import("../src/server/sso-hosted.ts");
  const { provisionUser } = await import("../src/server/signup.ts");
  const authorize = await mockProvider();
  const app = new Hono().use("/api/*", hostedPolicy).route("/api/auth", authRoutes).route(base, googleAuthRoutes);
  function request(path, cookie = "", body, headers = {}) {
    return app.request(origin + path, {
      method: body ? "POST" : "GET",
      headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }
  const policy = async () => (await request("/api/auth/signup-policy")).json();
  assert(!(await policy()).google);
  assert.equal((await request(base + "/start")).status, 404);
  process.env.TESTIMPRINT_GOOGLE_CLIENT_SECRET = secret;
  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "self-hosted";
  assert(!(await policy()).google);
  assert.equal((await request(base + "/start")).status, 404);
  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "hosted";
  assert.equal((await policy()).google, true);
  assert.equal((await request(base + "/start", "", undefined, { "Sec-Fetch-Site": "cross-site" })).status, 403);

  async function start(claims, query = "", session = "") {
    const res = session ? await request(base + "/link", session, { password }) : await request(base + "/start" + query);
    assert.equal(res.status, session ? 200 : 302);
    assert.match(res.headers.get("cache-control"), /no-store/);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    const setCookie = res.headers.get("set-cookie");
    for (const part of ["__Host-google_", "HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) assert(setCookie.includes(part));
    const url = session ? (await res.json()).url : res.headers.get("location");
    return { path: authorize(url, claims), cookie: setCookie.split(";")[0] };
  }
  async function finish(flow, expected, browserSession = "") {
    const res = await request(flow.path, [flow.cookie, browserSession].filter(Boolean).join("; "));
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), expected);
    const session = res.headers.getSetCookie().find(cookie => cookie.startsWith("session="));
    assert.equal(!!session, expected === "/dashboard");
    return session?.split(";")[0];
  }
  async function status(session) {
    const res = await request(base + "/status", session);
    assert.equal(res.status, 200);
    return res.json();
  }

  const signup = "?signup=1";
  const failed = "/signup#google-error";
  await finish(await start(owner, signup), failed);
  await prisma.hostedBetaDecision.create({ data: { email: owner.email, decidedBy: "test", status: "approved" } });
  await finish(await start(owner), "/signin#google-error");
  for (const change of [
    { email_verified: false }, { email_verified: "true" }, { email: local.email }, { sub: "" },
    { wrongKey: true }, { nonce: "bad" }, { aud: "unrelated-client" }, { azp: "another-client" }, { iss: "https://example.test" },
  ]) await finish(await start({ ...owner, ...change }, signup), failed);
  const revoked = await start(owner, signup);
  const decide = status => prisma.hostedBetaDecision.update({ where: { email: owner.email }, data: { status } });
  await decide("denied");
  await finish(revoked, failed);
  await decide("approved");
  const first = await start(owner, signup);
  assert.equal(redactRequestSecrets(first.path), callback + "?state=[redacted]&code=[redacted]");
  await finish({ ...first, cookie: "" }, "/signin#google-error");
  await finish({ ...first, cookie: (await start(owner, signup)).cookie }, "/signin#google-error");
  assert.equal(await prisma.user.count(), 0);
  const session = await finish(first, "/dashboard");
  await finish(first, "/signin#google-error");
  assert.deepEqual(await status(session), { linked: true, canLink: false });
  const me = await (await request("/api/auth/me", session)).json();
  assert.equal(me.email, owner.email);
  assert.equal(me.activeWorkspace.role, "owner");
  const account = await prisma.account.findFirstOrThrow();
  assert.equal(account.provider, "google");
  assert.equal(account.type, "oidc");
  assert.match(account.providerAccountId, /^[0-9a-f]{64}$/);
  assert(!account.access_token && !account.refresh_token && !account.id_token);
  await finish(await start(owner), "/dashboard");
  await finish(await start({ ...owner, sub: randomUUID() }), "/signin#google-link");
  await finish(await start({ ...owner, email: "other@gmail.com" }), "/signin#google-error");
  assert.equal((await request("/api/auth/forgot-password", "", { email: owner.email })).status, 200);
  assert.equal(messages.length, 1, "A Google-only user can set a recovery password.");

  const workspaceId = me.activeWorkspace.id;
  const invite = await prisma.workspaceInvitation.create({
    data: {
      workspaceId, email: invited.email, role: "viewer", token: randomUUID(),
      expiresAt: new Date(Date.now() + 300_000), invitedById: me.id,
    },
  });
  const inviteQuery = signup + "&invite=" + invite.token;
  const inviteFailure = "/signup?invite=" + invite.token + "#google-error";
  assert.equal((await request(base + "/start?signup=1&invite=")).status, 400);
  await finish(await start(local, inviteQuery), inviteFailure);
  const enforced = await prisma.ssoConnection.create({
    data: { workspaceId, name: "Required", kind: "oidc", enabled: true, enforce: true },
  });
  await finish(await start(invited, inviteQuery), inviteFailure);
  assert.equal(await prisma.user.count(), 1);
  await prisma.ssoConnection.delete({ where: { id: enforced.id } });
  const inviteSession = await finish(await start(invited, inviteQuery), "/dashboard");
  const guest = await (await request("/api/auth/me", inviteSession)).json();
  assert.equal(guest.activeWorkspace.id, workspaceId);
  assert.equal(guest.activeWorkspace.role, "viewer");
  assert.equal(await prisma.workspace.count(), 1);
  assert.equal((await request(base + "/start" + inviteQuery)).status, 410);
  const required = await prisma.ssoConnection.create({
    data: { workspaceId, name: "Enforced for members", kind: "oidc", enabled: true, enforce: true },
  });
  await prisma.account.create({
    data: { userId: guest.id, type: "sso", provider: "sso:" + required.id, providerAccountId: randomUUID() },
  });
  await finish(await start(invited), "/signin#google-error");
  await prisma.account.deleteMany({ where: { type: "sso" } });
  await prisma.ssoConnection.delete({ where: { id: required.id } });

  // An existing account needs both the password and the initiating session.
  const hash = await bcrypt.hash(password, 10);
  const existing = await prisma.$transaction(tx => provisionUser(tx, local.email, "Local", hash));
  const localSession = "session=" + await createSessionToken(existing.user.id, existing.workspaceId);
  const sso = await prisma.ssoConnection.create({
    data: {
      workspaceId: existing.workspaceId, name: "Workspace sign-in", kind: "oidc", enabled: true,
      issuerUrl: "https://accounts.google.com", lastTestedAt: new Date(),
    },
  });
  const ssoLink = await prisma.account.create({
    data: { userId: existing.user.id, type: "sso", provider: "sso:" + sso.id, providerAccountId: randomUUID() },
  });
  const ssoSession = "session=" + await createSessionToken(existing.user.id, existing.workspaceId, {
    connectionId: sso.id, version: hostedSsoVersion(sso.updatedAt, ssoLink.id),
  });
  assert.equal((await request("/api/auth/me", ssoSession)).status, 200);
  await finish(await start(local, signup), "/signin#google-link");
  await finish(await start(local), "/signin#google-link");
  const link = base + "/link";
  assert.equal((await request(link, "", { password })).status, 403);
  assert.equal((await request(link, ssoSession, { password })).status, 403);
  assert.equal((await request(link, localSession, { password }, { Origin: "https://other.example.test" })).status, 403);
  assert.equal((await request(link, localSession, { password: "wrong" })).status, 403);
  const linkFailure = "/dashboard/settings#google-error";
  await finish(await start(local, "", localSession), linkFailure, session);
  await finish(await start(local, "", localSession), linkFailure, ssoSession);
  await finish(await start({ ...local, email: "different@example.test" }, "", localSession), linkFailure, localSession);
  assert.deepEqual(await status(localSession), { linked: false, canLink: true });
  await finish(await start(local, "", localSession), "/dashboard/settings#google-account", localSession);
  assert.deepEqual(await status(localSession), { linked: true, canLink: false });
  assert.equal((await request(link, localSession, { password })).status, 403);
  const login = await finish(await start(local), "/dashboard");
  assert.equal((await (await request("/api/auth/me", login)).json()).id, existing.user.id);
  assert.equal(await prisma.user.count(), 3);
  assert.equal(await prisma.account.count({ where: { provider: "google" } }), 3);
});
console.log("Hosted Google sign-in, linking and private beta tests passed.");
