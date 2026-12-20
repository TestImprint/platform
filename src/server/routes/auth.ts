import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { provisionUser } from "../signup";
import { isApprovedBetaOwner, isPlatformAdmin } from "../beta-control";
import { googleConfigured } from "./google-auth";
import bcrypt from "bcryptjs";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import {
  consumeHostedCode, hostedPasswordError, invalidCode,
  limitHostedAuth, requestHostedCode, resetHostedPassword,
} from "../hosted-auth";
import {
  createSessionToken,
  createDesktopToken,
  setSessionCookie,
  clearSessionCookie,
  getSessionCookie,
  verifyInteractiveSession,
  verifySessionToken,
} from "../auth";
import { requireAuth, requireUserSession, resolveActiveWorkspace, type AppEnv } from "../middleware";
import { generateOpaqueToken, hashOpaqueToken } from "../connector-auth";
import {
  consumeDesktopHandoff,
  createDesktopHandoff,
  createDesktopPublisher,
  DESKTOP_PUBLISH_SECONDS,
  type DesktopScope,
} from "../desktop-auth";
import { desktopAccess } from "../hosted-recorder";
import { readJsonObject } from "../validation";
import { API_KEY_SCOPES, isSuperAdmin } from "../authorization";
import {
  acceptInvitation, checkPasswordPolicy, findAccountByEmail, invitationToken, pendingInvitation,
} from "../workspace-invitations";

export const authRoutes = new Hono<AppEnv>();

authRoutes.get("/signup-policy", (c) => {
  const hosted = isHosted();
  c.header("Cache-Control", "no-store");
  return c.json({ hosted, policy: hosted ? "invite-only" : "open", bootstrap: false, ...(hosted && googleConfigured() ? { google: true } : {}) });
});
authRoutes.post("/signup-code", (c) => requestHostedCode(c, "signup"));
authRoutes.post("/forgot-password", (c) => requestHostedCode(c, "reset"));
authRoutes.post("/reset-password", resetHostedPassword);

/* ── POST /api/auth/signup ── */
authRoutes.post("/signup", async (c) => {
  const body = await readJsonObject(c);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const hosted = isHosted();
  if (hosted) limitHostedAuth(c, "signup", email);
  const password = typeof body.password === "string" ? body.password : "";
  const invite = Object.hasOwn(body, "inviteToken") ? invitationToken(body.inviteToken) : undefined;
  const localPart = email.split("@")[0];
  const personalName = typeof body.workspace === "string" && body.workspace.trim() ? body.workspace.trim() : localPart;
  if (!email || !password || !personalName) {
    return c.json({ error: "All fields are required." }, 400);
  }
  if (hosted) {
    const error = hostedPasswordError(password);
    if (error) return c.json({ error }, 400);
    if (typeof body.code !== "string" || !/^\d{8}$/.test(body.code)) return c.json({ error: invalidCode }, 400);
  } else if (password.length < 6) {
    return c.json({ error: "Password must be at least 6 characters." }, 400);
  }

  const hashed = await bcrypt.hash(password, 10);
  const created = await prisma.$transaction(async (tx) => {
    if (hosted) {
      if (!await consumeHostedCode(tx, "signup", email, invite ?? "", body.code)) return null;
      // Recheck both admission paths. An invite may have expired or the
      // operator may have removed a beta owner since the email was sent.
      if (!invite && !await isApprovedBetaOwner(email, tx)) return null;
    }
    return provisionUser(tx, email, personalName, hashed, invite);
  });

  if (!created) return c.json({ error: invalidCode }, 400);
  const { user, workspaceId } = created;
  setSessionCookie(c, await createSessionToken(user.id, workspaceId, undefined, user.sessionVersion));
  return c.json({ id: user.id, email: user.email, workspace: user.workspace, workspaceId });
});

/* ── POST /api/auth/signin ── */
authRoutes.post("/signin", async (c) => {
  const body = await readJsonObject(c);
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const hosted = isHosted();
  if (hosted) limitHostedAuth(c, "signin", email);
  const password = typeof body.password === "string" ? body.password : "";
  const invite = Object.hasOwn(body, "inviteToken") ? invitationToken(body.inviteToken) : undefined;

  if (!email || !password) {
    return c.json({ error: "Email and password are required." }, 400);
  }
  const invitation = invite ? await pendingInvitation(prisma, invite, email) : null;
  const user = await findAccountByEmail(prisma, email);
  if (hosted && (!user?.emailVerified || !user.password || Buffer.byteLength(password) > 72)) {
    // Match the password work performed for an existing account.
    await bcrypt.hash(password.slice(0, 72), 10);
    return c.json({ error: "Invalid email or password." }, 401);
  }
  if (!hosted) await checkPasswordPolicy(prisma, email, invitation?.workspaceId, user?.id);
  if (!user?.password || !await bcrypt.compare(password, user.password)) {
    return c.json({ error: "Invalid email or password." }, 401);
  }
  if (hosted) await checkPasswordPolicy(prisma, email, invitation?.workspaceId, user.id);

  let workspaceId: string | undefined;
  let workspace = user.workspace;
  if (invitation) {
    const accepted = await prisma.$transaction(tx => acceptInvitation(tx, invitation.token, user.id));
    workspaceId = accepted.workspace.id;
    workspace = accepted.workspace.name;
  } else {
    const firstMembership = await prisma.workspaceMember.findFirst({
      where: { userId: user.id },
      orderBy: { joinedAt: "asc" },
      select: { workspaceId: true },
    });
    workspaceId = firstMembership?.workspaceId;
  }

  setSessionCookie(c, await createSessionToken(user.id, workspaceId, undefined, user.sessionVersion));
  return c.json({ id: user.id, email: user.email, workspace, workspaceId: workspaceId ?? null });
});

/* ── POST /api/auth/signout ── */
authRoutes.post("/signout", async (c) => {
  clearSessionCookie(c);
  return c.json({ ok: true });
});

/* ── GET /api/auth/me ── */
authRoutes.get("/me", async (c) => {
  const token = getSessionCookie(c);
  if (!token) return c.json(null, 401);

  const session = await verifySessionToken(token);
  if (!session) return c.json(null, 401);

  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, workspace: true, name: true, image: true, compactMode: true },
  });

  if (!user) return c.json(null, 401);

  const active = await resolveActiveWorkspace(user.id, session.workspaceId);
  if (session.sso && active?.workspaceId !== session.workspaceId) return c.json(null, 401);
  const workspace = active && await prisma.workspace.findUnique({
    where: { id: active.workspaceId },
    select: { id: true, name: true, slug: true },
  });
  const activeWorkspace = active && workspace && {
    ...workspace, role: active.role, permissions: active.permissions,
  };
  c.header("Cache-Control", "private, no-store");

  // A teammate may have registered separately from the invitation. The
  // original private link is still required to preview or join the workspace.
  const pending = await prisma.workspaceInvitation.findFirst({
    where: { email: user.email.toLowerCase(), acceptedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  return c.json({
    ...user, activeWorkspace, hasPendingInvitation: !!pending, isSuperAdmin: isSuperAdmin(user.id),
    ...(isHosted() ? { hosted: true } : {}),
    ...(isHosted() && !session.sso && isPlatformAdmin(user.id) ? { platformAdmin: true } : {}),
  });
});

/* ── GET /api/auth/whoami - like /me but works with Bearer API keys (CLI use) ── */
authRoutes.get("/whoami", requireAuth, async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const role = c.get("workspaceRole");

  const [user, workspace] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true },
    }),
    prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, name: true, slug: true },
    }),
  ]);

  if (!user || !workspace) return c.json({ error: "Unauthorized" }, 401);

  return c.json({
    user,
    workspace: { ...workspace, role, permissions: c.get("workspacePermissions") },
    scopes: c.get("apiKeyScopes"),
  });
});

/* ── PATCH /api/auth/me - personal profile and view preference ── */
authRoutes.patch("/me", requireAuth, requireUserSession, async (c) => {
  const userId = c.get("userId");
  const body = await readJsonObject(c);

  const data: { name?: string | null; email?: string; image?: string | null; compactMode?: boolean } = {};

  if (body.compactMode !== undefined) {
    if (typeof body.compactMode !== "boolean") return c.json({ error: "compactMode must be a boolean." }, 400);
    data.compactMode = body.compactMode;
  }

  if (body.name !== undefined) {
    if (body.name === null || body.name === "") {
      data.name = null;
    } else if (typeof body.name === "string") {
      const trimmed = body.name.trim();
      if (trimmed.length > 120) {
        return c.json({ error: "Name must be 120 characters or fewer." }, 400);
      }
      data.name = trimmed || null;
    }
  }

  if (typeof body.email === "string") {
    const trimmed = body.email.trim().toLowerCase();
    if (!trimmed.includes("@")) {
      return c.json({ error: "Enter a valid email address." }, 400);
    }
    if (isHosted()) {
      const account = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
      if (account?.email !== trimmed) {
        return c.json({ error: "Email changes are unavailable during the hosted beta." }, 403);
      }
    }
    const existing = await findAccountByEmail(prisma, trimmed);
    if (existing && existing.id !== userId) {
      return c.json({ error: "That email is already in use." }, 400);
    }
    data.email = trimmed;
  }

  if (body.image !== undefined) {
    if (body.image === null || body.image === "") {
      data.image = null;
    } else if (typeof body.image === "string") {
      // Accept data URLs (base64) up to ~2MB encoded
      if (!body.image.startsWith("data:image/")) {
        return c.json({ error: "Image must be a data URL." }, 400);
      }
      if (body.image.length > 2_700_000) {
        return c.json({ error: "Image is too large. Use one under 2MB." }, 400);
      }
      data.image = body.image;
    }
  }

  if (Object.keys(data).length === 0) {
    return c.json({ error: "No changes to apply." }, 400);
  }

  const updated = await prisma.user.update({
    where: { id: userId },
    data,
    select: { id: true, email: true, workspace: true, name: true, image: true, compactMode: true },
  });

  return c.json(updated);
});

/* ── POST /api/auth/desktop-handoff ── */
authRoutes.post("/desktop-handoff", requireAuth, requireUserSession, async (c) => {
  const workspaceId = c.get("workspaceId");
  let scope: DesktopScope | undefined;
  if (isHosted()) {
    limitHostedAuth(c, "recorder");
    const permissions = c.get("workspacePermissions");
    if (c.req.header("X-Recorder-User") !== c.get("userId")) {
      return c.json({ error: "Account changed. Reopen the suite." }, 409);
    }
    if (!c.req.header("Origin") || c.req.header("Origin") !== process.env.PUBLIC_APP_URL ||
        c.req.header("X-Workspace") !== workspaceId ||
        !permissions.includes("flows:write") || !permissions.includes("suites:write")) {
      return c.json({ error: "Open the recorder from a suite you can edit in your current workspace." }, 403);
    }
    const session = await verifyInteractiveSession(c);
    if (!session || session.sso || session.workspaceId !== workspaceId || session.sessionVersion === undefined) {
      return c.json({ error: "Sign in again with your password or personal Google account." }, 403);
    }
    const { suiteId } = await readJsonObject(c);
    if (typeof suiteId !== "string" || !suiteId) return c.json({ error: "Choose a suite for this recording." }, 400);
    const suite = await prisma.suite.findFirst({ where: { id: suiteId, workspaceId }, select: { id: true } });
    if (!suite) return c.json({ error: "Suite not found." }, 404);
    scope = { suiteId, sessionVersion: session.sessionVersion };
  }
  const code = await createDesktopHandoff(c.get("userId"), workspaceId, scope);
  return c.json({ code, expiresIn: 60 });
});

/* ── POST /api/auth/desktop-exchange ── */
authRoutes.post("/desktop-exchange", async (c) => {
  if (isHosted()) limitHostedAuth(c, "recorder");
  const body = await readJsonObject(c);
  const code = typeof body.code === "string" ? body.code : "";
  if (!/^qvh_[a-f0-9]{48}$/.test(code)) {
    return c.json({ error: "A valid handoff code is required." }, 400);
  }

  const handoff = await consumeDesktopHandoff(code);
  if (!handoff) {
    return c.json({ error: "Handoff code is invalid or expired." }, 401);
  }

  if (isHosted()) {
    if (typeof body.recorderVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(body.recorderVersion) ||
        body.recorderVersion === "0.1.0" || body.recorderVersion.startsWith("0.0.")) {
      return c.json({ error: "Install TestImprint Recorder 0.1.1 or later and reopen the suite." }, 426);
    }
    if (!handoff.scope || !await desktopAccess(handoff) ||
        !await prisma.suite.findFirst({ where: { id: handoff.scope.suiteId, workspaceId: handoff.workspaceId }, select: { id: true } })) {
      return c.json({ error: "Recorder access is no longer available. Reopen the suite." }, 403);
    }
    const token = await createDesktopPublisher(handoff.userId, handoff.workspaceId, handoff.scope);
    return c.json({ token, expiresIn: DESKTOP_PUBLISH_SECONDS });
  }
  if (handoff.scope) return c.json({ error: "Invalid handoff." }, 401);
  const token = await createDesktopToken(handoff.userId, handoff.workspaceId);
  return c.json({ token, expiresIn: 900 });
});

/* ── GET /api/auth/api-keys - list workspace API keys (without secrets) ── */
authRoutes.get("/api-keys", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  if (c.get("workspaceRole") !== "owner") {
    return c.json({ error: "Only workspace owners can manage API keys." }, 403);
  }

  const keys = await prisma.apiKey.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      prefix: true,
      scopes: true,
      lastUsedAt: true,
      createdAt: true,
    },
  });

  return c.json(keys);
});

/* ── POST /api/auth/api-keys - generate a new API key (returns plaintext once) ── */
authRoutes.post("/api-keys", requireAuth, requireUserSession, async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  if (c.get("workspaceRole") !== "owner") {
    return c.json({ error: "Only workspace owners can manage API keys." }, 403);
  }
  const body = await readJsonObject(c);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const requestedScopes = body.scopes === undefined ? ["*"] : body.scopes;

  if (!name) {
    return c.json({ error: "API key name is required." }, 400);
  }
  if (name.length > 60) {
    return c.json({ error: "Name must be 60 characters or fewer." }, 400);
  }
  if (
    !Array.isArray(requestedScopes) ||
    requestedScopes.length === 0 ||
    requestedScopes.some(
      (scope) =>
        scope !== "*" &&
        !API_KEY_SCOPES.includes(scope as (typeof API_KEY_SCOPES)[number]),
    )
  ) {
    return c.json(
      { error: `Scopes must be one or more of: ${API_KEY_SCOPES.join(", ")}.` },
      400,
    );
  }

  const token = generateOpaqueToken("qvk_");
  const tokenHash = hashOpaqueToken(token);
  const prefix = token.slice(0, 12); // qvk_ + first 8 hex chars

  const created = await prisma.$transaction(async tx => {
    // A handoff may have revoked the former owner's keys since authentication.
    if (!await tx.workspace.findFirst({ where: { id: workspaceId, ownerId: userId }, select: { id: true } })) {
      throw new HTTPException(403, { message: "Only workspace owners can manage API keys." });
    }
    return tx.apiKey.create({
      data: { name, tokenHash, prefix, scopes: JSON.stringify([...new Set(requestedScopes)]), userId, workspaceId },
      select: { id: true, name: true, prefix: true, scopes: true, lastUsedAt: true, createdAt: true },
    });
  });

  return c.json({ ...created, token }, 201);
});

/* ── DELETE /api/auth/api-keys/:id - revoke a key ── */
authRoutes.delete("/api-keys/:id", requireAuth, requireUserSession, async (c) => {
  const workspaceId = c.get("workspaceId");
  if (c.get("workspaceRole") !== "owner") {
    return c.json({ error: "Only workspace owners can manage API keys." }, 403);
  }
  const id = c.req.param("id");

  const key = await prisma.apiKey.findFirst({ where: { id, workspaceId } });
  if (!key) return c.json({ error: "API key not found." }, 404);

  await prisma.apiKey.delete({ where: { id } });
  return c.body(null, 204);
});
