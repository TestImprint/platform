import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { Hono } from "hono";
import { fakeProvider, issuer, provider, oidc } from "./fixtures/sso-oidc.mjs";

const { clientSecret } = oidc;
const origin = "https://app.example.test";
const admin = "/api/quality/admin/sso";
const auth = "/api/auth/sso";

const directory = await mkdtemp(join(tmpdir(), "testimprint-sso-"));
const database = join(directory, "test.db");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database,
  AUTH_SECRET: randomUUID(),
  ENVIRONMENT_SECRET_KEY: randomUUID(),
  ENVIRONMENT_SECRET_KEYRING: "{}",
  ENVIRONMENT_SECRET_KEY_ID: "default",
  REDIS_URL: "",
  PUBLIC_APP_URL: origin,
  ALLOW_PRIVATE_WEBHOOKS: "0",
  NODE_ENV: "test",
  CHECKPOINT_DISABLE: "1",
});
let prisma;
try {
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    env: process.env, encoding: "utf8",
  });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  const authorize = await fakeProvider();
  ({ prisma } = await import("../src/server/db.ts"));
  const { createSessionToken, verifySessionToken } = await import("../src/server/auth.ts");
  const { qualityAdminRoutes } = await import("../src/server/routes/quality-admin.ts");
  const { ssoRoutes } = await import("../src/server/routes/sso.ts");
  const app = new Hono().route("/api/quality", qualityAdminRoutes).route(auth, ssoRoutes);
  const hidden = [clientSecret];

  async function request(path, status, cookie, method = "GET", body) {
    const url = new URL(path, origin);
    assert.equal(url.origin, origin);
    const response = await app.request(url.href, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status, method + " " + url.pathname);
    const text = await response.text();
    assert(!/clientSecretEncrypted|scimTokenHash|"clientSecret"/.test(text), "Secret field in SSO response");
    for (const secret of hidden) assert(!text.includes(secret), "SSO response exposed a secret");
    const data = response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : null;
    const cookies = response.headers.getSetCookie().map(value => value.split(";")[0]);
    if (status >= 400) assert(!cookies.some(value => value.startsWith("session=")));
    return { data, cookies, location: response.headers.get("location") };
  }

  async function fixture(name, team) {
    const email = name + "@example.test";
    const { id: userId } = await prisma.user.create({ data: { email, password: "unused", workspace: name } });
    const workspaceId = team || (await prisma.workspace.create({ data: { ownerId: userId, name, slug: name } })).id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role: team ? "admin" : "owner" } });
    return {
      userId, workspaceId, cookie: "session=" + await createSessionToken(userId, workspaceId),
      claims: { preferred_username: email, sub: randomUUID(), oid: randomUUID() },
    };
  }

  const owner = await fixture("owner");
  const member = await fixture("admin", owner.workspaceId);
  const outsider = await fixture("outsider");

  await request(admin, 401);
  await request(admin, 403, member.cookie);
  await request(admin, 403, member.cookie, "POST", oidc);
  for (const invalid of [
    { enabled: true }, { enforce: true }, { clientId: "" }, { clientSecret: undefined },
    { issuerUrl: "http://login.microsoftonline.com" }, { issuerUrl: issuer + "?query" },
    { domains: ["owner@example.test"] }, { domains: [] }, { lastTestedAt: new Date() },
  ]) {
    await request(admin, 400, owner.cookie, "POST", { ...oidc, ...invalid });
  }
  await request(admin, 400, owner.cookie, "POST", { name: "Incomplete", kind: "saml", domains: oidc.domains });
  assert.equal(await prisma.ssoConnection.count(), 0);

  const certificate = randomUUID();
  hidden.push(certificate);
  const { data: saml } = await request(admin, 201, owner.cookie, "POST", {
    kind: "saml", name: "Example SAML", domains: oidc.domains, entryPoint: provider + "/saml2", certificate,
  });
  assert.equal(saml.spMetadataUrl, origin + auth + "/" + saml.id + "/metadata");
  assert.equal(saml.certificate, "configured");
  await request(admin + "/" + saml.id, 204, owner.cookie, "DELETE");

  const { data: created } = await request(admin, 201, owner.cookie, "POST", oidc);
  const path = admin + "/" + created.id;
  const login = auth + "/" + created.id;
  const connection = () => prisma.ssoConnection.findUniqueOrThrow({ where: { id: created.id } });
  const patch = async (body, status = 200) => (await request(path, status, owner.cookie, "PATCH", body)).data;
  assert.deepEqual(created.domains, ["example.test"]);
  assert.equal(created.enabled, false);
  assert.equal(created.enforce, false);
  assert.equal(created.lastTestedAt, null);
  assert.equal(created.clientSecretConfigured, true);
  assert.equal(created.callbackUrl, origin + login + "/callback");
  assert.equal(created.startUrl, origin + login + "/start");
  assert.equal(created.spMetadataUrl, null);
  const stored = await connection();
  assert(stored.clientSecretEncrypted && !stored.clientSecretEncrypted.includes(clientSecret));
  hidden.push(stored.clientSecretEncrypted);

  assert.deepEqual((await request(admin, 200, outsider.cookie)).data, []);
  for (const [cookie, status] of [[member.cookie, 403], [outsider.cookie, 404]]) {
    await request(path, status, cookie, "PATCH", { name: "Denied" });
    await request(path, status, cookie, "DELETE");
    await request(path + "/scim-token", status, cookie, "POST");
  }
  for (const invalid of [
    { enforce: true }, { enabled: true }, { kind: "saml" }, { clientId: null }, { clientSecret: null },
    { enabled: true, lastTestedAt: new Date() }, { workspaceId: outsider.workspaceId },
  ]) {
    await patch(invalid, 400);
  }
  assert.deepEqual(await connection(), stored);
  const { data: scim } = await request(path + "/scim-token", 200, owner.cookie, "POST");
  const { scimTokenHash } = await connection();
  assert(scim.token && scimTokenHash && scimTokenHash !== scim.token);
  hidden.push(scimTokenHash, scim.token);
  assert.equal((await patch({ name: "Entra" })).scimEnabled, true);
  const { data: listed } = await request(admin, 200, owner.cookie);
  assert.deepEqual(listed.map(item => item.name), ["Entra"]);
  await request(login + "/start", 404);
  await request(login + "/test", 401);
  await request(login + "/test", 403, member.cookie);
  await request(login + "/test", 404, outsider.cookie);
  await request(login + "/link", 404, member.cookie);
  assert.deepEqual((await request(auth + "/mine", 200, member.cookie)).data, []);

  // Emulate one browser following the application and IdP redirects.
  async function begin(action, claims, cookie) {
    const redirect = await request(login + "/" + action, 302, cookie);
    const callback = authorize(redirect.location, created.callbackUrl, claims);
    assert(redirect.cookies.length, "Missing browser binding");
    return { callback, cookie: [cookie, ...redirect.cookies].filter(Boolean).join("; ") };
  }

  async function complete(action, claims, cookie, status = 302) {
    const flow = await begin(action, claims, cookie);
    return request(flow.callback, status, flow.cookie);
  }

  function checkSettings(result, expected) {
    const location = new URL(result.location);
    assert.equal(location.origin + location.pathname, origin + "/dashboard/settings");
    assert.equal(location.searchParams.get("tab"), "sso");
    assert.equal(location.searchParams.get("ssoResult"), expected);
    assert(!result.cookies.some(value => value.startsWith("session=")), "Unexpected session change");
  }

  async function checkLogin(result, userId) {
    const session = result.cookies.find(value => value.startsWith("session="));
    assert(session, "Expected a signed session cookie");
    assert.deepEqual(await verifySessionToken(session.slice(8)), { userId, workspaceId: owner.workspaceId });
    assert.equal(result.location, origin + "/dashboard");
  }

  const links = () => prisma.account.findMany({ where: { type: "sso", provider: "sso:" + created.id } });
  const discovery = auth + "?email=" + member.claims.preferred_username;
  const mine = async () => (await request(auth + "/mine", 200, member.cookie)).data;

  // Saving is offline. Reject private discovery targets before opening a connection.
  await patch({ issuerUrl: "https://127.0.0.1" });
  checkSettings(await request(login + "/test", 302, owner.cookie), "failure");
  assert.equal(https.request.mock.callCount(), 0);
  await patch({ issuerUrl: issuer });

  // Testing must authenticate the same owner without creating a session or identity link.
  const stale = await begin("test", owner.claims, owner.cookie);
  checkSettings(await complete("test", member.claims, owner.cookie), "failure");
  checkSettings(await complete("test", { ...owner.claims, tid: randomUUID() }, owner.cookie), "failure");
  await patch({ name: "Updated Entra" });
  checkSettings(await request(stale.callback, 302, stale.cookie), "failure");
  await request(stale.callback, 401, stale.cookie);
  assert.equal((await connection()).lastTestedAt, null);
  checkSettings(await complete("test", owner.claims, owner.cookie), "success");
  const tested = await connection();
  assert(tested.lastTestedAt && !tested.enabled);
  assert.equal((await links()).length, 0);
  await patch({ enabled: true, domains: ["elsewhere.test"] }, 400);
  assert.equal((await patch({ enabled: true })).enabled, true);
  assert.equal((await patch({ name: "Entra ID" })).lastTestedAt, tested.lastTestedAt.toISOString());

  // A matching email or domain alone cannot establish an application session.
  assert.deepEqual((await request(discovery, 200)).data, []);
  assert.deepEqual((await mine()).map(item => [item.id, item.linked]), [[created.id, false]]);
  await complete("start", member.claims, undefined, 403);
  checkSettings(await complete("link", outsider.claims, member.cookie), "failure");
  const switched = await begin("link", member.claims, member.cookie);
  const switchedCookie = switched.cookie.replace(member.cookie, owner.cookie);
  checkSettings(await request(switched.callback, 302, switchedCookie), "failure");
  assert.equal((await links()).length, 0);
  checkSettings(await complete("link", member.claims, member.cookie), "linked");
  assert.deepEqual((await links()).map(row => row.userId), [member.userId]);
  assert.deepEqual((await mine()).map(item => item.linked), [true]);
  assert.deepEqual((await request(discovery, 200)).data.map(item => item.id), [created.id]);
  assert.deepEqual((await request(auth + "/mine", 200, outsider.cookie)).data, []);
  await complete("start", { ...member.claims, sub: randomUUID(), oid: randomUUID() }, undefined, 403);
  await complete("start", { ...member.claims, wrongKey: true }, undefined, 401);
  await complete("start", { ...member.claims, nonce: randomUUID() }, undefined, 401);
  const detached = await begin("start", member.claims);
  await request(detached.callback, 401);
  const loginFlow = await begin("start", member.claims);
  await checkLogin(await request(loginFlow.callback, 302, loginFlow.cookie), member.userId);
  await request(loginFlow.callback, 401, loginFlow.cookie);
  assert.equal(await prisma.user.count(), 3);
  assert.equal(await prisma.workspaceMember.count(), 3);

  // An invitation authorizes exactly one new member and pins the issued session.
  async function invite(email) {
    const invitation = await prisma.workspaceInvitation.create({
      data: {
        email, workspaceId: owner.workspaceId, invitedById: owner.userId, role: "viewer",
        token: randomUUID(), expiresAt: new Date(Date.now() + 60_000),
      },
    });
    return "start?returnTo=" + encodeURIComponent("/invite/" + invitation.token);
  }
  const email = "new@example.test";
  const invited = await invite(email);
  const guest = { email, sub: randomUUID(), oid: randomUUID() };
  const accepted = await complete(invited, guest);
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { memberships: true } });
  await checkLogin(accepted, user.id);
  assert.deepEqual(user.memberships.map(row => [row.workspaceId, row.role]), [[owner.workspaceId, "viewer"]]);
  await request(login + "/" + invited, 410);
  await prisma.workspaceMember.delete({ where: { id: user.memberships[0].id } });
  await complete("start", guest, undefined, 403);
  assert.equal(await prisma.workspaceMember.count({ where: { userId: user.id } }), 0);

  // A pre-existing account has to authorize linking from its own session.
  const existing = await invite(outsider.claims.preferred_username);
  await complete(existing, outsider.claims, undefined, 403);
  await complete(existing, outsider.claims, member.cookie, 403);
  assert.equal(await prisma.workspaceMember.count({ where: { userId: outsider.userId } }), 1);
  await checkLogin(await complete(existing, outsider.claims, outsider.cookie), outsider.userId);

  const disabled = await patch({ enabled: false });
  assert(!disabled.enabled && !disabled.enforce);
  await request(login + "/start", 404);
  assert.deepEqual((await request(discovery, 200)).data, []);
  await patch({ enabled: true });
  const changed = await patch({ domains: ["example.test", "elsewhere.test"] });
  assert(!changed.enabled && !changed.enforce && !changed.lastTestedAt);
  await patch({ enabled: true }, 400);
  assert((await links()).some(link => link.userId === member.userId));
  await patch({ clientId: randomUUID() });
  assert.equal((await links()).length, 0);
  await request(path, 204, owner.cookie, "DELETE");
  assert.deepEqual((await request(admin, 200, owner.cookie)).data, []);
  console.log("SSO passed. Verified owner controls, tenant isolation, secret handling, Entra test, linking and sign-in.");
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
