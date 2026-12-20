import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { defaultLayout, lanes, widgets } from "../../lib/team-studio";
import { requireAuth, requireUserSession, type AppEnv } from "../middleware";
import {
  memberAccess,
  requireWorkspacePermission as permit,
} from "../authorization";
import { prisma } from "../db";
import { readJsonWithSchema } from "../validation";
import {
  assertPlanEditable,
  requirePlan,
  validateAssignee,
} from "../release-planning";
import {
  channels,
  destinationKey,
  digest,
  portal,
  score,
  subscription,
} from "../studio/reporting";

export const teamRoutes = new Hono<AppEnv>();
export const briefRoutes = new Hono<AppEnv>();
const id = z.string().trim().min(1).max(128);
const version = z.number().int().nonnegative();
const taskKind = "studio.task";
const dashboard = "studio.dashboard";
const title = z.string().trim().min(1).max(160);
const conflict = () =>
  new HTTPException(409, {
    message: "This item changed. Refresh before trying again.",
  });
const missing = () => new HTTPException(404, { message: "Item not found." });
const openPlan = {
  status: { in: ["draft", "active"] },
  OR: [
    { releaseId: null },
    { release: { status: { in: ["draft", "active"] } } },
  ],
};
const openStatus = { in: ["untested", "retest", "blocked", "failed"] };

teamRoutes.use("*", requireAuth, requireUserSession, async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (
    c.req.method !== "GET" &&
    c.req.header("X-Workspace") !== c.get("workspaceId")
  )
    throw new HTTPException(409, {
      message: "Workspace changed. Reopen this page.",
    });
  await next();
});

teamRoutes.get("/", async (c) => {
  const workspaceId = c.get("workspaceId");
  const [members, cases, plans, releases, runs, tasks, layout] =
    await Promise.all([
      prisma.workspaceMember.findMany({
        where: { workspaceId },
        include: { user: { select: { name: true, email: true } } },
        orderBy: { joinedAt: "asc" },
      }),
      prisma.testCase.findMany({
        where: { workspaceId },
        select: { id: true, title: true },
        orderBy: { title: "asc" },
      }),
      prisma.testPlan.findMany({
        where: { workspaceId, ...openPlan },
        select: {
          id: true,
          name: true,
          cases: {
            where: { status: openStatus },
            select: { assigneeId: true },
          },
        },
      }),
      prisma.release.findMany({
        where: { workspaceId },
        select: { id: true, name: true, status: true },
        orderBy: { updatedAt: "desc" },
      }),
      prisma.run.findMany({
        where: { workspaceId },
        select: { id: true, status: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 12,
      }),
      prisma.labRecord.findMany({
        where: { workspaceId, kind: taskKind },
        orderBy: { updatedAt: "desc" },
      }),
      prisma.labRecord.findFirst({
        where: { workspaceId, kind: dashboard, createdById: c.get("userId") },
      }),
    ]);
  const load = new Map<string, number>();
  for (const plan of plans)
    for (const entry of plan.cases)
      if (entry.assigneeId)
        load.set(entry.assigneeId, (load.get(entry.assigneeId) ?? 0) + 1);
  return c.json({
    cases,
    releases,
    runs,
    members: members.map((m) => ({
      id: m.userId,
      name: m.user.name || m.user.email,
      available: memberAccess(m).permissions.includes("runs:review"),
      load: load.get(m.userId) || 0,
    })),
    plans: plans.map((p) => ({
      id: p.id,
      name: p.name,
      open: p.cases.filter((e) => !e.assigneeId).length,
    })),
    tasks: tasks.map(({ id, name, status, data, version }) => ({
      id,
      name,
      status,
      version,
      data: JSON.parse(data),
    })),
    layout: layout ? JSON.parse(layout.data) : defaultLayout,
    layoutVersion: layout?.version ?? 0,
  });
});

teamRoutes.post("/layout", async (c) => {
  const workspaceId = c.get("workspaceId"),
    createdById = c.get("userId");
  const input = await readJsonWithSchema(
    c,
    z.object({
      version,
      layout: z
        .array(
          z.object({
            name: z.enum(widgets),
            width: z.union([z.literal(1), z.literal(2), z.literal(3)]),
          }),
        )
        .min(1)
        .max(widgets.length)
        .refine(
          (v) => new Set(v.map((w) => w.name)).size === v.length,
          "Each widget can appear once.",
        ),
    }),
  );
  const key = "layout-" + digest(workspaceId + "/" + createdById);
  const data = JSON.stringify(input.layout);
  if (input.version) {
    const updated = await prisma.labRecord.updateMany({
      where: {
        id: key,
        workspaceId,
        createdById,
        version: input.version,
        kind: dashboard,
      },
      data: { data, version: { increment: 1 } },
    });
    if (!updated.count) throw conflict();
  } else
    await prisma.labRecord
      .create({
        data: {
          id: key,
          workspaceId,
          createdById,
          kind: dashboard,
          name: "Dashboard",
          data,
        },
      })
      .catch(() => {
        throw conflict();
      });
  return c.json({ saved: true });
});

const taskInput = z.object({
  id: id.optional(),
  version: version.optional(),
  name: title,
  status: z.enum(lanes),
  data: z.object({
    caseId: id.nullable(),
    assigneeId: id.nullable(),
    due: z.union([z.literal(""), z.string().date()]),
    priority: z.enum(["critical", "high", "medium", "low"]),
  }),
});
teamRoutes.post("/tasks", permit("planning:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const task = await readJsonWithSchema(c, taskInput);
  await validateAssignee(workspaceId, task.data.assigneeId);
  if (
    task.data.caseId &&
    !(await prisma.testCase.count({
      where: { workspaceId, id: task.data.caseId },
    }))
  )
    throw missing();
  const values = {
    name: task.name,
    status: task.status,
    data: JSON.stringify(task.data),
  };
  if (!task.id) {
    const created = await prisma.labRecord.create({
      data: {
        ...values,
        kind: taskKind,
        workspaceId,
        createdById: c.get("userId"),
      },
    });
    return c.json({ id: created.id }, 201);
  }
  if (!task.version) throw conflict();
  const updated = await prisma.labRecord.updateMany({
    where: { id: task.id, workspaceId, kind: taskKind, version: task.version },
    data: { ...values, version: { increment: 1 } },
  });
  if (!updated.count) throw conflict();
  return c.json({ id: task.id });
});

teamRoutes.post("/balance", permit("planning:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const input = await readJsonWithSchema(
    c,
    z.object({
      planId: id,
      people: z.array(id).min(1).max(250),
      revision: z.string().optional(),
    }),
  );
  const result = await prisma.$transaction(async (tx) => {
    const plan = await requirePlan(workspaceId, input.planId, tx);
    assertPlanEditable(plan);
    const members = await tx.workspaceMember.findMany({
      where: { workspaceId, userId: { in: input.people } },
      orderBy: { userId: "asc" },
    });
    if (
      members.length !== input.people.length ||
      members.some((m) => !memberAccess(m).permissions.includes("runs:review"))
    )
      throw conflict();
    const entries = await tx.testPlanCase.findMany({
      where: { testPlan: { workspaceId, ...openPlan }, status: openStatus },
      select: { id: true, testPlanId: true, updatedAt: true, assigneeId: true },
      orderBy: { id: "asc" },
    });
    const people = members.map((m) => ({
      id: m.userId,
      load: entries.filter((e) => e.assigneeId === m.userId).length,
      add: [] as string[],
    }));
    for (const entry of entries)
      if (entry.testPlanId === plan.id && !entry.assigneeId) {
        const next = people.reduce((a, b) =>
          a.load + a.add.length <= b.load + b.add.length ? a : b,
        );
        next.add.push(entry.id);
      }
    const revision = digest(JSON.stringify([plan.id, entries, people]));
    if (input.revision !== undefined) {
      if (revision !== input.revision) throw conflict();
      for (const person of people)
        if (person.add.length) {
          const updated = await tx.testPlanCase.updateMany({
            where: {
              id: { in: person.add },
              testPlanId: plan.id,
              assigneeId: null,
            },
            data: { assigneeId: person.id },
          });
          if (updated.count !== person.add.length) throw conflict();
        }
    }
    return {
      revision,
      people: people.map((p) => ({
        id: p.id,
        load: p.load,
        add: p.add.length,
      })),
    };
  });
  return c.json(result);
});

teamRoutes.get("/score/:id", async (c) => {
  const workspaceId = c.get("workspaceId"),
    parentId = c.req.param("id");
  const summary = await score(workspaceId, parentId);
  const p = c.get("workspacePermissions");
  const manage =
    p.includes("integrations:manage") && p.includes("schedules:manage");
  const kinds = [
    ...(manage ? [subscription] : []),
    ...(p.includes("runs:share") ? [portal] : []),
  ];
  const destinations = manage
    ? await prisma.integration.findMany({
        where: { workspaceId, enabled: true, type: { in: channels } },
        select: { id: true, name: true, type: true },
      })
    : [];
  const items = await prisma.labRecord.findMany({
    where: { workspaceId, parentId, kind: { in: kinds } },
    orderBy: { createdAt: "desc" },
  });
  return c.json({
    ...summary,
    destinations,
    items: items.map(({ id, name, kind, status, expiresAt, data }) => {
      const { days, last } = JSON.parse(data);
      return { id, name, kind, status, expiresAt, data: { days, last } };
    }),
  });
});

teamRoutes.post(
  "/reports",
  permit("integrations:manage", "schedules:manage"),
  async (c) => {
    const workspaceId = c.get("workspaceId");
    const input = await readJsonWithSchema(
      c,
      z.object({
        releaseId: id,
        target: id,
        days: z.union([z.literal(1), z.literal(7)]),
        start: z.string().datetime(),
      }),
    );
    const expiresAt = new Date(input.start);
    if (expiresAt.getTime() <= Date.now())
      throw new HTTPException(400, {
        message: "Choose a future delivery time.",
      });
    const target = await prisma.integration.findFirst({
      where: {
        workspaceId,
        id: input.target,
        enabled: true,
        type: { in: channels },
      },
    });
    if (!target) throw missing();
    if (target.type === "email" && !process.env.RESEND_API_KEY)
      throw new HTTPException(409, {
        message: "Email delivery is not configured on this server.",
      });
    const release = await prisma.release.findFirst({
      where: { workspaceId, id: input.releaseId },
    });
    if (!release) throw missing();
    const job = await prisma.labRecord.create({
      data: {
        workspaceId,
        parentId: release.id,
        kind: subscription,
        status: "scheduled",
        name: target.name,
        createdById: c.get("userId"),
        expiresAt,
        data: JSON.stringify({
          target: target.id,
          pin: destinationKey(target),
          days: input.days,
        }),
      },
    });
    return c.json({ id: job.id }, 201);
  },
);

teamRoutes.post("/share", permit("runs:share"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const input = await readJsonWithSchema(
    c,
    z.object({ releaseId: id, days: z.number().int().min(1).max(30) }),
  );
  const { card } = await score(workspaceId, input.releaseId);
  const token = randomBytes(32).toString("hex");
  const link = await prisma.labRecord.create({
    data: {
      workspaceId,
      kind: portal,
      parentId: input.releaseId,
      name: "Stakeholder snapshot",
      expiresAt: new Date(Date.now() + input.days * 86400000),
      status: "active",
      data: JSON.stringify({ card, hash: digest(token) }),
      createdById: c.get("userId"),
    },
  });
  return c.json({ id: link.id, token }, 201);
});
teamRoutes.post("/revoke", async (c) => {
  const workspaceId = c.get("workspaceId"),
    p = c.get("workspacePermissions");
  const input = await readJsonWithSchema(c, z.object({ id }));
  const kinds = [
    ...(p.includes("runs:share") ? [portal] : []),
    ...(p.includes("schedules:manage") && p.includes("integrations:manage")
      ? [subscription]
      : []),
  ];
  const removed = await prisma.labRecord.deleteMany({
    where: { id: input.id, workspaceId, kind: { in: kinds } },
  });
  if (!removed.count) throw missing();
  return c.json({ ok: true });
});

// Send the opaque secret in the body. URLs, access logs and referrers see no token.
briefRoutes.post("/read", async (c) => {
  c.header("Cache-Control", "private, no-store");
  const input = await readJsonWithSchema(
    c,
    z.object({ id, token: z.string().regex(/^[a-f0-9]{64}$/) }),
  );
  const record = await prisma.labRecord.findFirst({
    where: {
      id: input.id,
      kind: portal,
      status: "active",
      expiresAt: { gt: new Date() },
    },
  });
  if (!record) throw missing();
  const data = JSON.parse(record.data);
  if (data.hash !== digest(input.token)) throw missing();
  return c.json(data.card);
});
