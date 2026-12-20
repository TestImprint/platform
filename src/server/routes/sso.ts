import { applyDirectoryRules } from "../studio/directory";
import { randomBytes } from "node:crypto";
import { generateServiceProviderMetadata } from "@node-saml/node-saml";
import type { SsoConnection } from "@prisma/client";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import * as oidc from "openid-client";
import { createSessionToken, setSessionCookie, verifyInteractiveSession, verifySessionToken } from "../auth";
import { hashOpaqueToken } from "../connector-auth";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import { limitHostedAuth } from "../hosted-auth";
import type { AppEnv } from "../middleware";
import { hostedSsoProvider, hostedSsoVersion } from "../sso-hosted";
import { oidcClient, verifyOidc } from "../sso-oidc";
import { samlClient, verifySaml } from "../sso-saml";
import {
  consumeSsoTransaction, createSsoTransaction, SSO_TTL_MS, type SsoIdentity, type SsoTransaction,
} from "../sso-state";
import { acceptInvitation, findAccountByEmail, invitationToken, pendingInvitation } from "../workspace-invitations";

export const ssoRoutes = new Hono<AppEnv>();
type RequestContext = Context<AppEnv>;
type Purpose = NonNullable<SsoTransaction["purpose"]>;

ssoRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  await next();
});

function publicUrl(path: string) {
  return new URL(path, process.env.PUBLIC_APP_URL || "http://localhost:3001");
}

function callbackUrl(id: string) {
  return publicUrl(`/api/auth/sso/${encodeURIComponent(id)}/callback`);
}

function settingsResult(c: RequestContext, result: "linked" | "success" | "failure") {
  return c.redirect(publicUrl(`/dashboard/settings?tab=sso&ssoResult=${result}`).href, 302);
}

function failedSignIn(c: RequestContext) {
  return c.redirect(publicUrl("/signin#sso-error").href, 302);
}

function safeReturnTo(value: string | undefined) {
  if (value?.startsWith("/invite/")) return "/invite/" + invitationToken(value.slice(8));
  if (value && /^\/dashboard(?:[/?#]|$)/.test(value) && !/[\\\s]/.test(value)) return value;
  return "/dashboard";
}

function domainAllowed(email: string, rawDomains: string) {
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(email)) return false;
  try {
    const domains: unknown = JSON.parse(rawDomains);
    const domain = email.split("@")[1].toLowerCase();
    return Array.isArray(domains) && (!domains.length || domains.some(d => typeof d === "string" && d.toLowerCase() === domain));
  } catch { return false; }
}

async function browserSession(c: RequestContext) {
  // Bearer API keys/desktop tokens cannot authorize interactive linking.
  const cookie = getCookie(c, "session");
  if (!cookie) return null;
  if (isHosted()) {
    if (c.req.header("Authorization")) return null;
    const session = await verifyInteractiveSession(c);
    return session && { ...session, hash: hashOpaqueToken(cookie) };
  }
  const session = await verifySessionToken(cookie);
  return session && { ...session, hash: hashOpaqueToken(cookie), sso: null };
}

async function currentMember(c: RequestContext) {
  const session = await browserSession(c);
  if (!session?.workspaceId) throw new HTTPException(401, { message: "Sign in to continue." });
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: session.workspaceId, userId: session.userId } },
    select: { role: true, user: { select: { email: true } } },
  });
  if (!member) throw new HTTPException(403, { message: "Workspace membership required." });
  return { ...session, workspaceId: session.workspaceId, email: member.user.email, role: member.role };
}

const provider = (id: string) => "sso:" + id;
const publicFields = { id: true, name: true, kind: true, domains: true };
function publicShape({ id, name, kind }: Pick<SsoConnection, "id" | "name" | "kind">) {
  return { id, name, kind };
}

ssoRoutes.get("/mine", async (c) => {
  const member = await currentMember(c);
  const connections = await prisma.ssoConnection.findMany({
    where: { workspaceId: member.workspaceId, enabled: true },
    select: { ...publicFields, issuerUrl: true, lastTestedAt: true },
  });
  const links = await prisma.account.findMany({
    where: { userId: member.userId, type: "sso" }, select: { provider: true },
  });
  const linked = new Set(links.map(link => link.provider));
  const multipleWorkspaces = isHosted() && !!await prisma.workspaceMember.findFirst({
    where: { userId: member.userId, workspaceId: { not: member.workspaceId } }, select: { id: true },
  });
  return c.json(connections.filter(item => domainAllowed(member.email, item.domains) &&
    (!isHosted() || (hostedSsoProvider(item) && item.lastTestedAt)))
    .map(item => ({
      ...publicShape(item), linked: linked.has(provider(item.id)),
      ...(isHosted() && { multipleWorkspaces, primaryRequired: !!member.sso, startUrl: publicUrl("/api/auth/sso/" + encodeURIComponent(item.id) + "/start").href }),
    })));
});

// Public discovery never offers a newly created workspace's provider to
// unrelated users merely because the owner entered their email domain.
ssoRoutes.get("/", async (c) => {
  // The hosted sign-in page accepts a workspace link. Never disclose linked
  // providers to unauthenticated callers searching by an email address.
  if (isHosted()) return c.notFound();
  const email = (c.req.query("email") ?? "").trim().toLowerCase();
  const token = c.req.query("inviteToken");
  const invitation = token === undefined ? null : await pendingInvitation(prisma, token, email);
  if (!domainAllowed(email, "[]")) return c.json([]);
  const user = invitation ? null : await findAccountByEmail(prisma, email);
  if (!invitation && !user) return c.json([]);
  const links = user && await prisma.account.findMany({
    where: { userId: user.id, type: "sso", provider: { startsWith: "sso:" } }, select: { provider: true },
  });
  const connections = await prisma.ssoConnection.findMany({
    where: {
      enabled: true,
      ...(invitation ? { workspaceId: invitation.workspaceId } : {
        id: { in: links?.map(link => link.provider.slice(4)) ?? [] },
        workspace: { members: { some: { userId: user!.id } } },
      }),
    },
    select: publicFields,
  });
  return c.json(connections.filter(item => domainAllowed(email, item.domains)).map(publicShape));
});

function flowCookie(state: string) {
  const secure = publicUrl("/").protocol === "https:";
  return { name: (secure ? "__Host-" : "") + "sso_" + state, secure, path: "/" };
}

// An intercepted state/RelayState alone cannot complete (or consume) a flow.
// Distinct cookies also allow parallel login attempts in separate tabs.
async function issueState(c: RequestContext, data: Omit<SsoTransaction, "expiresAt">) {
  const browser = randomBytes(32).toString("base64url");
  const state = await createSsoTransaction(data, data.connectionId + ":" + browser);
  const { name, secure, path } = flowCookie(state);
  setCookie(c, name, browser, {
    secure, path, httpOnly: true, maxAge: data.validated ? 60 : SSO_TTL_MS / 1000,
    sameSite: data.saml && secure ? "None" : "Lax",
  });
  return state;
}

async function takeState(c: RequestContext, id: string, state: string) {
  if (!/^[\w-]{43}$/.test(state)) return null;
  const { name, path, secure } = flowCookie(state);
  const browser = getCookie(c, name);
  if (!browser) return null;
  const data = await consumeSsoTransaction(state, id + ":" + browser);
  if (data) deleteCookie(c, name, { path, secure });
  return data;
}

async function start(c: RequestContext, purpose: Purpose) {
  const hosted = isHosted();
  if (hosted) limitHostedAuth(c, "sso");
  const member = purpose === "signin" ? null : await currentMember(c);
  if (hosted && member?.sso) {
    return c.json({ error: "Sign in with your primary account before connecting a provider." }, 403);
  }
  const connection = await prisma.ssoConnection.findFirst({
    where: { id: c.req.param("id"), workspaceId: member?.workspaceId, enabled: purpose === "test" ? undefined : true },
  });
  if (!connection || (hosted && (!hostedSsoProvider(connection) || (purpose !== "test" && !connection.lastTestedAt)))) {
    if (hosted && purpose === "signin") return failedSignIn(c);
    return c.json({ error: "SSO connection not found." }, 404);
  }
  if (purpose === "test" && member?.role !== "owner") return c.json({ error: "Workspace owner required." }, 403);
  const returnTo = purpose === "signin" ? safeReturnTo(c.req.query("returnTo")) : "/dashboard";
  const invite = returnTo.startsWith("/invite/") ? returnTo.slice(8) : null;
  if (hosted && invite) return c.json({ error: "Accept the invitation before connecting your work account." }, 403);
  const initiator = member ?? (invite ? await browserSession(c) : null);
  const site = c.req.header("Sec-Fetch-Site");
  const sameOrigin = site ? site === "same-origin" : c.req.header("Origin") === publicUrl("/").origin;
  if (initiator && (site === "cross-site" || (hosted && !sameOrigin))) {
    return c.json({ error: "Start single sign-on from this application." }, 403);
  }
  if (invite) {
    const invitation = await pendingInvitation(prisma, invite, undefined, connection.workspaceId);
    if (!domainAllowed(invitation.email, connection.domains)) {
      return c.json({ error: "This invitation is outside the allowed SSO domains." }, 403);
    }
  }
  const transaction = {
    purpose, connectionId: connection.id, version: connection.updatedAt.toISOString(),
    sessionHash: initiator?.hash, returnTo,
  };
  try {
    const callback = callbackUrl(connection.id);
    if (connection.kind === "oidc") {
      const client = await oidcClient(connection);
      const verifier = oidc.randomPKCECodeVerifier();
      const nonce = oidc.randomNonce();
      const state = await issueState(c, { ...transaction, verifier, nonce });
      const url = oidc.buildAuthorizationUrl(client, {
        redirect_uri: callback.href, scope: "openid email profile", response_type: "code",
        state, nonce, code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: "S256",
      });
      return c.redirect(url.href, 302);
    }
    if (connection.kind !== "saml") throw new Error("Unknown provider.");
    const { client, request } = await samlClient(connection, callback.href);
    const state = await issueState(c, { ...transaction, saml: request });
    return c.redirect(await client.getAuthorizeUrlAsync(state, undefined, {}), 302);
  } catch {
    if (hosted && !member) return failedSignIn(c);
    return member ? settingsResult(c, "failure") : c.json({ error: "Unable to start single sign-on." }, 400);
  }
}

ssoRoutes.get("/:id/test", c => start(c, "test"));
ssoRoutes.get("/:id/link", c => start(c, "link"));
ssoRoutes.get("/:id/start", c => start(c, "signin"));

function denied(): never {
  throw new HTTPException(403, { message: "Use a linked account with active membership or a valid invitation." });
}

async function complete(c: RequestContext, flow: SsoTransaction, identity: SsoIdentity) {
  const hosted = isHosted();
  const session = flow.sessionHash ? await browserSession(c) : null;
  if (flow.sessionHash && (!session || session.hash !== flow.sessionHash)) denied();
  const invite = flow.returnTo?.startsWith("/invite/") ? flow.returnTo.slice(8) : null;
  const result = await prisma.$transaction(async tx => {
    // Check changes again *inside* the transaction, after all IdP requests.
    const connection = await tx.ssoConnection.findUnique({
      where: { id: flow.connectionId }, include: { workspace: { select: { name: true } } },
    });
    if (!connection || connection.updatedAt.toISOString() !== flow.version ||
        (!connection.enabled && flow.purpose !== "test") || !domainAllowed(identity.email, connection.domains)) denied();
    if (hosted && (invite || !hostedSsoProvider(connection) || (flow.purpose !== "test" && !connection.lastTestedAt))) denied();
    const { workspaceId } = connection;
    const key = { provider: provider(connection.id), providerAccountId: identity.subjectHash };
    const linked = await tx.account.findUnique({ where: { provider_providerAccountId: key } });
    if (linked && linked.type !== "sso") denied();

    if (flow.purpose === "signin" && !invite && !linked) denied();
    let user = linked
      ? await tx.user.findUnique({ where: { id: linked.userId } })
      : await findAccountByEmail(tx, identity.email);
    if (hosted && (!user?.emailVerified || (!linked && flow.purpose === "signin"))) denied();
    if (user && user.email.toLowerCase() !== identity.email) denied();
    // An invitation from another tenant cannot authorize a login to an
    // existing account. Only that signed-in user can create its first link.
    if (user && !linked && (!session || session.userId !== user.id)) denied();
    if (session && session.userId !== user?.id) denied();
    if (!user) {
      if (!invite || linked || flow.purpose !== "signin") denied();
      user = await tx.user.create({
        data: {
          email: identity.email, emailVerified: new Date(), workspace: connection.workspace.name,
          name: identity.name || identity.email.split("@")[0], password: "",
        },
      });
    }
    const userId = user.id;
    // Interactive sessions currently have account-wide capabilities. Refuse
    // workspace-issued logins as soon as a second workspace is involved.
    if (hosted && flow.purpose !== "test" && await tx.workspaceMember.findFirst({
      where: { userId, workspaceId: { not: workspaceId } }, select: { id: true },
    })) denied();
    if (!linked) {
      // An established subject must match even during an owner test.
      const existing = await tx.account.findFirst({ where: { userId, provider: key.provider, type: "sso" } });
      if (existing) denied();
    }
    if (invite) {
      await acceptInvitation(tx, invite, userId, { workspaceId });
    } else {
      const member = await tx.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId } }, select: { role: true },
      });
      if (!member) denied();
      if (flow.purpose !== "signin" && (!session || session.workspaceId !== workspaceId)) denied();
      if (flow.purpose === "test") {
        if (member.role !== "owner") denied();
        await tx.ssoConnection.update({ where: { id: connection.id }, data: { lastTestedAt: new Date() } });
        return null;
      }
    }
    if (!linked) {
      await tx.account.create({ data: { ...key, userId, type: "sso" } });
    }
    // Only a fresh sign-in with an established link can confirm a later
    // ownership change. Joining through an invitation must never attest it.
    const verifiedSso = flow.purpose === "signin" && !invite && linked
      ? {
        connectionId: connection.id,
        version: hosted ? hostedSsoVersion(connection.updatedAt, linked.id) : connection.updatedAt.toISOString(),
      }
      : undefined;
    if (!hosted && verifiedSso) await applyDirectoryRules(tx, workspaceId, connection.id, userId, identity.groups ?? []);
    return { userId, workspaceId, verifiedSso, version: user.sessionVersion };
  });
  if (!result) return settingsResult(c, "success");
  if (flow.purpose === "link") return settingsResult(c, "linked");
  setSessionCookie(c, await createSessionToken(result.userId, result.workspaceId, result.verifiedSso, result.version));
  return c.redirect(publicUrl(invite ? "/dashboard" : safeReturnTo(flow.returnTo)).href, 302);
}

ssoRoutes.on(["GET", "POST"], "/:id/callback", async (c) => {
  const id = c.req.param("id");
  const saml = c.req.method === "POST" ? await c.req.parseBody() : null;
  const state = saml ? saml.RelayState : c.req.query("state");
  const flow = typeof state === "string" ? await takeState(c, id, state) : null;
  if (!flow?.purpose || flow.connectionId !== id || typeof state !== "string") {
    if (isHosted()) return failedSignIn(c);
    return c.json({ error: "Single sign-on has expired or is invalid." }, 401);
  }
  try {
    const connection = await prisma.ssoConnection.findUnique({ where: { id } });
    if (!connection || connection.updatedAt.toISOString() !== flow.version ||
        (flow.purpose !== "test" && !connection.enabled)) denied();
    if (isHosted() && (saml || !hostedSsoProvider(connection))) denied();
    // Always redeem the code with the registered public URL, irrespective
    // of the reverse proxy's internal scheme, hostname or forwarding headers.
    const callback = callbackUrl(id);
    if (connection.kind === "oidc" && !saml) {
      callback.search = new URL(c.req.url).search;
      return await complete(c, flow, await verifyOidc(connection, flow, callback, state));
    }
    if (connection.kind === "saml" && saml && flow.saml && typeof saml.SAMLResponse === "string") {
      const identity = await verifySaml(connection, callback.href, flow.saml, saml.SAMLResponse);
      if (!flow.sessionHash) return await complete(c, flow, identity);
      // A cross-site SAML POST omits the Lax session cookie. Recheck the
      // original browser session on a fresh, single-use top-level GET.
      const followup = await issueState(c, { ...flow, saml: undefined, validated: identity });
      callback.searchParams.set("state", followup);
      return c.redirect(callback.href, 303);
    }
    if (connection.kind === "saml" && !saml && flow.validated) return await complete(c, flow, flow.validated);
    throw new Error("Unexpected callback.");
  } catch (error) {
    if (flow.purpose !== "signin") return settingsResult(c, "failure");
    if (isHosted()) return failedSignIn(c);
    if (error instanceof HTTPException) throw error;
    return c.json({ error: "Single sign-on could not be verified." }, 401);
  }
});

ssoRoutes.get("/:id/metadata", async (c) => {
  const connection = await prisma.ssoConnection.findFirst({
    where: { id: c.req.param("id"), kind: "saml" }, select: { id: true },
  });
  if (!connection) return c.json({ error: "SAML connection not found." }, 404);
  const callback = callbackUrl(connection.id);
  const xml = generateServiceProviderMetadata({
    callbackUrl: callback.href, issuer: new URL("metadata", callback).href,
    identifierFormat: null, wantAssertionsSigned: true,
  });
  return c.body(xml, 200, { "Content-Type": "application/samlmetadata+xml" });
});
