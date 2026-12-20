import bcrypt from "bcryptjs";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { verifyInteractiveSession } from "./auth";
import { prisma } from "./db";
import type { AppEnv } from "./middleware";
import { checkPasswordPolicy } from "./workspace-invitations";

const SSO_WINDOW_SECONDS = 5 * 60;

export const requireOwnershipSession = createMiddleware<AppEnv>(async (c, next) => {
  const session = await verifyInteractiveSession(c);
  const site = c.req.header("Sec-Fetch-Site");
  if (!session || c.get("isApiKey") || session.userId !== c.get("userId") ||
      c.req.header("Authorization")?.startsWith("Bearer ") ||
      (site && site !== "same-origin" && site !== "none")) {
    throw new HTTPException(403, { message: "Sign in through this browser to manage ownership." });
  }
  c.set("ownershipSession", session);
  c.header("Cache-Control", "private, no-store");
  await next();
});

type Credential = { method: "password"; hash: string } | { method: "recent-sso" } | { method: "sign-in-with-sso" };

async function credential(c: Context<AppEnv>, recovery: boolean): Promise<Credential> {
  const session = c.get("ownershipSession");
  if (!session) throw new HTTPException(403, { message: "Browser session required." });
  const { userId, workspaceId, sso } = session;

  // Reissuing a session (e.g. switching workspaces) does not renew this
  // proof. A provider in one workspace cannot vouch for an action in another.
  if (!recovery && sso && workspaceId && workspaceId === c.get("workspaceId")) {
    const age = Math.floor(Date.now() / 1000) - sso.issuedAt;
    if (age >= 0 && age < SSO_WINDOW_SECONDS) {
      const provider = await prisma.ssoConnection.findFirst({
        where: { id: sso.connectionId, workspaceId, enabled: true },
        select: { updatedAt: true },
      });
      if (provider?.updatedAt.toISOString() === sso.version && await prisma.account.findFirst({
        where: { userId, type: "sso", provider: "sso:" + sso.connectionId },
        select: { id: true },
      })) return { method: "recent-sso" };
    }
  }

  const user = await prisma.user.findUnique({
    where: { id: userId }, select: { email: true, password: true },
  });
  if (!user) throw new HTTPException(403, { message: "Sign in again." });
  if (user.password) {
    try {
      await checkPasswordPolicy(prisma, user.email, undefined, userId);
      return { method: "password", hash: user.password };
    } catch (error) {
      if (!(error instanceof HTTPException && error.status === 403)) throw error;
    }
  }
  if (recovery) {
    throw new HTTPException(403, { message: "Recovery requires an account permitted to sign in with a password." });
  }
  return { method: "sign-in-with-sso" };
}

export async function ownershipAuth(c: Context<AppEnv>, recovery = false) {
  return (await credential(c, recovery)).method;
}

export async function verifyOwnershipAuth(c: Context<AppEnv>, password: unknown, recovery = false): Promise<void> {
  const proof = await credential(c, recovery);
  if (proof.method === "recent-sso") return;
  if (proof.method === "sign-in-with-sso") {
    throw new HTTPException(403, { message: "Sign in with this workspace’s SSO and try again within five minutes." });
  }
  if (typeof password !== "string" || !password || !await bcrypt.compare(password, proof.hash)) {
    throw new HTTPException(403, { message: "Enter your current password to confirm this change." });
  }
}
