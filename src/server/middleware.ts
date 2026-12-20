import { parse as parseCookie } from "cookie";
import { matchedRoutes } from "hono/route";
import { createMiddleware } from "hono/factory";
import { getSessionCookie, type verifyInteractiveSession, verifySessionToken } from "./auth";
import { prisma } from "./db";
import { isHosted } from "./deployment";
import { hashOpaqueToken } from "./connector-auth";
import {
  memberAccess,
  type WorkspacePermission,
  parseApiKeyScopes,
  requiredApiScope,
  type WorkspaceRole,
} from "./authorization";

export type AppEnv = {
  Variables: {
    userId: string;
    workspaceId: string;
    workspaceRole: WorkspaceRole;
    workspacePermissions: readonly WorkspacePermission[];
    ownershipSession?: NonNullable<Awaited<ReturnType<typeof verifyInteractiveSession>>>;
    renewalVersion?: number;
    auditRecorded?: boolean;
    isApiKey: boolean;
    apiKeyScopes: string[];
    desktopSuiteId?: string;
    connectorLocationId: string;
    connectorUserId: string;
    connectorWorkspaceId: string;
    scimWorkspaceId: string;
    scimConnectionId: string;
  };
};

const accessFields = { workspaceId: true, role: true, permissionOverrides: true } as const;

// Sessions fall back to the earliest membership when their pin is stale.
// API keys must always use the exact membership they were issued under.
export async function resolveActiveWorkspace(userId: string, preferredWorkspaceId: string | null) {
  const pinned = preferredWorkspaceId && await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: preferredWorkspaceId, userId } },
    select: accessFields,
  });
  const member = pinned || await prisma.workspaceMember.findFirst({
    where: { userId },
    orderBy: { joinedAt: "asc" },
    select: accessFields,
  });
  return member && { workspaceId: member.workspaceId, ...memberAccess(member) };
}

export async function resolveSocketWorkspace(cookieHeader: string | undefined) {
  const token = cookieHeader && parseCookie(cookieHeader).session;
  const session = token && await verifySessionToken(token);
  if (!session) return null;
  const active = await resolveActiveWorkspace(session.userId, session.workspaceId);
  return session.sso && active?.workspaceId !== session.workspaceId ? null : active;
}

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  // Allow Bearer API keys (opaque tokens with the qvk_ prefix)
  const authHeader = c.req.header("Authorization");
  if (authHeader?.startsWith("Bearer qvk_")) {
    const rawKey = authHeader.slice("Bearer ".length).trim();
    const key = await prisma.apiKey.findUnique({
      where: {
        tokenHash: hashOpaqueToken(rawKey),
        ...(isHosted() ? { user: { emailVerified: { not: null } } } : {}),
      },
      select: { id: true, userId: true, workspaceId: true, scopes: true },
    });
    if (!key) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const membership = await prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: {
          workspaceId: key.workspaceId,
          userId: key.userId,
        },
      },
      select: accessFields,
    });
    if (!membership) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const scopes = parseApiKeyScopes(key.scopes);
    const requiredScope = requiredApiScope(c.req.method, c.req.path);
    if (!scopes.includes("*") && !scopes.includes(requiredScope)) {
      return c.json({ error: `API key is missing the ${requiredScope} scope.` }, 403);
    }
    // Best-effort last-used update - don't block the request on it
    prisma.apiKey
      .update({ where: { id: key.id }, data: { lastUsedAt: new Date() } })
      .catch(() => {});
    c.set("userId", key.userId);
    c.set("workspaceId", key.workspaceId);
    const access = memberAccess(membership);
    c.set("workspaceRole", access.role);
    c.set("workspacePermissions", access.permissions);
    c.set("isApiKey", true);
    c.set("apiKeyScopes", scopes);
    await next();
    return;
  }

  const token = getSessionCookie(c);
  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const session = await verifySessionToken(token);
  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const active = await resolveActiveWorkspace(session.userId, session.workspaceId);
  if (!active) {
    return c.json(
      { error: "No workspace available for this user - contact support." },
      403,
    );
  }

  if (session.sso) {
    if (active.workspaceId !== session.workspaceId) return c.json({ error: "Unauthorized" }, 401);
    // A workspace-managed identity can't issue new credentials, switch tenants,
    // administer the platform, or change its own trust configuration.
    const route = matchedRoutes(c).find(item => item.method === c.req.method)?.path ?? "";
    const read = c.req.method === "GET" || c.req.method === "HEAD";
    if (route.startsWith("/api/auth/api-keys") ||
        (!read && /^\/api\/(?:workspaces|auth|quality\/admin\/sso|locations|hosted)(?:\/|$)/.test(route))) {
      return c.json({ error: "Sign in with your password or personal Google account for this action." }, 403);
    }
  }

  // A different tab may have switched workspaces since a dialog was opened.
  const expectedWorkspace = c.req.header("X-Workspace");
  if (expectedWorkspace && expectedWorkspace !== active.workspaceId) {
    return c.json({ error: "Workspace changed. Reopen this page." }, 409);
  }
  c.set("userId", session.userId);
  c.set("workspaceId", active.workspaceId);
  c.set("workspaceRole", active.role);
  c.set("workspacePermissions", active.permissions);
  c.set("isApiKey", false);
  c.set("apiKeyScopes", ["*"]);
  await next();
});

// A workspace-scoped key cannot mint a user session or change account credentials.
export const requireUserSession = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("isApiKey")) return c.json({ error: "Sign in to perform this action." }, 403);
  await next();
});

export const requireConnector = createMiddleware<AppEnv>(async (c, next) => {
  const authHeader = c.req.header("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return c.json({ error: "Unauthorized connector" }, 401);
  }
  const rawToken = authHeader.slice("Bearer ".length).trim();
  if (!rawToken) return c.json({ error: "Unauthorized connector" }, 401);

  const location = await prisma.privateLocation.findFirst({
    where: {
      connectorTokenHash: hashOpaqueToken(rawToken),
      active: true,
    },
    select: { id: true, userId: true, workspaceId: true },
  });

  if (!location) {
    return c.json({ error: "Unauthorized connector" }, 401);
  }

  c.set("connectorLocationId", location.id);
  c.set("connectorUserId", location.userId);
  c.set("connectorWorkspaceId", location.workspaceId);
  await next();
});
