import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";

// Set the disposable database before importing any module that initializes Prisma.
const directory = await mkdtemp(join(tmpdir(), "testimprint-invitations-"));
const database = join(directory, "test.db");
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: "file:" + database,
  AUTH_SECRET: "temporary-invitation-session-secret",
  ENVIRONMENT_SECRET_KEY: "temporary-invitation-encryption-key",
  CHECKPOINT_DISABLE: "1",
});
let prisma;
try {
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    env: process.env, encoding: "utf8",
  });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { authRoutes } = await import("../src/server/routes/auth.ts");
  const { workspaceRoutes } = await import("../src/server/routes/workspaces.ts");
  const { ssoRoutes } = await import("../src/server/routes/sso.ts");
  const { redactRequestSecrets } = await import("../src/server/audit.ts");
  for (const url of [
    "/signup?invite=qvinv_example", "/signin?invite=qvinv_example",
    "/api/auth/sso?email=demo&inviteToken=qvinv_example",
    "/api/auth/sso/test/start?returnTo=%2Finvite%2Fqvinv_example",
    "/invite/qvinv_example", "/api/workspaces/invitations/qvinv_example/accept",
  ]) {
    assert(!redactRequestSecrets("GET " + url + " 200").includes("qvinv_example"));
  }
  const { verifySessionToken } = await import("../src/server/auth.ts");
  const app = new Hono()
    .route("/api/auth", authRoutes)
    .route("/api/auth/sso", ssoRoutes)
    .route("/api/workspaces", workspaceRoutes);
  const password = "invitation-fixture-only";
  const signup = "/api/auth/signup";
  const signin = "/api/auth/signin";

  async function invitationState() {
    const orderBy = { id: "asc" };
    return Promise.all([
      prisma.user.findMany({ orderBy, select: { id: true, email: true, updatedAt: true } }),
      prisma.workspace.findMany({ orderBy, select: { id: true, name: true, ownerId: true } }),
      prisma.workspaceMember.findMany({ orderBy }),
      prisma.workspaceInvitation.findMany({ orderBy }),
    ]);
  }

  async function request(path, status, body, cookie, method = body ? "POST" : "GET") {
    const before = status >= 400 ? await invitationState() : undefined;
    const response = await app.request(path, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status, method + " " + path.split("?")[0]);
    const session = response.headers.get("set-cookie")?.split(";")[0];
    if (before) {
      assert(!session, "A failed request must not mint a session");
      assert.deepEqual(await invitationState(), before, "A failed request changed workspace or account state");
    }
    const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
    return { data, cookie: session, cacheControl: response.headers.get("cache-control") };
  }

  async function checkSession(cookie, userId, workspaceId, role) {
    assert(cookie?.startsWith("session="), "Expected session cookie");
    const session = await verifySessionToken(cookie.slice("session=".length));
    assert.deepEqual(session, { userId, workspaceId });
    const { data: me } = await request("/api/auth/me", 200, undefined, cookie);
    assert.equal(me.id, userId);
    assert.equal(me.activeWorkspace.id, workspaceId);
    assert.equal(me.activeWorkspace.role, role);
  }

  const owner = await request(signup, 200, { email: "owner@example.test", password, workspace: "Team QA" });
  const team = owner.data.workspaceId;
  const invitations = "/api/workspaces/" + team + "/invitations";
  const preview = invitation => "/api/workspaces/invitations/" + invitation.token;
  const accept = invitation => preview(invitation) + "/accept";
  const credentials = invitation => ({ email: invitation.email, password, inviteToken: invitation.token });
  await checkSession(owner.cookie, owner.data.id, team, "owner");

  async function invite(email, role) {
    const { data } = await request(invitations, 201, { email, role }, owner.cookie);
    assert.equal(data.email, email.trim().toLowerCase());
    assert.equal(data.role, role);
    assert(data.token);
    return data;
  }

  async function checkClaim(invitation, userId, cookie) {
    const member = await prisma.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: team, userId } },
    });
    assert.equal(member.invitedById, owner.data.id);
    assert.equal(member.role, invitation.role);
    const row = await prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: invitation.id } });
    assert(row.acceptedAt);
    await checkSession(cookie, userId, team, invitation.role);
    await request(preview(invitation), 410);
  }

  const first = await invite("  NewUser@Example.Test ", "viewer");
  const { data: info } = await request(preview(first), 200);
  assert.equal(info.email, first.email);
  assert.equal(info.workspace.name, "Team QA");
  assert.equal(info.role, "viewer");
  await request(signup, 403, { ...credentials(first), email: "wrong@example.test" });
  const joined = await request(signup, 200, {
    ...credentials(first), email: " NewUser@EXAMPLE.Test ",
    role: "owner", workspace: "Should not be created", workspaceId: "unrelated",
  });
  assert.equal(joined.data.workspaceId, team, "Signup must join the invited workspace");
  assert.equal(joined.data.email, first.email);
  assert.equal(joined.data.workspace, "Team QA");
  await checkClaim(first, joined.data.id, joined.cookie);
  assert.equal(await prisma.workspace.count(), 1, "Invited signup created an unrelated workspace");
  await request(signup, 410, credentials(first));
  await request(signin, 410, credentials(first));
  await request(accept(first), 410, {}, joined.cookie);
  await request(invitations, 403, { email: "other@example.test", role: "admin" }, joined.cookie);

  const viewLink = invitation => invitations + "/" + invitation.id + "/link";
  const regenerateLink = invitation => invitations + "/" + invitation.id + "/regenerate";
  const pendingLink = await invite("pending-link@example.test", "editor");
  const listed = await request(invitations, 200, undefined, owner.cookie);
  assert(listed.data.some(item => item.id === pendingLink.id));
  assert(listed.data.every(item => !("token" in item)));
  const { data: apiKey } = await request("/api/auth/api-keys", 201, { name: "invitation-scope", scopes: ["*"] }, owner.cookie);
  for (const [route, method] of [[viewLink, "GET"], [regenerateLink, "POST"]]) {
    await request(route(pendingLink), 401, undefined, undefined, method);
    await request(route(pendingLink), 403, undefined, joined.cookie, method);
    await request(route(first), 404, undefined, owner.cookie, method);
    const byKey = await app.request(route(pendingLink), { method, headers: { Authorization: "Bearer " + apiKey.token } });
    assert.equal(byKey.status, 403);
  }
  await request(invitations + "/" + first.id, 404, undefined, owner.cookie, "DELETE");
  const original = await invitationState();
  const viewed = await request(viewLink(pendingLink), 200, undefined, owner.cookie);
  assert.match(viewed.cacheControl, /no-store/);
  assert.deepEqual(viewed.data, pendingLink);
  assert.deepEqual(await invitationState(), original);
  const beforeRotation = Date.now();
  const renewed = await request(regenerateLink(pendingLink), 200, {
    role: "admin", email: "ignored@example.test", token: "ignored",
  }, owner.cookie);
  assert.match(renewed.cacheControl, /no-store/);
  assert.notEqual(renewed.data.token, pendingLink.token);
  assert.match(renewed.data.token, /^qvinv_[a-f0-9]{40}$/);
  assert.deepEqual(
    { ...renewed.data, token: pendingLink.token, expiresAt: pendingLink.expiresAt },
    pendingLink,
    "Rotation must preserve the recipient, role and original invitation",
  );
  assert(Date.parse(renewed.data.expiresAt) >= beforeRotation + 14 * 86_400_000);
  assert.deepEqual((await request(viewLink(pendingLink), 200, undefined, owner.cookie)).data, renewed.data);
  await request(preview(pendingLink), 404);
  await request(signup, 404, credentials(pendingLink));
  const events = await prisma.auditEvent.findMany({ where: { workspaceId: team, targetId: pendingLink.id } });
  assert.equal(events.filter(event => event.action === "invitation.link.viewed").length, 2);
  assert.equal(events.filter(event => event.action === "invitation.link.regenerated").length, 1);
  assert(events.every(event => event.actorId === owner.data.id));
  assert(!JSON.stringify(events).includes("qvinv_"));
  const invited = await request(signup, 200, credentials(renewed.data));
  await checkClaim(renewed.data, invited.data.id, invited.cookie);

  // A supplied but unusable token must never fall back to creating a personal workspace.
  for (const inviteToken of ["", "   ", null, 123]) {
    await request(signup, 400, { email: "empty@example.test", password, inviteToken });
    await request(signin, 400, { email: owner.data.email, password, inviteToken });
  }
  const expired = await invite("expired@example.test", "admin");
  await prisma.workspaceInvitation.update({ where: { id: expired.id }, data: { expiresAt: new Date(0) } });
  await request(signup, 410, credentials(expired));
  await request(viewLink(expired), 410, undefined, owner.cookie);
  const refreshed = await request(regenerateLink(expired), 200, undefined, owner.cookie, "POST");
  assert.equal(refreshed.data.role, "admin");
  assert.equal(refreshed.data.id, expired.id);
  assert.notEqual(refreshed.data.token, expired.token);
  await request(preview(refreshed.data), 200);
  await request(preview(expired), 404);
  const revoked = await invite("revoked@example.test", "editor");
  await request(invitations + "/" + revoked.id, 204, undefined, owner.cookie, "DELETE");
  await request(signup, 404, credentials(revoked));
  await request(viewLink(revoked), 404, undefined, owner.cookie);
  await request(regenerateLink(revoked), 404, undefined, owner.cookie, "POST");
  const replaced = await invite("reissued@example.test", "admin");
  const reissued = await invite(replaced.email, "viewer");
  assert.notEqual(replaced.token, reissued.token);
  await request(signup, 404, credentials(replaced));
  const replacement = await request(signup, 200, credentials(reissued));
  await checkClaim(reissued, replacement.data.id, replacement.cookie);

  // Email alone grants no membership. The same account can later join with proof
  // of its password and the invitation, keeping its original personal workspace.
  const pending = await invite("personal@example.test", "editor");
  const login = { email: pending.email, password };
  const personal = await request(signup, 200, login);
  for (const [route, method] of [[viewLink, "GET"], [regenerateLink, "POST"]]) {
    await request(route(pending), 404, undefined, personal.cookie, method);
    await request(route(pending).replace(team, personal.data.workspaceId), 404, undefined, personal.cookie, method);
  }
  const pendingAccount = await request("/api/auth/me", 200, undefined, personal.cookie);
  assert.equal(pendingAccount.data.hasPendingInvitation, true);
  assert(!JSON.stringify(pendingAccount.data).includes(pending.token));
  const userId = personal.data.id;
  assert.notEqual(personal.data.workspaceId, team);
  const ownWorkspace = await prisma.workspace.findUniqueOrThrow({ where: { id: personal.data.workspaceId } });
  assert.equal(ownWorkspace.ownerId, userId);
  await checkSession(personal.cookie, userId, personal.data.workspaceId, "owner");
  const ordinary = await request(signin, 200, login);
  await checkSession(ordinary.cookie, userId, personal.data.workspaceId, "owner");
  assert.equal(await prisma.workspaceMember.count({ where: { userId } }), 1);
  await request(preview(pending), 200);
  // SQLite's case-sensitive email uniqueness must not split an older account in two.
  await prisma.user.update({ where: { id: userId }, data: { email: "Personal@Example.test" } });
  await request(signup, 400, credentials(pending));
  await request(signin, 401, { ...credentials(pending), password: "wrong-password" });
  await request(signin, 403, { ...credentials(pending), email: first.email });
  const signedIn = await request(signin, 200, { ...credentials(pending), role: "owner" });
  assert.equal(signedIn.data.id, userId);
  assert.equal(signedIn.data.workspaceId, team);
  assert.equal(signedIn.data.workspace, "Team QA");
  await checkClaim(pending, userId, signedIn.cookie);
  assert.equal((await request("/api/auth/me", 200, undefined, signedIn.cookie)).data.hasPendingInvitation, false);
  assert.equal(await prisma.workspaceMember.count({ where: { userId } }), 2);
  await checkSession(personal.cookie, userId, personal.data.workspaceId, "owner");

  const existing = await request(signup, 200, { email: "existing@example.test", password });
  const explicit = await invite(existing.data.email, "admin");
  await request(accept(explicit), 401, {});
  await request(accept(explicit), 403, {}, personal.cookie);
  const accepted = await request(accept(explicit), 200, { role: "owner" }, existing.cookie);
  assert.equal(accepted.data.workspace.id, team);
  assert.equal(accepted.data.role, "admin");
  await checkClaim(explicit, existing.data.id, accepted.cookie);

  // Another provisioning path may have added a member after the link was sent.
  const provisioned = await request(signup, 200, { email: "provisioned@example.test", password });
  const outstanding = await invite(provisioned.data.email, "admin");
  await prisma.workspaceMember.create({
    data: { workspaceId: team, userId: provisioned.data.id, role: "viewer" },
  });
  await request(viewLink(outstanding), 409, undefined, owner.cookie);
  await request(regenerateLink(outstanding), 409, undefined, owner.cookie, "POST");
  const preserved = await request(accept(outstanding), 200, {}, provisioned.cookie);
  assert.equal(preserved.data.role, "viewer");
  await checkSession(preserved.cookie, provisioned.data.id, team, "viewer");
  await request(preview(outstanding), 410);

  // Both SSO connections serve the domain. Only the invited workspace is eligible.
  const companyUser = { email: "existing@company.test", password };
  await request(signup, 200, companyUser);
  const companyInvite = await invite(companyUser.email, "viewer");
  const newcomer = await invite("new@company.test", "editor");
  const connection = {
    name: "Company", kind: "oidc", domains: JSON.stringify(["company.test"]), enabled: true,
  };
  const sso = await prisma.ssoConnection.create({ data: { ...connection, workspaceId: team, enforce: true } });
  const other = await prisma.ssoConnection.create({ data: { ...connection, workspaceId: personal.data.workspaceId } });
  // An unrelated workspace cannot enforce sign-in for a whole email domain.
  const independent = await request(signin, 200, companyUser);
  assert.notEqual(independent.data.workspaceId, team);
  assert.deepEqual((await request("/api/auth/sso?email=" + encodeURIComponent(companyUser.email), 200)).data, []);
  for (const [route, recipient] of [[signup, newcomer], [signin, companyInvite]]) {
    const { data } = await request(route, 403, credentials(recipient));
    assert.equal(data.ssoRequired, true);
    assert.equal(data.ssoStartUrl, "/api/auth/sso/" + sso.id + "/start");
  }
  const discovery = email => "/api/auth/sso?" + new URLSearchParams({ email, inviteToken: newcomer.token });
  await request(discovery("other@company.test"), 403);
  await request(discovery(""), 403);
  const choices = await request(discovery(newcomer.email), 200);
  assert.deepEqual(choices.data.map(choice => choice.id), [sso.id]);
  const returnTo = encodeURIComponent("/invite/" + newcomer.token);
  await request("/api/auth/sso/" + other.id + "/start?returnTo=" + returnTo, 403);

  // A private account with a matching email must still complete the team's SSO.
  const separate = await request(signup, 200, { email: newcomer.email, password });
  assert.notEqual(separate.data.workspaceId, team);
  const challenge = await request(accept(newcomer), 403, {}, separate.cookie);
  assert.equal(challenge.data.ssoRequired, true);
  assert.equal(challenge.data.ssoStartUrl, "/api/auth/sso/" + sso.id + "/start");
  await request(preview(newcomer), 200);
  console.log("Workspace invitations passed. Verified signup, sign-in, explicit acceptance, role and session binding, invalid token rollback and SSO.");
} finally {
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
