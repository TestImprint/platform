import * as jose from "jose";
import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { getAuthSecret } from "./config";
import { isHosted } from "./deployment";
import { validHostedSsoSession } from "./sso-hosted";
import { prisma } from "./db";

const COOKIE_NAME = "session";
const secret = () => new TextEncoder().encode(getAuthSecret());

export async function createSessionToken(
  userId: string,
  workspaceId?: string,
  verifiedSso?: { connectionId: string; version: string },
  sessionVersion?: number,
): Promise<string> {
  const version = isHosted()
    ? sessionVersion ?? (await prisma.user.findUniqueOrThrow({
      where: { id: userId }, select: { sessionVersion: true },
    })).sessionVersion
    : undefined;
  const builder = new jose.SignJWT({
    sub: userId, wsid: workspaceId, sv: version,
    ssoId: verifiedSso?.connectionId, ssoVersion: verifiedSso?.version,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d");
  return builder.sign(secret());
}

export async function createDesktopToken(
  userId: string,
  workspaceId: string,
): Promise<string> {
  return new jose.SignJWT({ sub: userId, wsid: workspaceId, purpose: "desktop" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(secret());
}

async function verifyClaims(token: string) {
  let payload: jose.JWTPayload;
  try {
    payload = (await jose.jwtVerify(token, secret(), { algorithms: ["HS256"] })).payload;
  } catch {
    return null;
  }
  if (isHosted()) {
    if (!payload.sub || typeof payload.sv !== "number") return null;
    const user = await prisma.user.findUnique({
      where: { id: payload.sub }, select: { sessionVersion: true, emailVerified: true },
    });
    if (!user?.emailVerified || user.sessionVersion !== payload.sv) return null;
    if (payload.ssoId !== undefined &&
        !await validHostedSsoSession(payload.sub, payload.wsid, payload.ssoId, payload.ssoVersion)) return null;
  }
  return payload;
}

export async function verifySessionToken(
  token: string,
): Promise<{ userId: string; workspaceId: string | null; sso?: true } | null> {
  const claims = await verifyClaims(token);
  if (!claims?.sub) return null;
  return {
    userId: claims.sub, workspaceId: typeof claims.wsid === "string" ? claims.wsid : null,
    ...(isHosted() && claims.ssoId !== undefined ? { sso: true as const } : {}),
  };
}

// Purpose-limited credentials (desktop recorder) must never become a
// full session by switching workspaces or authorize ownership changes.
export async function verifyInteractiveSession(c: Context) {
  const token = getSessionCookie(c);
  const claims = token && await verifyClaims(token);
  if (!claims || !claims.sub || claims.purpose !== undefined) return null;
  return {
    userId: claims.sub,
    sessionVersion: typeof claims.sv === "number" ? claims.sv : undefined,
    workspaceId: typeof claims.wsid === "string" ? claims.wsid : null,
    sso: typeof claims.ssoId === "string" && typeof claims.ssoVersion === "string" && claims.iat
      ? { connectionId: claims.ssoId, version: claims.ssoVersion, issuedAt: claims.iat }
      : null,
  };
}

export function setSessionCookie(c: Context, token: string) {
  setCookie(c, COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  });
}

export function clearSessionCookie(c: Context) {
  deleteCookie(c, COOKIE_NAME, { path: "/" });
}

export function getSessionCookie(c: Context): string | undefined {
  const authHeader = c.req.header("Authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.substring(7);
  }
  return getCookie(c, COOKIE_NAME);
}
