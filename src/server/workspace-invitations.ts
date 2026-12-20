import type { Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { normalizeWorkspaceRole } from "./authorization";

// Old accounts may have mixed-case addresses. SQLite's regular unique lookup
// is case-sensitive. Prefer exact matches for pre-existing accounts.
export async function findAccountByEmail(db: Prisma.TransactionClient, email: string) {
  const exact = await db.user.findUnique({ where: { email } });
  if (exact) return exact;
  const matches = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM "User" WHERE email = ${email} COLLATE NOCASE LIMIT 2
  `;
  if (matches.length > 1) {
    throw new HTTPException(409, { message: "Use the exact email address of your existing account." });
  }
  return matches.length ? db.user.findUnique({ where: { id: matches[0].id } }) : null;
}

// Presence is significant: invalid supplied tokens must never fall through to
// ordinary personal-workspace signup or a successful unscoped sign-in.
export function invitationToken(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 256 || /[\s/?#]/.test(value)) {
    throw new HTTPException(400, { message: "Invalid invitation token." });
  }
  return value;
}

export async function pendingInvitation(
  db: Prisma.TransactionClient,
  token: string,
  email?: string,
  workspaceId?: string,
) {
  const invitation = await db.workspaceInvitation.findUnique({
    where: { token: invitationToken(token) },
    include: {
      workspace: { select: { id: true, name: true, slug: true } },
      invitedBy: { select: { email: true, name: true } },
    },
  });
  if (!invitation) throw new HTTPException(404, { message: "Invitation not found" });
  if (invitation.acceptedAt) throw new HTTPException(410, { message: "This invitation has already been used" });
  if (invitation.expiresAt.getTime() <= Date.now()) {
    throw new HTTPException(410, { message: "This invitation has expired" });
  }
  if (email !== undefined && invitation.email.toLowerCase() !== email.trim().toLowerCase()) {
    throw new HTTPException(403, { message: "Sign in with the email address this invitation was sent to." });
  }
  if (workspaceId !== undefined && invitation.workspaceId !== workspaceId) {
    throw new HTTPException(403, { message: "This invitation belongs to a different workspace." });
  }
  return invitation;
}

export async function checkPasswordPolicy(db: Prisma.TransactionClient, email: string, workspaceId?: string, userId?: string) {
  // A personal workspace owner can configure a provider. A domain match alone
  // must never redirect someone else's password login to that provider.
  let linkedIds: string[] | undefined;
  if (!workspaceId) {
    if (!userId) return;
    const accounts = await db.account.findMany({
      where: { userId, type: "sso", provider: { startsWith: "sso:" } },
      select: { provider: true },
    });
    linkedIds = accounts.map(({ provider }) => provider.slice(4));
    if (!linkedIds.length) return;
  }
  const connections = await db.ssoConnection.findMany({
    where: {
      enabled: true, enforce: true, workspaceId,
      ...(linkedIds ? {
        id: { in: linkedIds },
        workspace: { members: { some: { userId, role: { not: "owner" } } } },
      } : {}),
    },
    select: { id: true, domains: true },
  });
  const domain = email.toLowerCase().split("@").at(-1);
  const enforced = connections.find(connection => {
    try {
      const domains = JSON.parse(connection.domains) as string[];
      return domains.length === 0 || domains.some(item => item.toLowerCase() === domain);
    } catch { return false; }
  });
  if (enforced) {
    throw new HTTPException(403, {
      res: Response.json({
        error: "This workspace requires single sign-on.",
        ssoRequired: true,
        ssoStartUrl: `/api/auth/sso/${enforced.id}/start`,
      }, { status: 403 }),
    });
  }
}

/** Call inside the same transaction as any account creation or verification. */
export async function acceptInvitation(
  tx: Prisma.TransactionClient,
  token: string,
  userId: string,
  verifiedSso?: { workspaceId: string },
) {
  // A session may predate the invitation or a change of address or SSO policy.
  // Recheck the stored account and policy at the point of acceptance.
  const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user) throw new HTTPException(401, { message: "Unauthorized" });
  const invite = await pendingInvitation(tx, token, user.email, verifiedSso?.workspaceId);
  if (!verifiedSso) await checkPasswordPolicy(tx, user.email, invite.workspaceId);
  const now = new Date();
  const claim = await tx.workspaceInvitation.updateMany({
    where: { id: invite.id, token, acceptedAt: null, expiresAt: { gt: now } },
    data: { acceptedAt: now },
  });
  if (!claim.count) throw new HTTPException(410, { message: "This invitation is no longer available." });

  const membership = await tx.workspaceMember.upsert({
    where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId } },
    update: {},
    create: {
      workspaceId: invite.workspaceId,
      userId,
      role: normalizeWorkspaceRole(invite.role),
      invitedById: invite.invitedById,
    },
    select: { role: true },
  });
  return { workspace: invite.workspace, role: normalizeWorkspaceRole(membership.role) };
}
