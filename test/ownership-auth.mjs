import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { Hono } from "hono";
import { SignJWT } from "jose";

const directory = await mkdtemp(join(tmpdir(), "testimprint-ownership-auth-"));
const database = join(directory, "test.db");
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, CHECKPOINT_DISABLE: "1",
  AUTH_SECRET: "temporary-ownership-session-secret",
  ENVIRONMENT_SECRET_KEY: "temporary-ownership-encryption-key",
  PUBLIC_APP_URL: "http://localhost", REDIS_URL: "",
});
let prisma;
try {
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    env: process.env, encoding: "utf8",
  });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { createSessionToken, createDesktopToken } = await import("../src/server/auth.ts");
  const { createSsoTransaction } = await import("../src/server/sso-state.ts");
  const { requireAuth, requireUserSession } = await import("../src/server/middleware.ts");
  const { requireOwnershipSession, ownershipAuth, verifyOwnershipAuth } = await import("../src/server/ownership-auth.ts");
  const { ssoRoutes } = await import("../src/server/routes/sso.ts");
  const { workspaceRoutes } = await import("../src/server/routes/workspaces.ts");
  const app = new Hono()
    .route("/sso", ssoRoutes)
    .route("/workspaces", workspaceRoutes)
    .post("/verify", requireAuth, requireUserSession, requireOwnershipSession, async c => {
      const { check, password, recovery } = await c.req.json();
      if (check) await verifyOwnershipAuth(c, password, recovery);
      return c.json(await ownershipAuth(c, recovery));
    });

  const password = "temporary-ownership-password";
  const hash = await bcrypt.hash(password, 4);
  const owner = await prisma.user.create({ data: { email: "owner@example.test", workspace: "QA", password: hash } });
  const member = await prisma.user.create({ data: { email: "member@example.test", workspace: "QA", password: hash } });
  const team = await prisma.workspace.create({ data: { name: "QA", slug: "qa", ownerId: owner.id } });
  const workspaceId = team.id;
  await prisma.workspaceMember.createMany({ data: [
    { workspaceId, userId: owner.id, role: "owner" }, { workspaceId, userId: member.id, role: "admin" },
  ] });
  const session = await createSessionToken(member.id, workspaceId);
  async function verify(token, expected, body = {}, headers = {}) {
    const response = await app.request("/verify", {
      method: "POST", headers: { Cookie: "session=" + token, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    if (expected === 403) return assert.equal(response.status, 403);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(await response.json(), expected);
  }
  await verify(session, "password");
  for (const invalid of [undefined, null, {}, "", "wrong"]) {
    await verify(session, 403, { check: true, password: invalid });
  }
  await verify(session, "password", { check: true, password, recovery: true });
  await verify(session, 403, { check: true, password }, { "Sec-Fetch-Site": "cross-site" });
  await verify(session, 403, { check: true, password }, { Authorization: "Bearer " + session });
  const desktop = await createDesktopToken(member.id, workspaceId);
  await verify(desktop, 403, { check: true, password });
  async function switchTeam(headers, expected) {
    const result = await app.request("/workspaces/switch", {
      method: "POST", headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ workspaceId }),
    });
    assert.equal(result.status, expected);
    if (expected === 403) assert.equal(result.headers.get("set-cookie"), null);
    return result;
  }
  await switchTeam({ Authorization: "Bearer " + desktop }, 403);
  await switchTeam({ Cookie: "session=" + desktop }, 403);
  await switchTeam({ Authorization: "Bearer " + session }, 200);

  const provider = await prisma.ssoConnection.create({
    data: { name: "Company", kind: "saml", workspaceId, enabled: true },
  });
  const subjectHash = "test-subject";
  const link = await prisma.account.create({ data: {
    userId: member.id, type: "sso", provider: "sso:" + provider.id, providerAccountId: subjectHash,
  } });
  // Start at the single-use same-site callback following SAML validation.
  async function callback(returnTo) {
    const state = await createSsoTransaction({
      purpose: "signin", connectionId: provider.id, version: provider.updatedAt.toISOString(),
      returnTo, validated: { email: member.email, subjectHash },
    }, provider.id + ":browser");
    const response = await app.request("/sso/" + provider.id + "/callback?state=" + state, {
      headers: { Cookie: "sso_" + state + "=browser" },
    });
    assert.equal(response.status, 302);
    return response.headers.getSetCookie().find(value => value.startsWith("session=")).split(";")[0].slice(8);
  }
  const fresh = await callback("/dashboard");
  await verify(fresh, "recent-sso", { check: true });
  await verify(fresh, 403, { check: true, recovery: true });
  await verify(fresh, "password", { check: true, recovery: true, password });
  const switched = await switchTeam({ Cookie: "session=" + fresh }, 200);
  await verify(switched.headers.get("set-cookie").split(";")[0].slice(8), "password");
  await prisma.workspaceInvitation.create({ data: {
    email: member.email, workspaceId, invitedById: owner.id, token: "fixture", expiresAt: new Date(Date.now() + 60_000),
  } });
  const refused = await app.request("/workspaces/invitations/fixture/accept", {
    method: "POST", headers: { Authorization: "Bearer " + desktop },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.headers.get("set-cookie"), null);
  await verify(await callback("/invite/fixture"), "password");

  const other = await prisma.workspace.create({ data: { name: "Other", slug: "other", ownerId: member.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: other.id, userId: member.id, role: "owner" } });
  const version = provider.updatedAt.toISOString();
  await verify(await createSessionToken(member.id, other.id, { connectionId: provider.id, version }), "password");
  for (const age of [300, -60]) {
    const token = await new SignJWT({ sub: member.id, wsid: workspaceId, ssoId: provider.id, ssoVersion: version })
      .setProtectedHeader({ alg: "HS256" }).setIssuedAt(Math.floor(Date.now() / 1000) - age)
      .setExpirationTime("30d").sign(new TextEncoder().encode(process.env.AUTH_SECRET));
    await verify(token, "password");
  }
  await prisma.user.update({ where: { id: member.id }, data: { password: "" } });
  await verify(session, "sign-in-with-sso");
  await verify(fresh, "recent-sso", { check: true });
  await verify(fresh, 403, { check: true, password, recovery: true });
  await prisma.account.delete({ where: { id: link.id } });
  await verify(fresh, 403, { check: true, password });
  await prisma.account.create({ data: link });
  await prisma.user.update({ where: { id: member.id }, data: { password: hash } });
  await prisma.ssoConnection.update({ where: { id: provider.id }, data: { enforce: true } });
  await verify(fresh, "sign-in-with-sso");
  await verify(fresh, 403, { check: true, password });
  await verify(fresh, 403, { check: true, password, recovery: true });
  console.log("Ownership password, interactive session and workspace-bound SSO checks passed.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
