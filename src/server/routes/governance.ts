import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { blankLimits } from "../../lib/team-studio";
import { requireAuth, requireUserSession, type AppEnv } from "../middleware";
import { requireWorkspacePermission as permit } from "../authorization";
import { prisma } from "../db";
import { readJsonWithSchema } from "../validation";
import { digest } from "../studio/reporting";
import { mappingKind } from "../studio/directory";

export const governanceRoutes = new Hono<AppEnv>();
const limitsKind = "studio.limits",
  projectKind = "studio.project";
const key = z.string().trim().min(1).max(128);
const version = z.number().int().nonnegative();
const role = z.enum(["viewer", "editor", "admin"]);
const conflict = () =>
  new HTTPException(409, {
    message: "Settings or membership changed. Refresh and try again.",
  });
const owner = permit("members:manage");

governanceRoutes.use(
  "*",
  requireAuth,
  requireUserSession,
  permit("operations:manage"),
  async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("X-Workspace") !== c.get("workspaceId")) throw conflict();
    await next();
  },
);

async function save(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  actorId: string,
  kind: string,
  parentId: string | null,
  revision: number,
  value: unknown,
) {
  const id = "policy-" + digest(JSON.stringify([workspaceId, kind, parentId]));
  const data = JSON.stringify(value);
  if (revision) {
    const result = await tx.labRecord.updateMany({
      where: { id, workspaceId, kind, version: revision },
      data: { data, version: { increment: 1 } },
    });
    if (!result.count) throw conflict();
  } else {
    if (await tx.labRecord.findUnique({ where: { id } })) throw conflict();
    await tx.labRecord.create({
      data: {
        id,
        workspaceId,
        kind,
        parentId,
        data,
        name: kind,
        createdById: actorId,
      },
    });
  }
  await tx.auditEvent.create({
    data: {
      workspaceId,
      actorId,
      action: kind + ".updated",
      targetType: "policy",
      targetId: parentId ?? id,
    },
  });
}

governanceRoutes.get("/", async (c) => {
  const workspaceId = c.get("workspaceId"),
    userId = c.get("userId"),
    isOwner = c.get("workspaceRole") === "owner";
  const [cases, stats, expiring, config, members, connections] =
    await Promise.all([
      prisma.testCase.count({ where: { workspaceId } }),
      prisma.artifact.aggregate({
        where: { workspaceId },
        _sum: { byteSize: true },
        _count: true,
      }),
      prisma.artifact.count({
        where: { workspaceId, expiresAt: { not: null } },
      }),
      prisma.labRecord.findMany({
        where: {
          workspaceId,
          kind: {
            in: isOwner ? [limitsKind, projectKind, mappingKind] : [limitsKind],
          },
        },
      }),
      isOwner
        ? prisma.workspaceMember.findMany({
            where: { workspaceId, userId: { not: userId } },
            include: { user: { select: { name: true, email: true } } },
          })
        : [],
      isOwner
        ? prisma.ssoConnection.findMany({
            where: { workspaceId },
            select: { id: true, name: true, kind: true },
          })
        : [],
    ]);
  const policy = config.find((p) => p.kind === limitsKind);
  const ids = config.flatMap((p) =>
    p.kind === projectKind && p.parentId ? [p.parentId] : [],
  );
  const projects = ids.length
    ? await prisma.workspace.findMany({
        where: { id: { in: ids }, members: { some: { userId } } },
        select: { id: true, name: true, _count: { select: { members: true } } },
      })
    : [];
  return c.json({
    limits: policy ? JSON.parse(policy.data) : blankLimits,
    version: policy?.version ?? 0,
    usage: {
      cases,
      bytes: stats._sum.byteSize ?? 0,
      artifacts: stats._count,
      expiring,
    },
    members: members.map((m) => ({
      id: m.userId,
      name: m.user.name || m.user.email,
    })),
    projects: projects.map((p) => ({
      id: p.id,
      name: p.name,
      people: p._count.members,
    })),
    connections: connections.map((conn) => {
      const rules = config.find(
        (p) => p.kind === mappingKind && p.parentId === conn.id,
      );
      return {
        ...conn,
        rules: rules ? JSON.parse(rules.data) : [],
        version: rules?.version ?? 0,
      };
    }),
  });
});

governanceRoutes.post("/limits", async (c) => {
  const { version: revision, ...limits } = await readJsonWithSchema(
    c,
    z.object({
      version,
      cases: version.max(10000000),
      storageMiB: version.max(10000000),
      days: version.max(3650),
    }),
  );
  await prisma.$transaction((tx) =>
    save(
      tx,
      c.get("workspaceId"),
      c.get("userId"),
      limitsKind,
      null,
      revision,
      limits,
    ),
  );
  return c.json({ ok: true });
});

governanceRoutes.post("/directory", owner, async (c) => {
  const workspaceId = c.get("workspaceId"),
    actorId = c.get("userId");
  const input = await readJsonWithSchema(
    c,
    z.object({
      version,
      connectionId: key,
      rules: z
        .array(z.object({ group: z.string().trim().min(1).max(256), role }))
        .max(100)
        .refine(
          (r) => new Set(r.map((x) => x.group)).size === r.length,
          "Each group can appear once.",
        ),
    }),
  );
  await prisma.$transaction(async (tx) => {
    if (
      !(await tx.ssoConnection.count({
        where: {
          id: input.connectionId,
          workspaceId,
          workspace: { ownerId: actorId },
        },
      }))
    )
      throw conflict();
    await save(
      tx,
      workspaceId,
      actorId,
      mappingKind,
      input.connectionId,
      input.version,
      input.rules,
    );
  });
  return c.json({ ok: true });
});

governanceRoutes.post("/projects", owner, async (c) => {
  const workspaceId = c.get("workspaceId"),
    actorId = c.get("userId");
  const input = await readJsonWithSchema(
    c,
    z.object({
      name: z.string().trim().min(1).max(120),
      members: z.array(z.object({ userId: key, role })).max(500),
    }),
  );
  const created = await prisma.$transaction(async (tx) => {
    const ids = input.members.map((m) => m.userId);
    if (
      ids.includes(actorId) ||
      !(await tx.workspace.count({
        where: { id: workspaceId, ownerId: actorId },
      })) ||
      (await tx.workspaceMember.count({
        where: { workspaceId, userId: { in: ids } },
      })) !== ids.length
    )
      throw conflict();
    const project = await tx.workspace.create({
      data: {
        name: input.name,
        ownerId: actorId,
        slug: "project-" + randomUUID(),
        members: {
          create: [{ userId: actorId, role: "owner" }, ...input.members],
        },
      },
    });
    await tx.labRecord.create({
      data: {
        workspaceId,
        kind: projectKind,
        name: project.name,
        parentId: project.id,
        createdById: actorId,
      },
    });
    await tx.auditEvent.create({
      data: {
        workspaceId,
        actorId,
        action: "project.created",
        targetType: "workspace",
        targetId: project.id,
      },
    });
    await tx.auditEvent.create({
      data: {
        workspaceId: project.id,
        actorId,
        action: "project.initialized",
        targetType: "workspace",
        targetId: project.id,
        metadata: JSON.stringify(input.members),
      },
    });
    return project.id;
  });
  return c.json({ id: created }, 201);
});

governanceRoutes.get("/audit", async (c) => {
  const workspaceId = c.get("workspaceId");
  const field = (name: string) =>
    c.req.query(name)?.trim().slice(0, 120) || undefined;
  const action = field("action"),
    actor = field("actor"),
    type = field("type"),
    before = field("before");
  const cursor = before
    ? await prisma.auditEvent.findFirst({
        where: { workspaceId, id: before },
        select: { id: true, createdAt: true },
      })
    : null;
  if (before && !cursor) throw conflict();
  const rows = await prisma.auditEvent.findMany({
    where: {
      workspaceId,
      action: action ? { contains: action } : undefined,
      targetType: type ? { contains: type } : undefined,
      OR: actor
        ? [
            { actorEmail: { contains: actor } },
            { actorId: { contains: actor } },
          ]
        : undefined,
      AND: cursor
        ? [
            {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            },
          ]
        : undefined,
    },
    select: {
      id: true,
      createdAt: true,
      actorId: true,
      actorEmail: true,
      action: true,
      targetType: true,
      targetId: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 101,
  });
  return c.json({ rows: rows.slice(0, 100), more: rows.length > 100 });
});
