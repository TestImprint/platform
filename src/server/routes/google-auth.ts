import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import * as oidc from "openid-client";
import { z } from "zod";
import { createSessionToken, setSessionCookie, verifyInteractiveSession } from "../auth";
import { isApprovedBetaOwner } from "../beta-control";
import { hashOpaqueToken } from "../connector-auth";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import { limitHostedAuth } from "../hosted-auth";
import type { AppEnv } from "../middleware";
import { provisionUser } from "../signup";
import { consumeSsoTransaction, createSsoTransaction, SSO_TTL_MS, type SsoTransaction } from "../sso-state";
import { readJsonObject } from "../validation";
import {
  acceptInvitation, checkPasswordPolicy, findAccountByEmail, pendingInvitation,
} from "../workspace-invitations";

export const googleAuthRoutes = new Hono<AppEnv>();
type RequestContext = Context<AppEnv>;
const provider = "google";
const accountType = "oidc";
const issuer = "https://accounts.google.com";
const connectionId = "hosted:google";
const settings = "/dashboard/settings";
const callbackPath = "/api/auth/google/callback";

export function googleConfigured() {
  const origin = process.env.PUBLIC_APP_URL ?? "";
  return isHosted() && !!process.env.TESTIMPRINT_GOOGLE_CLIENT_ID?.trim() &&
    !!process.env.TESTIMPRINT_GOOGLE_CLIENT_SECRET?.trim() &&
    URL.canParse(origin) && new URL(origin).protocol === "https:" && new URL(origin).origin === origin;
}

// This provider is independent of per-workspace SSO. Only Google's endpoints
// receive credentials, and the callback origin never comes from the request.
function googleClient() {
  const client = new oidc.Configuration({
    issuer,
    authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    token_endpoint: "https://oauth2.googleapis.com/token",
    jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
    id_token_signing_alg_values_supported: ["RS256"],
  }, process.env.TESTIMPRINT_GOOGLE_CLIENT_ID!.trim(), process.env.TESTIMPRINT_GOOGLE_CLIENT_SECRET!.trim());
  client.timeout = 8;
  oidc.enableNonRepudiationChecks(client);
  return client;
}

googleAuthRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  if (!googleConfigured()) return c.notFound();
  if (c.req.header("Authorization")) return c.json({ error: "Use a browser session." }, 403);
  await next();
});

function cookieName(state: string) {
  return "__Host-google_" + state;
}

async function start(c: RequestContext, returnTo: string, sessionHash?: string) {
  const verifier = oidc.randomPKCECodeVerifier();
  const nonce = oidc.randomNonce();
  const browser = randomBytes(32).toString("base64url");
  const state = await createSsoTransaction({
    connectionId, purpose: sessionHash ? "link" : "signin", sessionHash, returnTo, verifier, nonce,
  }, connectionId + ":" + browser);
  setCookie(c, cookieName(state), browser, {
    secure: true, httpOnly: true, path: "/", sameSite: "Lax", maxAge: SSO_TTL_MS / 1000,
  });
  return oidc.buildAuthorizationUrl(googleClient(), {
    redirect_uri: process.env.PUBLIC_APP_URL + callbackPath,
    scope: "openid email", response_type: "code", prompt: "select_account",
    nonce, state, code_challenge_method: "S256", code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
  });
}

googleAuthRoutes.get("/start", async c => {
  limitHostedAuth(c, "google");
  const site = c.req.header("Sec-Fetch-Site");
  if (site && site !== "same-origin" && site !== "none") {
    return c.json({ error: "Start Google sign-in from TestImprint." }, 403);
  }
  if (await verifyInteractiveSession(c)) return c.redirect("/dashboard");
  let path = c.req.query("signup") === "1" ? "/signup" : "/signin";
  const invite = c.req.query("invite");
  if (invite !== undefined) {
    if (!/^[\w-]{1,256}$/.test(invite)) return c.json({ error: "Invalid invitation." }, 400);
    await pendingInvitation(prisma, invite);
    path += "?invite=" + invite;
  }
  return c.redirect((await start(c, path)).href);
});

// Only an interactive, local session with an active membership can authorize
// a new sign-in method. Revalidate this proof after Google's redirect.
async function localMember(c: RequestContext) {
  const session = await verifyInteractiveSession(c);
  if (!session?.workspaceId || session.sso) return null;
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: session.workspaceId, userId: session.userId } },
    select: { user: { select: {
      email: true, password: true, accounts: { where: { provider }, select: { id: true } },
    } } },
  });
  if (!member) return null;
  return { ...session, workspaceId: session.workspaceId, ...member.user, linked: member.user.accounts.length > 0 };
}

googleAuthRoutes.get("/status", async c => {
  const member = await localMember(c);
  if (!member) return c.json({ error: "Sign in with your password to link Google." }, 403);
  return c.json({ linked: member.linked, canLink: !!member.password && !member.linked });
});

googleAuthRoutes.post("/link", async c => {
  if (c.req.header("Origin") !== process.env.PUBLIC_APP_URL ||
      !c.req.header("Content-Type")?.startsWith("application/json")) {
    return c.json({ error: "Start linking from TestImprint settings." }, 403);
  }
  const member = await localMember(c);
  if (!member?.password || member.linked) return c.json({ error: "Linking is unavailable." }, 403);
  limitHostedAuth(c, "signin", member.email);
  const { password } = await readJsonObject(c);
  if (typeof password !== "string" || !password || Buffer.byteLength(password) > 72 ||
      !await bcrypt.compare(password, member.password)) {
    return c.json({ error: "Enter your current TestImprint password." }, 403);
  }
  await checkPasswordPolicy(prisma, member.email, undefined, member.userId);
  const url = await start(c, settings, hashOpaqueToken(getCookie(c, "session")!));
  return c.json({ url: url.href });
});

async function verifyGoogle(c: RequestContext, flow: SsoTransaction, state: string) {
  if (!flow.verifier || !flow.nonce) throw new Error("Missing authorization state.");
  const callback = new URL(callbackPath, process.env.PUBLIC_APP_URL);
  callback.search = new URL(c.req.url).search;
  const tokens = await oidc.authorizationCodeGrant(googleClient(), callback, {
    pkceCodeVerifier: flow.verifier, expectedState: state, expectedNonce: flow.nonce, idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (!claims || claims.iss !== issuer || typeof claims.sub !== "string" || !claims.sub.trim() ||
      (claims.azp !== undefined && claims.azp !== process.env.TESTIMPRINT_GOOGLE_CLIENT_ID!.trim()) ||
      claims.email_verified !== true) throw new Error("Invalid Google identity.");
  const email = z.string().max(254).email().parse(claims.email).toLowerCase();
  // A verified third-party email on a consumer Google account can be stale.
  if (!email.endsWith("@gmail.com") && !(typeof claims.hd === "string" && claims.hd.trim())) {
    throw new Error("Google must host the email address.");
  }
  return { email, providerAccountId: hashOpaqueToken(JSON.stringify([issuer, claims.sub])) };
}

type Identity = Awaited<ReturnType<typeof verifyGoogle>>;
type Member = Awaited<ReturnType<typeof localMember>>;

async function complete(tx: Prisma.TransactionClient, identity: Identity, destination: URL, member: Member) {
  const { email, providerAccountId } = identity;
  const account = await tx.account.findUnique({
    where: { provider_providerAccountId: { provider, providerAccountId } },
    select: { user: { select: { id: true, email: true, emailVerified: true, sessionVersion: true } }, type: true },
  });
  const link = (userId: string) => tx.account.create({
    data: { provider, providerAccountId, type: accountType, userId },
  });
  if (member) {
    if (account || member.linked || member.email.toLowerCase() !== email) throw new Error("Cannot link.");
    const user = await tx.user.findFirstOrThrow({
      where: {
        id: member.userId, email: member.email, sessionVersion: member.sessionVersion,
        emailVerified: { not: null }, password: member.password, accounts: { none: { provider } },
        memberships: { some: { workspaceId: member.workspaceId } },
      },
      select: { id: true },
    });
    await checkPasswordPolicy(tx, email, undefined, user.id);
    await link(user.id);
    return null;
  }

  const invite = destination.searchParams.get("invite") ?? undefined;
  if (!account) {
    // Never attach an identity by matching the email of an existing user.
    if (await findAccountByEmail(tx, email)) throw new LinkRequired();
    if (destination.pathname !== "/signup" || (!invite && !await isApprovedBetaOwner(email, tx))) {
      throw new Error("Registration is closed.");
    }
    const created = await provisionUser(tx, email, email.split("@")[0], "", invite);
    await link(created.user.id);
    return created;
  }

  const { user } = account;
  if (account.type !== accountType || !user.emailVerified || user.email.toLowerCase() !== email) {
    throw new Error("Account does not match.");
  }
  await checkPasswordPolicy(tx, email, undefined, user.id);
  const workspaceId = invite
    ? (await acceptInvitation(tx, invite, user.id)).workspace.id
    : (await tx.workspaceMember.findFirstOrThrow({
      where: { userId: user.id }, orderBy: { joinedAt: "asc" }, select: { workspaceId: true },
    })).workspaceId;
  return { user, workspaceId };
}

class LinkRequired extends Error {}

googleAuthRoutes.get("/callback", async c => {
  const state = c.req.query("state") ?? "";
  const name = cookieName(state);
  const browser = /^[\w-]{43}$/.test(state) && getCookie(c, name);
  const flow = browser && await consumeSsoTransaction(state, connectionId + ":" + browser);
  if (!flow || flow.connectionId !== connectionId || !flow.returnTo) return c.redirect("/signin#google-error");
  deleteCookie(c, name, { path: "/", secure: true });
  const destination = new URL(flow.returnTo, process.env.PUBLIC_APP_URL);
  try {
    const identity = await verifyGoogle(c, flow, state);
    let member: Member = null;
    if (flow.purpose === "link") {
      member = await localMember(c);
      if (!member?.password || flow.sessionHash !== hashOpaqueToken(getCookie(c, "session")!)) {
        throw new Error("Session changed.");
      }
    } else if (await verifyInteractiveSession(c)) {
      return c.redirect("/dashboard");
    }
    const result = await prisma.$transaction(tx => complete(tx, identity, destination, member));
    if (!result) return c.redirect(settings + "#google-account");
    const { user, workspaceId } = result;
    setSessionCookie(c, await createSessionToken(user.id, workspaceId, undefined, user.sessionVersion));
    return c.redirect("/dashboard");
  } catch (error) {
    // Never return provider messages, tokens, or identifying claims to the browser.
    if (error instanceof LinkRequired) return c.redirect("/signin" + destination.search + "#google-link");
    return c.redirect(flow.returnTo + "#google-error");
  }
});
