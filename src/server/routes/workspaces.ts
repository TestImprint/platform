import { Prisma } from "@prisma/client";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { isPermissionOverrides } from "../../lib/permissions";
import { randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import { auditRequestInfo } from "../audit";
import { requireAuth, requireUserSession, type AppEnv } from "../middleware";
import { readJsonObject } from "../validation";
import { createSessionToken, setSessionCookie, verifyInteractiveSession } from "../auth";
import { memberAccess, normalizeWorkspaceRole, requireWorkspacePermission } from "../authorization";
import { acceptInvitation, findAccountByEmail, pendingInvitation } from "../workspace-invitations";

export const workspaceRoutes = new Hono<AppEnv>();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_TTL_DAYS = 14;

// Slug rules for the public dashboard URL: lowercase letters, digits,
// hyphens. Length 3-60 so we don't end up with single-char URLs but
// still allow team-style identifiers like "acme-frontend-qa".
const DASHBOARD_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])?$/;

function slugify(input: string, fallback: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || fallback;
}

async function uniqueWorkspaceSlug(desired: string): Promise<string> {
  let slug = desired;
  let n = 1;
  while (await prisma.workspace.findUnique({ where: { slug } })) {
    n += 1;
    slug = `${desired}-${n}`;
  }
  return slug;
}

const invitationFields = { id: true, email: true, role: true, expiresAt: true, createdAt: true } as const;

function newInvitationLink(invitedById: string) {
  return {
    invitedById,
    token: `qvinv_${randomBytes(20).toString("hex")}`,
    expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
  };
}

async function checkInviteRecipient(tx: Prisma.TransactionClient, workspaceId: string, email: string, status: 400 | 409) {
  const user = await findAccountByEmail(tx, email);
  if (!user) return;
  const member = await tx.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: user.id } },
    select: { id: true },
  });
  if (member) throw new HTTPException(status, { message: "That user is already a member of this workspace" });
}

function isMemberRole(role: unknown): role is "admin" | "editor" | "viewer" {
  return role === "admin" || role === "editor" || role === "viewer";
}

/* ── GET /api/workspaces - list workspaces the user belongs to ── */
workspaceRoutes.get("/", requireAuth, async (c) => {
  const userId = c.get("userId");
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId, ...(c.get("isApiKey") && { workspaceId: c.get("workspaceId") }) },
    include: {
      workspace: {
        select: {
          id: true,
          name: true,
          slug: true,
          ownerId: true,
          createdAt: true,
          _count: { select: { members: true } },
        },
      },
    },
    orderBy: { joinedAt: "asc" },
  });

  return c.json(
    memberships.map((m) => ({
      id: m.workspace.id,
      name: m.workspace.name,
      slug: m.workspace.slug,
      role: normalizeWorkspaceRole(m.role),
      memberCount: m.workspace._count.members,
      createdAt: m.workspace.createdAt,
      isOwner: m.workspace.ownerId === userId,
    })),
  );
});

/* ── POST /api/workspaces - create a new workspace ── */
workspaceRoutes.post("/", requireAuth, requireUserSession, async (c) => {
  const userId = c.get("userId");
  const body = await readJsonObject(c);
  const name = typeof body.name === "string" ? body.name.trim() : "";

  if (!name) return c.json({ error: "Name is required" }, 400);
  if (name.length > 120) return c.json({ error: "Name must be 120 characters or fewer" }, 400);

  const slug = await uniqueWorkspaceSlug(slugify(name, `ws-${randomBytes(4).toString("hex")}`));

  const ws = await prisma.$transaction(async (tx) => {
    const created = await tx.workspace.create({
      data: { name, slug, ownerId: userId },
    });
    await tx.workspaceMember.create({
      data: { workspaceId: created.id, userId, role: "owner" },
    });
    return created;
  });

  return c.json(
    {
      id: ws.id,
      name: ws.name,
      slug: ws.slug,
      role: "owner" as const,
      memberCount: 1,
      createdAt: ws.createdAt,
      isOwner: true,
    },
    201,
  );
});

/* ── PATCH /api/workspaces/:id - rename (owner only) ── */
workspaceRoutes.patch("/:id", requireAuth, requireWorkspacePermission("workspace:manage"), async (c) => {
  const id = c.req.param("id");
  if (id !== c.get("workspaceId")) return c.json({ error: "Workspace not found" }, 404);

  const body = await readJsonObject(c);
  const data: { name?: string } = {};
  if (typeof body.name === "string") {
    const name = body.name.trim();
    if (!name || name.length > 120) {
      return c.json({ error: "Name must be between 1 and 120 characters" }, 400);
    }
    data.name = name;
  }
  if (Object.keys(data).length === 0) {
    return c.json({ error: "No updatable fields provided" }, 400);
  }

  const updated = await prisma.workspace.update({ where: { id }, data });
  return c.json({ id: updated.id, name: updated.name, slug: updated.slug });
});

// Both switching and accepting an invitation issue a full session cookie.
const requireSessionRenewal = createMiddleware<AppEnv>(async (c, next) => {
  const session = await verifyInteractiveSession(c);
  if (!session) throw new HTTPException(403, { message: "Sign in to switch workspaces." });
  c.set("renewalVersion", session.sessionVersion);
  await next();
});

/* ── POST /api/workspaces/switch - re-mint the JWT pinned to a different workspace ── */
workspaceRoutes.post("/switch", requireAuth, requireUserSession, requireSessionRenewal, async (c) => {
  const userId = c.get("userId");
  const body = await readJsonObject(c);
  const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";

  if (!workspaceId) return c.json({ error: "workspaceId is required" }, 400);

  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    include: { workspace: { select: { id: true, name: true, slug: true } } },
  });
  if (!member) return c.json({ error: "You are not a member of that workspace" }, 403);

  const token = await createSessionToken(userId, workspaceId, undefined, c.get("renewalVersion"));
  setSessionCookie(c, token);

  return c.json({
    id: member.workspace.id,
    name: member.workspace.name,
    slug: member.workspace.slug,
    ...memberAccess(member),
  });
});

/* ── GET /api/workspaces/:id/members ── */
workspaceRoutes.get("/:id/members", requireAuth, async (c) => {
  const userId = c.get("userId");
  const id = c.req.param("id");

  if (c.get("isApiKey") && id !== c.get("workspaceId")) return c.json({ error: "Workspace not found" }, 404);
  const me = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: id, userId } },
    select: { role: true },
  });
  if (!me) return c.json({ error: "Workspace not found" }, 404);

  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId: id },
    include: {
      user: { select: { id: true, email: true, name: true, image: true } },
    },
    orderBy: { joinedAt: "asc" },
  });

  return c.json(
    members.map((m) => ({
      id: m.id,
      userId: m.userId,
      email: m.user.email,
      name: m.user.name,
      image: m.user.image,
      ...(me.role === "owner" || m.userId === userId
        ? memberAccess(m)
        : { role: normalizeWorkspaceRole(m.role) }),
      joinedAt: m.joinedAt,
    })),
  );
});

/* ── PATCH /api/workspaces/:id/members/:memberId - role and permission overrides ── */
workspaceRoutes.patch("/:id/members/:memberId", requireAuth, requireWorkspacePermission("members:manage"), async (c) => {
  const workspaceId = c.get("workspaceId");
  if (c.req.param("id") !== workspaceId) return c.json({ error: "Workspace not found" }, 404);
  const memberId = c.req.param("memberId");
  const actorId = c.get("userId");
  const body = await readJsonObject(c);
  const { role, permissionOverrides } = body;
  if (!Object.keys(body).length || Object.keys(body).some(key => key !== "role" && key !== "permissionOverrides")) {
    return c.json({ error: "Provide role, permissionOverrides, or both." }, 400);
  }
  if (role !== undefined && !isMemberRole(role)) {
    return c.json({ error: "role must be admin, editor, or viewer" }, 400);
  }
  if (permissionOverrides !== undefined && !isPermissionOverrides(permissionOverrides)) {
    return c.json({ error: "Use only configurable permission names and true or false values." }, 400);
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (!await tx.workspace.findFirst({ where: { id: workspaceId, ownerId: actorId }, select: { id: true } })) {
      throw new HTTPException(403, { message: "Only the current owner can change member access." });
    }
    const target = await tx.workspaceMember.findFirst({ where: { id: memberId, workspaceId } });
    if (!target) throw new HTTPException(404, { message: "Member not found" });
    if (target.role === "owner" || target.userId === actorId) {
      throw new HTTPException(400, { message: "The workspace owner's access cannot be changed." });
    }

    // A role change must not accidentally carry old grants into a new role.
    const previous = memberAccess(target);
    const reset = role !== undefined && role !== previous.role;
    if (reset) {
      await tx.workspaceOwnershipTransfer.deleteMany({ where: { workspaceId, recipientId: target.userId } });
    }
    const member = await tx.workspaceMember.update({
      where: { id: memberId, workspaceId },
      data: {
        role,
        permissionOverrides: permissionOverrides !== undefined
          ? JSON.stringify(permissionOverrides)
          : reset ? "{}" : undefined,
      },
    });
    const current = memberAccess(member);
    await tx.auditEvent.create({
      data: {
        workspaceId, actorId, action: "member.access.updated", targetType: "workspaceMember", targetId: memberId,
        metadata: JSON.stringify({ userId: member.userId, previous, current }),
        ...auditRequestInfo(c),
      },
    });
    return { id: member.id, userId: member.userId, joinedAt: member.joinedAt, ...current };
  });
  c.set("auditRecorded", true);
  return c.json(updated);
});

/* ── DELETE /api/workspaces/:id/members/:memberId - remove member (owner only) ── */
workspaceRoutes.delete("/:id/members/:memberId", requireAuth, requireWorkspacePermission("members:manage"), async (c) => {
  const userId = c.get("userId");
  const id = c.req.param("id");
  const memberId = c.req.param("memberId");

  if (id !== c.get("workspaceId")) return c.json({ error: "Workspace not found" }, 404);

  const target = await prisma.workspaceMember.findFirst({
    where: { id: memberId, workspaceId: id },
  });
  if (!target) return c.json({ error: "Member not found" }, 404);
  if (target.userId === userId) {
    return c.json({ error: "The owner cannot be removed. Transfer ownership first." }, 400);
  }
  if (target.role === "owner") {
    return c.json({ error: "Cannot remove another owner" }, 400);
  }

  await prisma.$transaction(async tx => {
    const removed = await tx.workspaceMember.deleteMany({
      where: { id: memberId, workspaceId: id, userId: target.userId, role: { not: "owner" }, workspace: { ownerId: userId } },
    });
    if (!removed.count) throw new HTTPException(409, { message: "Membership or ownership changed. Refresh the team." });
    await tx.apiKey.deleteMany({ where: { workspaceId: id, userId: target.userId } });
    if (isHosted()) {
      const providers = await tx.ssoConnection.findMany({ where: { workspaceId: id }, select: { id: true } });
      await tx.account.deleteMany({
        where: { userId: target.userId, type: "sso", provider: { in: providers.map(item => "sso:" + item.id) } },
      });
    }
  });
  return c.body(null, 204);
});

/* ── GET /api/workspaces/:id/invitations - list pending invitations (owner) ── */
workspaceRoutes.get("/:id/invitations", requireAuth, requireWorkspacePermission("members:manage"), async (c) => {
  const id = c.req.param("id");
  if (id !== c.get("workspaceId")) return c.json({ error: "Workspace not found" }, 404);

  const invitations = await prisma.workspaceInvitation.findMany({
    where: { workspaceId: id, acceptedAt: null },
    orderBy: { createdAt: "desc" },
    select: invitationFields,
  });

  c.header("Cache-Control", "private, no-store");
  return c.json(invitations);
});

/* ── POST /api/workspaces/:id/invitations - create invitation (owner) ── */
workspaceRoutes.post("/:id/invitations", requireAuth, requireWorkspacePermission("members:manage"), async (c) => {
  const userId = c.get("userId");
  const id = c.req.param("id");

  if (id !== c.get("workspaceId")) return c.json({ error: "Workspace not found" }, 404);

  const body = await readJsonObject(c);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const role = body.role === undefined ? "editor" : body.role;
  if (!isMemberRole(role)) return c.json({ error: "role must be admin, editor, or viewer" }, 400);
  if (!email || !EMAIL_RE.test(email)) {
    return c.json({ error: "A valid email address is required" }, 400);
  }

  const invitation = await prisma.$transaction(async tx => {
    await checkInviteRecipient(tx, id, email, 400);
    const existing = await tx.workspaceInvitation.findFirst({
      where: { workspaceId: id, email, acceptedAt: null },
      select: { id: true },
    });
    const data = { ...newInvitationLink(userId), role };
    const select = { ...invitationFields, token: true };
    return existing
      ? tx.workspaceInvitation.update({
          where: { id: existing.id, workspaceId: id, acceptedAt: null }, data, select,
        })
      : tx.workspaceInvitation.create({ data: { workspaceId: id, email, ...data }, select });
  });

  c.header("Cache-Control", "private, no-store");
  return c.json(invitation, 201);
});

// Reveal only the requested link. Never include invitation credentials in the list or audit log.
function invitationLink(action: "view" | "regenerate") {
  return async (c: Context<AppEnv>) => {
    c.header("Cache-Control", "private, no-store");
    const { id: workspaceId, invitationId } = c.req.param();
    if (!invitationId || workspaceId !== c.get("workspaceId")) return c.json({ error: "Workspace not found" }, 404);
    const actorId = c.get("userId");
    const invitation = await prisma.$transaction(async tx => {
      const where = { id: invitationId, workspaceId, acceptedAt: null };
      const select = { ...invitationFields, token: true };
      const current = await tx.workspaceInvitation.findFirst({ where, select });
      if (!current) throw new HTTPException(404, { message: "This invitation is no longer pending." });
      if (action === "view" && current.expiresAt.getTime() <= Date.now()) {
        throw new HTTPException(410, { message: "This invitation expired. Regenerate the link to share it again." });
      }
      await checkInviteRecipient(tx, workspaceId, current.email, 409);
      const result = action === "view" ? current : await tx.workspaceInvitation.update({
        where: { ...where, token: current.token },
        data: newInvitationLink(actorId),
        select,
      });
      await tx.auditEvent.create({
        data: {
          workspaceId, actorId, targetType: "workspaceInvitation", targetId: current.id,
          action: action === "view" ? "invitation.link.viewed" : "invitation.link.regenerated",
          ...auditRequestInfo(c),
        },
      });
      return result;
    });
    c.set("auditRecorded", true);
    return c.json(invitation);
  };
}

const manageInviteLinks = [requireAuth, requireUserSession, requireWorkspacePermission("members:manage")] as const;
workspaceRoutes.get("/:id/invitations/:invitationId/link", ...manageInviteLinks, invitationLink("view"));
workspaceRoutes.post("/:id/invitations/:invitationId/regenerate", ...manageInviteLinks, invitationLink("regenerate"));

const batchAddress = z.string().max(254).email();

// Bulk creation is additive. Even an expired invite must be regenerated explicitly.
// Check the current membership and pending list again on submit, in the write transaction.
workspaceRoutes.post("/:id/invitations/bulk", ...manageInviteLinks, async (c) => {
  c.header("Cache-Control", "private, no-store");
  const workspaceId = c.req.param("id");
  if (workspaceId !== c.get("workspaceId")) return c.json({ error: "Workspace not found" }, 404);
  const actorId = c.get("userId");
  const { emails, role = "viewer", preview = false } = await readJsonObject(c);
  if (!isMemberRole(role)) return c.json({ error: "Choose viewer, editor or admin." }, 400);
  if (typeof preview !== "boolean") return c.json({ error: "Preview must be a boolean." }, 400);
  if (!Array.isArray(emails) || !emails.length || emails.length > 100 ||
      emails.some(value => typeof value !== "string" || value.length > 512)) {
    return c.json({ error: "Provide between 1 and 100 email addresses." }, 400);
  }
  const addresses = emails.map((email: string) => email.trim().toLowerCase());
  const candidates = [...new Set(addresses.filter(email => batchAddress.safeParse(email).success))];
  const result = await prisma.$transaction(async tx => {
    const owner = await tx.workspace.findFirst({ where: { id: workspaceId, ownerId: actorId }, select: { id: true } });
    if (!owner) throw new HTTPException(403, { message: "Only the workspace owner can invite members." });
    const unavailable = new Map<string, "pending" | "expired" | "member" | "ambiguous">();
    if (candidates.length) {
      // Legacy addresses may retain mixed case. Never return account details to the caller.
      const accounts = await tx.$queryRaw<{ email: string; memberId: string | null }[]>`
        SELECT u.email, m.id AS memberId
        FROM "User" u LEFT JOIN "WorkspaceMember" m ON u.id = m.userId AND m.workspaceId = ${workspaceId}
        WHERE u.email COLLATE NOCASE IN (${Prisma.join(candidates)})
      `;
      const seen = new Set<string>();
      for (const account of accounts) {
        const email = account.email.toLowerCase();
        if (account.memberId) unavailable.set(email, "member");
        else if (seen.has(email) && !unavailable.has(email)) unavailable.set(email, "ambiguous");
        seen.add(email);
      }
      const outstanding = await tx.workspaceInvitation.findMany({
        where: { workspaceId, acceptedAt: null }, select: { email: true, expiresAt: true },
        orderBy: { expiresAt: "desc" },
      });
      for (const invite of outstanding) {
        const email = invite.email.toLowerCase();
        if (!unavailable.has(email)) unavailable.set(email, invite.expiresAt.getTime() <= Date.now() ? "expired" : "pending");
      }
    }
    const ready = candidates.filter(email => !unavailable.has(email));
    const links = preview ? [] : ready.map(email => ({ workspaceId, email, role, ...newInvitationLink(actorId) }));
    if (links.length) await tx.workspaceInvitation.createMany({ data: links });
    const created = links.length ? await tx.workspaceInvitation.findMany({
      where: { workspaceId, token: { in: links.map(link => link.token) } },
      select: { ...invitationFields, token: true },
    }) : [];
    if (created.length) {
      await tx.auditEvent.createMany({
        data: created.map(invite => ({
          workspaceId, actorId, targetType: "workspaceInvitation", targetId: invite.id,
          action: "invitation.created", metadata: JSON.stringify({ role, bulk: true }), ...auditRequestInfo(c),
        })),
      });
    }
    const byEmail = new Map(created.map(invite => [invite.email, invite]));
    const seen = new Set<string>();
    const rows = addresses.map(email => {
      if (seen.has(email)) return { email, status: "duplicate" };
      seen.add(email);
      if (!candidates.includes(email)) return { email, status: "invalid" };
      if (unavailable.has(email)) return { email, status: unavailable.get(email) };
      if (preview) return { email, status: "ready" };
      return { email, status: "created", invitation: byEmail.get(email) };
    });
    return { role, rows };
  });
  c.set("auditRecorded", true);
  return c.json(result, result.rows.some(row => row.status === "created") ? 201 : 200);
});

/* ── DELETE /api/workspaces/:id/invitations/:invitationId - revoke (owner) ── */
workspaceRoutes.delete("/:id/invitations/:invitationId", requireAuth, requireWorkspacePermission("members:manage"), async (c) => {
  const id = c.req.param("id");
  const invitationId = c.req.param("invitationId");

  if (id !== c.get("workspaceId")) return c.json({ error: "Workspace not found" }, 404);

  const revoked = await prisma.workspaceInvitation.deleteMany({
    where: { id: invitationId, workspaceId: id, acceptedAt: null },
  });
  if (!revoked.count) return c.json({ error: "Invitation not found" }, 404);
  return c.body(null, 204);
});

/* ── GET /api/workspaces/invitations/:token - preview invitation (auth optional) ── */
workspaceRoutes.get("/invitations/:token", async (c) => {
  c.header("Cache-Control", "no-store");
  const invitation = await pendingInvitation(prisma, c.req.param("token"));
  return c.json({
    email: invitation.email,
    role: invitation.role,
    workspace: { name: invitation.workspace.name, slug: invitation.workspace.slug },
    invitedBy: invitation.invitedBy,
    expiresAt: invitation.expiresAt,
  });
});

/* ── POST /api/workspaces/invitations/:token/accept - accept (requires auth) ── */
workspaceRoutes.post("/invitations/:token/accept", requireAuth, requireUserSession, requireSessionRenewal, async (c) => {
  const userId = c.get("userId");
  const token = c.req.param("token");
  const accepted = await prisma.$transaction(tx => acceptInvitation(tx, token, userId));
  setSessionCookie(c, await createSessionToken(userId, accepted.workspace.id, undefined, c.get("renewalVersion")));
  return c.json(accepted);
});

/* ── Public dashboard config ────────────────────────────────────────────────
 *
 * One dashboard config per workspace. We auto-create on first GET so the
 * Settings UI always has something to render — an authorized member
 * toggles `enabled` to publish.
 */

function dashboardPublicShape(d: {
  slug: string;
  enabled: boolean;
  passwordHash: string | null;
  includedSuiteIds: string;
  showFailureDetails: boolean;
  viewCount: number;
  updatedAt: Date;
}) {
  let includedSuiteIds: string[] = [];
  try {
    includedSuiteIds = JSON.parse(d.includedSuiteIds);
  } catch {
    /* default to all-suites */
  }
  return {
    slug: d.slug,
    enabled: d.enabled,
    passwordSet: !!d.passwordHash,
    includedSuiteIds,
    showFailureDetails: d.showFailureDetails,
    viewCount: d.viewCount,
    updatedAt: d.updatedAt,
  };
}

/* ── GET /api/workspaces/dashboard ─ current dashboard config ───────────── */
workspaceRoutes.get("/dashboard", requireAuth, requireWorkspacePermission("integrations:manage"), async (c) => {
  const workspaceId = c.get("workspaceId");

  let dashboard = await prisma.workspaceDashboard.findUnique({
    where: { workspaceId },
  });
  if (!dashboard) {
    // Auto-provision a disabled dashboard with a generated slug derived
    // from the workspace slug + 6 random chars. Lets the Settings page
    // render a sensible default without an explicit "Create" step.
    const ws = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { slug: true },
    });
    const baseSlug = ws?.slug?.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30) || "team";
    const generatedSlug = `${baseSlug}-${randomBytes(3).toString("hex")}`;
    dashboard = await prisma.workspaceDashboard.create({
      data: { workspaceId, slug: generatedSlug },
    });
  }

  return c.json(dashboardPublicShape(dashboard));
});

/* ── PUT /api/workspaces/dashboard ─ update dashboard config ────────────── */
workspaceRoutes.put("/dashboard", requireAuth, requireWorkspacePermission("integrations:manage"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);

  const existing = await prisma.workspaceDashboard.findUnique({
    where: { workspaceId },
  });
  if (!existing) {
    return c.json({ error: "Dashboard not provisioned. GET first." }, 404);
  }

  const data: {
    slug?: string;
    enabled?: boolean;
    passwordHash?: string | null;
    includedSuiteIds?: string;
    showFailureDetails?: boolean;
  } = {};

  if (body.slug !== undefined) {
    if (typeof body.slug !== "string" || !DASHBOARD_SLUG_RE.test(body.slug)) {
      return c.json(
        { error: "Slug must be 3-60 chars, lowercase letters, digits, and hyphens." },
        400,
      );
    }
    if (body.slug !== existing.slug) {
      // Uniqueness conflict — Prisma will throw a P2002, but precheck so
      // we can return a friendlier 409 with the right field name.
      const conflict = await prisma.workspaceDashboard.findUnique({
        where: { slug: body.slug },
      });
      if (conflict) {
        return c.json({ error: "That slug is already in use." }, 409);
      }
      data.slug = body.slug;
    }
  }

  if (typeof body.enabled === "boolean") data.enabled = body.enabled;
  if (typeof body.showFailureDetails === "boolean") {
    data.showFailureDetails = body.showFailureDetails;
  }

  if (Array.isArray(body.includedSuiteIds)) {
    const ids = body.includedSuiteIds.filter(
      (id: unknown): id is string => typeof id === "string",
    );
    // Verify every id belongs to this workspace before persisting.
    if (ids.length > 0) {
      const owned = await prisma.suite.findMany({
        where: { id: { in: ids }, workspaceId },
        select: { id: true },
      });
      const ownedSet = new Set(owned.map((s) => s.id));
      const stranger = ids.find((id: string) => !ownedSet.has(id));
      if (stranger) {
        return c.json({ error: `Suite ${stranger} not in this workspace.` }, 400);
      }
    }
    data.includedSuiteIds = JSON.stringify(ids);
  }

  // Password handling. Three states the client can send:
  //   - omit `password` entirely → leave existing hash unchanged
  //   - send `password: ""` or `password: null` → clear the password
  //   - send a real string → bcrypt + replace
  if (body.password === null || body.password === "") {
    data.passwordHash = null;
  } else if (typeof body.password === "string") {
    if (body.password.length < 4) {
      return c.json({ error: "Password must be at least 4 characters." }, 400);
    }
    data.passwordHash = await bcrypt.hash(body.password, 10);
  }

  if (Object.keys(data).length === 0) {
    return c.json({ error: "No updatable fields supplied" }, 400);
  }

  const updated = await prisma.workspaceDashboard.update({
    where: { workspaceId },
    data,
  });
  return c.json(dashboardPublicShape(updated));
});
