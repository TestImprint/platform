import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { writeAuditEvent } from "../audit";
import { normalizeWorkspaceRole } from "../authorization";
import { hashOpaqueToken } from "../connector-auth";
import { prisma } from "../db";
import type { AppEnv } from "../middleware";
import { readJsonWithSchema } from "../validation";

export const scimRoutes = new Hono<AppEnv>();

const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
const SCIM_LIST_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const SCIM_GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";

const requireScim = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token.startsWith("qvscim_")) {
    return c.json({ schemas: [], detail: "Unauthorized", status: "401" }, 401);
  }
  const connection = await prisma.ssoConnection.findFirst({
    where: { scimTokenHash: hashOpaqueToken(token), enabled: true },
    select: { id: true, workspaceId: true },
  });
  if (!connection) {
    return c.json({ schemas: [], detail: "Unauthorized", status: "401" }, 401);
  }
  c.set("scimWorkspaceId", connection.workspaceId);
  c.set("scimConnectionId", connection.id);
  await next();
});

function scimUser(user: {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
  updatedAt: Date;
}, role: string, active = true) {
  return {
    schemas: [SCIM_USER_SCHEMA],
    id: user.id,
    userName: user.email,
    active,
    displayName: user.name,
    name: { formatted: user.name ?? user.email.split("@")[0] },
    emails: [{ value: user.email, primary: true }],
    roles: [{ value: normalizeWorkspaceRole(role), primary: true }],
    meta: {
      resourceType: "User",
      created: user.createdAt.toISOString(),
      lastModified: user.updatedAt.toISOString(),
      location: `/api/scim/v2/Users/${user.id}`,
    },
  };
}

scimRoutes.get("/ServiceProviderConfig", requireScim, (c) =>
  c.json({
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: 100 },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      { type: "oauthbearertoken", name: "Bearer token", primary: true },
    ],
  }),
);

scimRoutes.get("/Users", requireScim, async (c) => {
  const workspaceId = c.get("scimWorkspaceId");
  const startIndex = Math.max(Number(c.req.query("startIndex")) || 1, 1);
  const count = Math.min(Math.max(Number(c.req.query("count")) || 50, 1), 100);
  const filter = c.req.query("filter") ?? "";
  const emailMatch = /^userName\s+eq\s+"([^"]+)"$/i.exec(filter);
  const where = {
    workspaceId,
    ...(emailMatch ? { user: { email: emailMatch[1].toLowerCase() } } : {}),
  };
  const [memberships, totalResults] = await Promise.all([
    prisma.workspaceMember.findMany({
      where,
      include: { user: true },
      orderBy: { joinedAt: "asc" },
      skip: startIndex - 1,
      take: count,
    }),
    prisma.workspaceMember.count({ where }),
  ]);
  return c.json({
    schemas: [SCIM_LIST_SCHEMA],
    totalResults,
    startIndex,
    itemsPerPage: memberships.length,
    Resources: memberships.map((membership) => scimUser(membership.user, membership.role)),
  });
});

scimRoutes.get("/Users/:id", requireScim, async (c) => {
  const membership = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: {
        workspaceId: c.get("scimWorkspaceId"),
        userId: c.req.param("id"),
      },
    },
    include: { user: true },
  });
  return membership
    ? c.json(scimUser(membership.user, membership.role))
    : c.json({ schemas: [], detail: "User not found", status: "404" }, 404);
});

const createUserSchema = z.object({
  userName: z.string().email(),
  active: z.boolean().default(true),
  displayName: z.string().trim().max(120).nullable().optional(),
  name: z.object({ formatted: z.string().trim().max(120).optional() }).optional(),
  roles: z.array(z.object({ value: z.string() })).optional(),
});

scimRoutes.post("/Users", requireScim, async (c) => {
  const workspaceId = c.get("scimWorkspaceId");
  const body = await readJsonWithSchema(c, createUserSchema);
  const email = body.userName.toLowerCase();
  const requestedRole = normalizeWorkspaceRole(body.roles?.[0]?.value ?? "viewer");
  const role = requestedRole === "owner" ? "admin" : requestedRole;
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!workspace) return c.json({ schemas: [], detail: "Workspace not found", status: "404" }, 404);

  const existing = await prisma.user.findUnique({ where: { email } });
  const user = existing ??
    (await prisma.user.create({
      data: {
        email,
        name: body.displayName ?? body.name?.formatted ?? null,
        password: await bcrypt.hash(randomBytes(32).toString("hex"), 12),
        workspace: workspace.name,
      },
    }));
  const membership = await prisma.$transaction(async (tx) => {
    const where = { workspaceId_userId: { workspaceId, userId: user.id } };
    const current = await tx.workspaceMember.findUnique({ where });
    if (current?.role === "owner") return null;
    if (current && normalizeWorkspaceRole(current.role) === role) return current;
    if (current) await tx.workspaceOwnershipTransfer.deleteMany({ where: { workspaceId, recipientId: user.id } });
    return tx.workspaceMember.upsert({
      where,
      update: { role, permissionOverrides: "{}" },
      create: { workspaceId, userId: user.id, role },
    });
  });
  if (!membership) return c.json({ schemas: [], detail: "The workspace owner cannot be changed", status: "400" }, 400);
  await writeAuditEvent({
    workspaceId,
    actorEmail: `scim:${c.get("scimConnectionId")}`,
    action: "scim.user.provisioned",
    targetType: "user",
    targetId: user.id,
    metadata: { email, role },
  });
  return c.json(scimUser(user, membership.role, body.active), 201);
});

// Deprovisioning may overlap a transfer. Refuse to remove someone who
// became the owner after the SCIM request first looked up the membership.
function deprovision(workspaceId: string, userId: string, memberId: string) {
  return prisma.$transaction(async tx => {
    const removed = await tx.workspaceMember.deleteMany({
      where: { id: memberId, workspaceId, userId, role: { not: "owner" } },
    });
    if (!removed.count) return false;
    await tx.apiKey.deleteMany({ where: { workspaceId, userId } });
    return true;
  });
}

const patchUserSchema = z.object({
  Operations: z.array(
    z.object({
      op: z.string(),
      path: z.string().optional(),
      value: z.unknown().optional(),
    }),
  ),
});

scimRoutes.patch("/Users/:id", requireScim, async (c) => {
  const workspaceId = c.get("scimWorkspaceId");
  const userId = c.req.param("id");
  const body = await readJsonWithSchema(c, patchUserSchema);
  const membership = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    include: { user: true },
  });
  if (!membership) return c.json({ schemas: [], detail: "User not found", status: "404" }, 404);
  if (membership.role === "owner") {
    return c.json({ schemas: [], detail: "The workspace owner cannot be deactivated", status: "400" }, 400);
  }

  let active = true;
  let role = normalizeWorkspaceRole(membership.role);
  let displayName: string | undefined;
  for (const operation of body.Operations) {
    const path = operation.path?.toLowerCase();
    if (path === "active" && operation.value === false) active = false;
    if (path === "active" && operation.value === true) active = true;
    if ((path === "displayname" || path === "name.formatted") && typeof operation.value === "string") {
      displayName = operation.value.slice(0, 120);
    }
    if (path === "roles" && Array.isArray(operation.value)) {
      const candidate = (operation.value[0] as { value?: unknown } | undefined)?.value;
      if (typeof candidate === "string") {
        const normalized = normalizeWorkspaceRole(candidate);
        role = normalized === "owner" ? "admin" : normalized;
      }
    }
  }

  if (!active) {
    if (!await deprovision(workspaceId, userId, membership.id)) {
      return c.json({ schemas: [], detail: "Membership changed", status: "409" }, 409);
    }
  } else {
    if (role !== normalizeWorkspaceRole(membership.role)) {
      const changed = await prisma.$transaction(async tx => {
        const result = await tx.workspaceMember.updateMany({
          where: { id: membership.id, workspaceId, role: membership.role },
          data: { role, permissionOverrides: "{}" },
        });
        if (result.count) await tx.workspaceOwnershipTransfer.deleteMany({ where: { workspaceId, recipientId: userId } });
        return result.count;
      });
      if (!changed) return c.json({ schemas: [], detail: "Membership changed", status: "409" }, 409);
    }
    if (displayName !== undefined) {
      await prisma.user.update({ where: { id: userId }, data: { name: displayName } });
    }
  }
  await writeAuditEvent({
    workspaceId,
    actorEmail: `scim:${c.get("scimConnectionId")}`,
    action: active ? "scim.user.updated" : "scim.user.deprovisioned",
    targetType: "user",
    targetId: userId,
    metadata: { role, active },
  });
  const user = displayName === undefined
    ? membership.user
    : { ...membership.user, name: displayName, updatedAt: new Date() };
  return c.json(scimUser(user, role, active));
});

scimRoutes.delete("/Users/:id", requireScim, async (c) => {
  const workspaceId = c.get("scimWorkspaceId");
  const userId = c.req.param("id");
  const membership = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
  });
  if (!membership) return c.json({ schemas: [], detail: "User not found", status: "404" }, 404);
  if (membership.role === "owner") {
    return c.json({ schemas: [], detail: "The workspace owner cannot be deactivated", status: "400" }, 400);
  }
  if (!await deprovision(workspaceId, userId, membership.id)) {
    return c.json({ schemas: [], detail: "Membership changed", status: "409" }, 409);
  }
  await writeAuditEvent({
    workspaceId,
    actorEmail: `scim:${c.get("scimConnectionId")}`,
    action: "scim.user.deprovisioned",
    targetType: "user",
    targetId: userId,
  });
  return c.body(null, 204);
});

async function scimWorkspaceGroup(workspaceId: string) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    include: {
      members: {
        include: { user: { select: { id: true, email: true } } },
        orderBy: { joinedAt: "asc" },
      },
    },
  });
  if (!workspace) return null;
  return {
    schemas: [SCIM_GROUP_SCHEMA],
    id: workspace.id,
    displayName: workspace.name,
    members: workspace.members.map((membership) => ({
      value: membership.user.id,
      display: membership.user.email,
      $ref: `/api/scim/v2/Users/${membership.user.id}`,
    })),
    meta: {
      resourceType: "Group",
      created: workspace.createdAt.toISOString(),
      lastModified: workspace.updatedAt.toISOString(),
      location: `/api/scim/v2/Groups/${workspace.id}`,
    },
  };
}

scimRoutes.get("/Groups", requireScim, async (c) => {
  const group = await scimWorkspaceGroup(c.get("scimWorkspaceId"));
  return c.json({
    schemas: [SCIM_LIST_SCHEMA],
    totalResults: group ? 1 : 0,
    startIndex: 1,
    itemsPerPage: group ? 1 : 0,
    Resources: group ? [group] : [],
  });
});

scimRoutes.get("/Groups/:id", requireScim, async (c) => {
  if (c.req.param("id") !== c.get("scimWorkspaceId")) {
    return c.json({ schemas: [], detail: "Group not found", status: "404" }, 404);
  }
  const group = await scimWorkspaceGroup(c.get("scimWorkspaceId"));
  return group
    ? c.json(group)
    : c.json({ schemas: [], detail: "Group not found", status: "404" }, 404);
});

scimRoutes.patch("/Groups/:id", requireScim, async (c) => {
  const workspaceId = c.get("scimWorkspaceId");
  if (c.req.param("id") !== workspaceId) {
    return c.json({ schemas: [], detail: "Group not found", status: "404" }, 404);
  }
  const body = await readJsonWithSchema(c, patchUserSchema);
  for (const operation of body.Operations) {
    const op = operation.op.toLowerCase();
    const path = operation.path ?? "members";
    const filteredId = /members\[value\s+eq\s+"([^"]+)"\]/i.exec(path)?.[1];
    const values = Array.isArray(operation.value)
      ? operation.value.flatMap((item) => {
          const value = (item as { value?: unknown })?.value;
          return typeof value === "string" ? [value] : [];
        })
      : filteredId
        ? [filteredId]
        : [];
    if (op === "add") {
      const users = await prisma.user.findMany({ where: { id: { in: values } }, select: { id: true } });
      for (const user of users) {
        await prisma.workspaceMember.upsert({
          where: { workspaceId_userId: { workspaceId, userId: user.id } },
          update: {},
          create: { workspaceId, userId: user.id, role: "viewer" },
        });
      }
    }
    if (op === "remove" && values.length > 0) {
      await prisma.$transaction(async tx => {
        const where = { workspaceId, userId: { in: values }, role: { not: "owner" } };
        const members = await tx.workspaceMember.findMany({ where, select: { userId: true } });
        await tx.apiKey.deleteMany({ where: { workspaceId, userId: { in: members.map(member => member.userId) } } });
        await tx.workspaceMember.deleteMany({ where });
      });
    }
  }
  await writeAuditEvent({
    workspaceId,
    actorEmail: `scim:${c.get("scimConnectionId")}`,
    action: "scim.group.updated",
    targetType: "workspace",
    targetId: workspaceId,
  });
  return c.json(await scimWorkspaceGroup(workspaceId));
});
