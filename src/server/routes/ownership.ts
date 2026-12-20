import type { Prisma } from "@prisma/client";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { auditRequestInfo } from "../audit";
import { isSuperAdmin } from "../authorization";
import { prisma } from "../db";
import { type AppEnv, requireAuth, requireUserSession } from "../middleware";
import { ownershipAuth, requireOwnershipSession, verifyOwnershipAuth } from "../ownership-auth";
import { readJsonWithSchema } from "../validation";

export const ownershipRoutes = new Hono<AppEnv>();
const team = "/workspaces/:id/ownership";
const administration = "/admin/workspaces";
const ttl = 24 * 60 * 60 * 1000;
const confirmation = z.object({
  confirmation: z.string().min(1, "Type the workspace slug to confirm.").max(120),
  password: z.string().max(1024).optional(),
}).strict();
const request = confirmation.extend({ recipientId: z.string().min(1).max(128) });
const recovery = request.extend({
  ownerId: z.string().min(1).max(128),
  reason: z.string().trim().min(10, "Explain the recovery in at least 10 characters.").max(500),
});
const session = [requireAuth, requireUserSession, requireOwnershipSession] as const;
const protect = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.method === "POST" && !/^application\/json(?:\s*;|$)/i.test(c.req.header("content-type") ?? "")) {
    throw new HTTPException(415, { message: "Send an application/json request." });
  }
  await next();
});
const currentTeam = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.param("id") !== c.get("workspaceId")) throw new HTTPException(404, { message: "Workspace not found." });
  if (c.get("workspaceRole") !== "owner" && c.get("workspaceRole") !== "admin") {
    throw new HTTPException(403, { message: "Only the owner and the designated admin can manage a transfer." });
  }
  await next();
});
const operator = createMiddleware<AppEnv>(async (c, next) => {
  if (!isSuperAdmin(c.get("userId"))) throw new HTTPException(403, { message: "Super admin access required." });
  await next();
});

// Bound expensive password checks per signed-in user across all workspaces.
const attempts = new Map<string, { count: number; until: number }>();
async function reauthenticate(c: Context<AppEnv>, password: unknown, recover = false) {
  const id = c.get("userId");
  const now = Date.now();
  for (const [userId, entry] of attempts) if (entry.until <= now) attempts.delete(userId);
  const entry = attempts.get(id) ?? { count: 0, until: now + 60_000 };
  if (entry.count >= 10) throw new HTTPException(429, { message: "Too many attempts. Try again in a minute." });
  entry.count++;
  attempts.set(id, entry);
  await verifyOwnershipAuth(c, password, recover);
  attempts.delete(id);
}

type Tx = Prisma.TransactionClient;
type Parties = { workspaceId: string; ownerId: string; recipientId: string };
function conflict(): never {
  throw new HTTPException(409, { message: "The owner, admin or transfer has changed. Refresh and try again." });
}

async function checkParties(tx: Tx, { workspaceId, ownerId, recipientId }: Parties, slug: string) {
  const workspace = await tx.workspace.findUnique({
    where: { id: workspaceId },
    select: { slug: true, ownerId: true, members: {
      where: { OR: [{ role: "owner" }, { userId: recipientId }] },
      select: { userId: true, role: true },
    } },
  });
  if (!workspace) throw new HTTPException(404, { message: "Workspace not found." });
  if (workspace.slug !== slug) throw new HTTPException(400, { message: "The workspace slug does not match." });
  if (workspace.ownerId !== ownerId || workspace.members.length !== 2 ||
      !workspace.members.some(m => m.userId === ownerId && m.role === "owner") ||
      !workspace.members.some(m => m.userId === recipientId && m.role === "admin")) conflict();
}

async function audit(tx: Tx, c: Context<AppEnv>, action: string, parties: Parties, details: Record<string, unknown>) {
  const { workspaceId, ownerId, recipientId } = parties;
  await tx.auditEvent.create({
    data: {
      workspaceId, actorId: c.get("userId"), action: "workspace.ownership." + action,
      targetType: "workspace", targetId: workspaceId,
      metadata: JSON.stringify({ ownerId, recipientId, ...details }), ...auditRequestInfo(c),
    },
  });
  c.set("auditRecorded", true);
}

// Check roles inside the same transaction as both membership writes, key
// revocation and audit. Even an operator cannot turn a non-member into an owner.
async function handoff(tx: Tx, c: Context<AppEnv>, parties: Parties, slug: string, reason?: string) {
  const { workspaceId, ownerId, recipientId } = parties;
  await checkParties(tx, parties, slug);
  const pending = await tx.workspaceOwnershipTransfer.findUnique({ where: { workspaceId }, select: { id: true } });
  if (pending) await tx.workspaceOwnershipTransfer.delete({ where: { id: pending.id } });
  const changed = await tx.workspace.updateMany({ where: { id: workspaceId, ownerId }, data: { ownerId: recipientId } });
  if (changed.count !== 1) conflict();
  for (const [userId, role, next] of [[ownerId, "owner", "admin"], [recipientId, "admin", "owner"]]) {
    const updated = await tx.workspaceMember.updateMany({
      where: { workspaceId, userId, role }, data: { role: next, permissionOverrides: "{}" },
    });
    if (updated.count !== 1) conflict();
  }
  const revoked = await tx.apiKey.deleteMany({ where: { workspaceId, userId: { in: [ownerId, recipientId] } } });
  await audit(tx, c, reason ? "recovered" : "transferred", parties, {
    transferId: pending?.id, reason, revokedKeys: revoked.count,
  });
}

const counts = { select: {
  apiKeys: true, ssoConnections: { where: { enabled: true, enforce: true } },
} } as const;
const email = { select: { email: true } } as const;

ownershipRoutes.get(team, ...session, protect, currentTeam, async c => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: c.get("workspaceId") },
    select: {
      ownerId: true, owner: email, _count: counts,
      ownershipTransfer: { include: { recipient: { select: { role: true, user: email } } } },
    },
  });
  if (!workspace) throw new HTTPException(404, { message: "Workspace not found." });
  const row = workspace.ownershipTransfer;
  const pending = row && row.expiresAt > new Date() && row.ownerId === workspace.ownerId &&
    row.recipient.role === "admin" && [row.ownerId, row.recipientId].includes(c.get("userId"))
    ? { id: row.id, expiresAt: row.expiresAt, ownerId: row.ownerId, recipientId: row.recipientId,
        ownerEmail: workspace.owner.email, recipientEmail: row.recipient.user.email }
    : null;
  return c.json({
    pending, auth: await ownershipAuth(c), keyCount: workspace._count.apiKeys,
    ssoEnforced: workspace._count.ssoConnections > 0,
  });
});

ownershipRoutes.post(team, ...session, protect, currentTeam, async c => {
  if (c.get("workspaceRole") !== "owner") throw new HTTPException(403, { message: "Only the owner can start a transfer." });
  const body = await readJsonWithSchema(c, request);
  await reauthenticate(c, body.password);
  const parties = { workspaceId: c.get("workspaceId"), ownerId: c.get("userId"), recipientId: body.recipientId };
  await prisma.$transaction(async tx => {
    await checkParties(tx, parties, body.confirmation);
    const where = { workspaceId: parties.workspaceId };
    const current = await tx.workspaceOwnershipTransfer.findUnique({ where });
    if (current && current.expiresAt > new Date()) {
      throw new HTTPException(409, { message: "Cancel the pending transfer before starting another." });
    }
    if (current) await tx.workspaceOwnershipTransfer.delete({ where });
    const row = await tx.workspaceOwnershipTransfer.create({ data: { ...parties, expiresAt: new Date(Date.now() + ttl) } });
    await audit(tx, c, "requested", parties, { transferId: row.id, expiresAt: row.expiresAt });
  });
  return c.json({ ok: true });
});

ownershipRoutes.post("/workspaces/:id/ownership/:transferId/:action", ...session, protect, currentTeam, async c => {
  const { action, transferId } = c.req.param();
  if (!["cancel", "decline", "accept"].includes(action)) throw new HTTPException(404, { message: "Action not found." });
  const body = action === "accept" ? await readJsonWithSchema(c, confirmation) : null;
  if (body) await reauthenticate(c, body.password);
  const workspaceId = c.get("workspaceId");
  await prisma.$transaction(async tx => {
    const row = await tx.workspaceOwnershipTransfer.findFirst({
      where: { workspaceId, id: transferId },
      include: { workspace: { select: { ownerId: true } }, recipient: { select: { role: true } } },
    });
    if (!row) throw new HTTPException(404, { message: "Transfer no longer pending." });
    if (c.get("userId") !== (action === "cancel" ? row.ownerId : row.recipientId)) {
      throw new HTTPException(403, { message: "This transfer cannot be changed by your account." });
    }
    if (row.expiresAt <= new Date()) throw new HTTPException(410, { message: "This transfer has expired." });
    if (row.workspace.ownerId !== row.ownerId || row.recipient.role !== "admin") conflict();
    if (body) return handoff(tx, c, row, body.confirmation);
    await tx.workspaceOwnershipTransfer.delete({ where: { id: row.id } });
    await audit(tx, c, action === "cancel" ? "cancelled" : "declined", row, { transferId });
  });
  return c.json({ ok: true });
});

ownershipRoutes.get(administration, ...session, protect, operator, async c => {
  await ownershipAuth(c, true);
  const q = c.req.query("q")?.trim() ?? "";
  const page = Number(c.req.query("page") ?? 1);
  const pageSize = 20;
  if (q.length > 120 || !Number.isInteger(page) || page < 1 || page > 1_000_000) {
    throw new HTTPException(400, { message: "Invalid search or page." });
  }
  const where = q ? { OR: [{ name: { contains: q } }, { slug: { contains: q } }] } : {};
  const [total, rows] = await prisma.$transaction([
    prisma.workspace.count({ where }),
    prisma.workspace.findMany({
      where, orderBy: [{ name: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize,
      select: {
        id: true, name: true, slug: true, ownerId: true, owner: email, _count: counts,
        members: { where: { role: "admin", userId: { not: c.get("userId") } },
          select: { userId: true, user: email }, orderBy: { user: { email: "asc" } } },
      },
    }),
  ]);
  const workspaces = rows.map(({ members, owner, _count, ...workspace }) => ({
    ...workspace, ownerEmail: owner.email, keyCount: _count.apiKeys, ssoEnforced: _count.ssoConnections > 0,
    admins: members.map(({ userId, user }) => ({ userId, email: user.email })),
  }));
  return c.json({ workspaces, page, total, pageSize });
});

ownershipRoutes.post("/admin/workspaces/:id/recover-owner", ...session, protect, operator, async c => {
  const body = await readJsonWithSchema(c, recovery);
  if ([body.ownerId, body.recipientId].includes(c.get("userId"))) {
    throw new HTTPException(403, { message: "You cannot use recovery to give or take ownership yourself." });
  }
  await reauthenticate(c, body.password, true);
  const parties = { workspaceId: c.req.param("id"), ownerId: body.ownerId, recipientId: body.recipientId };
  await prisma.$transaction(tx => handoff(tx, c, parties, body.confirmation, body.reason));
  return c.json({ ok: true });
});
