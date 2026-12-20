import { Hono } from "hono";
import { z } from "zod";
import { requireWorkspacePermission, type WorkspacePermission } from "../authorization";
import { getFields, kinds, loadCases } from "../case-library/store";
import { notificationLabel, failureSummary } from "../events/redact";
import { prisma } from "../db";
import { requireAuth, requireUserSession, type AppEnv } from "../middleware";
import { TEAM_KINDS } from "../team-lab";
import { readJsonWithSchema } from "../validation";

export const navbarRoutes = new Hono<AppEnv>();

navbarRoutes.use("*", requireAuth, requireUserSession, requireWorkspacePermission("read"), async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  const pinned = c.req.header("X-Workspace");
  if (pinned !== undefined && pinned !== c.get("workspaceId")) {
    return c.json({ error: "Workspace changed. Refresh this page." }, 409);
  }
  await next();
});

const reference = z.strictObject({
  kind: z.enum(["flows", "suites", "runs", "test-cases", "test-plans", "releases", "views"]),
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/),
});
type Reference = z.infer<typeof reference>;
type Resource = Reference & { title: string; label: string };

async function resources(workspaceId: string, userId: string, refs: Reference[]) {
  // Group by kind so a list of favorites needs at most one lookup per resource type.
  const found = new Map<string, Resource>();
  await Promise.all([...new Set(refs.map(r => r.kind))].map(async kind => {
    const where = { workspaceId, id: { in: refs.filter(r => r.kind === kind).map(r => r.id) } };
    const add = (id: string, title: string, label = title) => {
      found.set(kind + ":" + id, { kind, id, title: title.slice(0, 240), label: label.slice(0, 240) });
    };
    const select = { id: true, name: true } as const;
    if (kind === "test-cases") {
      const cases = await prisma.testCase.findMany({ where, select: { id: true, title: true, externalId: true } });
      for (const row of cases) {
        const code = /^qase:([A-Z]{2,10}):([1-9]\d*)$/i.exec(row.externalId ?? "");
        add(row.id, row.title, code ? code[1] + "-" + code[2] : row.title);
      }
    } else if (kind === "runs") {
      const runs = await prisma.run.findMany({
        where: { ...where, flow: { workspaceId } }, select: { id: true, flow: { select: { name: true } } },
      });
      for (const run of runs) add(run.id, run.flow.name + " · " + run.id.slice(-8));
    } else {
      const query = { where, select };
      const names = await ({
        flows: () => prisma.flow.findMany(query),
        suites: () => prisma.suite.findMany(query),
        releases: () => prisma.release.findMany(query),
        "test-plans": () => prisma.testPlan.findMany(query),
        views: () => prisma.labRecord.findMany({
          where: { ...where, kind: kinds.view, OR: [{ createdById: userId }, { status: "shared" }] }, select,
        }),
      })[kind]();
      for (const item of names) add(item.id, item.name);
    }
  }));
  return refs.flatMap(ref => found.get(ref.kind + ":" + ref.id) ?? []);
}

navbarRoutes.get("/resource", async c => {
  const parsed = reference.safeParse(c.req.query());
  if (!parsed.success) return c.json({ error: "Invalid resource reference." }, 400);
  const [item] = await resources(c.get("workspaceId"), c.get("userId"), [parsed.data]);
  if (!item) return c.json({ error: "Resource not found." }, 404);
  return c.json({ title: item.title, label: item.label });
});

navbarRoutes.post("/resources", async c => {
  const body = await readJsonWithSchema(c, z.strictObject({ items: z.array(reference).max(30) }));
  return c.json({ items: await resources(c.get("workspaceId"), c.get("userId"), body.items) });
});

const runLink = (id: string) => "/dashboard/runs/" + encodeURIComponent(id);
const caseLink = (id: string) => "/dashboard/test-cases/" + encodeURIComponent(id);

async function activeRuns(workspaceId: string) {
  // Count and preview both states in the same snapshot. Use the frozen plan for
  // progress, including setup steps. Never return the definition or target URL.
  const rows = await prisma.$queryRaw<Array<{
    id: string; status: "running" | "pending"; title: string; createdAt: Date;
    amount: bigint; total: bigint;
  }>>`
    WITH ranked AS (
      SELECT r.id, r.status, r.createdAt,
             count(*) OVER (PARTITION BY r.status) AS amount,
             row_number() OVER (PARTITION BY r.status ORDER BY r.createdAt, r.id) AS position
      FROM "Run" r JOIN "Flow" f ON f.id = r.flowId AND f.workspaceId = r.workspaceId
      WHERE r.workspaceId = ${workspaceId} AND r.status IN ('pending', 'running')
        AND r.qualityFinalizedAt IS NULL
    )
    SELECT ranked.id, ranked.status, ranked.createdAt, ranked.amount, f.name AS title,
           coalesce(CASE WHEN json_valid(r.executionDefinition)
                         THEN json_array_length(r.executionDefinition, '$.steps') END, f.stepCount) AS total
    FROM ranked JOIN "Run" r ON r.id = ranked.id JOIN "Flow" f ON f.id = r.flowId
    WHERE ranked.position <= 6
    ORDER BY ranked.status DESC, ranked.position
  `;
  const runningIds = rows.filter(r => r.status === "running").map(r => r.id);
  const progress = runningIds.length ? await prisma.stepResult.groupBy({
    by: ["runId"], where: { runId: { in: runningIds }, status: { not: "pending" } }, _count: { _all: true },
  }) : [];
  return {
    running: Number(rows.find(r => r.status === "running")?.amount ?? 0),
    queued: Number(rows.find(r => r.status === "pending")?.amount ?? 0),
    runs: rows.map(row => ({
      id: row.id, title: notificationLabel(row.title).slice(0, 240), href: runLink(row.id), createdAt: row.createdAt,
      status: row.status === "pending" ? "queued" : "running", total: Number(row.total),
      completed: progress.find(p => p.runId === row.id)?._count._all ?? 0,
    })),
  };
}

type Notification = {
  id: string; kind: "security" | "failure" | "mention" | "assignment" | "approval";
  title: string; detail: string; href: string; createdAt: Date;
};
const limit = 5;
const newest = (a: Notification, b: Notification) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id);
const recent = (items: Notification[]) => items.sort(newest).slice(0, limit);

async function failedReports(workspaceId: string): Promise<Notification[]> {
  const rows = await prisma.labRecord.findMany({
    where: { workspaceId, kind: "security-report", status: "failed", createdAt: { gte: new Date(Date.now() - 7 * 86400000) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit,
    select: { id: true, name: true, createdAt: true },
  });
  return rows.map(row => ({
    kind: "security", id: "security:" + row.id, title: row.name, detail: "Security report failed its threshold",
    href: "/dashboard/security?report=" + encodeURIComponent(row.id), createdAt: row.createdAt,
  }));
}

async function recentFailures(workspaceId: string): Promise<Notification[]> {
  const since = new Date(Date.now() - 7 * 86400000);
  const rows = await prisma.run.findMany({
    where: {
      workspaceId, flow: { workspaceId }, status: { in: ["failed", "error"] },
      OR: [{ finishedAt: { gte: since } }, { finishedAt: null, createdAt: { gte: since } }],
    },
    select: { id: true, createdAt: true, finishedAt: true, status: true, flow: { select: { name: true } } },
    orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }, { id: "asc" }], take: limit,
  });
  return rows.map(row => ({
    kind: "failure", id: "failure:" + row.id, href: runLink(row.id), title: row.flow.name,
    detail: row.status === "error" ? "Run error" : "Run failed", createdAt: row.finishedAt ?? row.createdAt,
  }));
}

async function mentions(workspaceId: string, userId: string): Promise<Notification[]> {
  // Match exact IDs inside the structured list. Comment text and author details
  // stay in the discussion and are never copied into the notification stream.
  const rows = await prisma.$queryRaw<Array<{ id: string; recordId: string; name: string; createdAt: Date }>>`
    SELECT e.id, e.recordId, t.name, e.createdAt
    FROM "LabEvent" e JOIN "LabRecord" t ON t.id = e.recordId AND t.workspaceId = e.workspaceId
    WHERE e.workspaceId = ${workspaceId} AND e.kind = 'comment' AND t.kind = ${TEAM_KINDS.thread}
      AND EXISTS (
        SELECT 1 FROM json_each(CASE WHEN json_valid(e.data) THEN e.data END, '$.mentionIds') m
        WHERE m.value = ${userId} AND m.type = 'text' AND typeof(m.key) = 'integer'
      )
    ORDER BY e.createdAt DESC, e.id LIMIT ${limit}
  `;
  return rows.map(row => ({
    id: "mention:" + row.id, kind: "mention", title: row.name, detail: "Mentioned you in a discussion",
    href: "/dashboard/testing-lab?area=team&thread=" + encodeURIComponent(row.recordId), createdAt: row.createdAt,
  }));
}

async function assignments(workspaceId: string, userId: string) {
  const [records, failures, plans, security] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string; title: string; caseId: string | null; updatedAt: Date }>>`
      SELECT t.id, coalesce(c.title, t.name) AS title, c.id AS caseId, t.updatedAt
      FROM "LabRecord" t LEFT JOIN "TestCase" c ON t.kind = ${kinds.card}
        AND c.id = t.parentId AND c.workspaceId = t.workspaceId AND c.status != 'archived'
      WHERE t.workspaceId = ${workspaceId} AND t.kind IN ('studio.task', ${kinds.card})
        AND (c.id IS NOT NULL OR (t.kind = 'studio.task' AND t.status != 'Done'))
        AND json_extract(CASE WHEN json_valid(t.data) THEN t.data END, '$.assigneeId') = ${userId}
      ORDER BY t.updatedAt DESC, t.id LIMIT ${limit}
    `,
    prisma.failureCluster.findMany({
      where: { workspaceId, assigneeId: userId, status: { in: ["open", "acknowledged"] } },
      select: { id: true, category: true, lastSeenAt: true },
      orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }], take: limit,
    }),
    prisma.testPlanCase.findMany({
      where: {
        assigneeId: userId, status: { in: ["untested", "retest", "blocked", "failed"] },
        testPlan: {
          workspaceId, status: { in: ["draft", "active"] },
          OR: [{ releaseId: null }, { release: { workspaceId, status: { in: ["draft", "active"] } } }],
        },
      },
      select: { id: true, updatedAt: true, testPlan: { select: { id: true, name: true } } },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: limit,
    }),
    prisma.$queryRaw<Array<{ id: string; title: string; reportId: string; position: string; updatedAt: Date }>>`
      SELECT d.id, r.name AS title, r.id AS reportId, d.updatedAt,
        CAST(json_extract(CASE WHEN json_valid(d.data) THEN d.data END, '$.index') AS TEXT) AS position
      FROM "LabRecord" d INNER JOIN "LabRecord" r
        ON r.id = d.parentId AND r.workspaceId = d.workspaceId AND r.kind = 'security-report'
      WHERE d.workspaceId = ${workspaceId} AND d.kind = ${TEAM_KINDS.defect}
        AND d.status IN ('open', 'in_progress')
        AND json_extract(CASE WHEN json_valid(d.data) THEN d.data END, '$.assigneeId') = ${userId}
      ORDER BY d.updatedAt DESC, d.id LIMIT ${limit}
    `,
  ]);

  return recent([
    ...security.filter(row => /^(0|[1-9]\d?)$/.test(row.position)).map((row): Notification => ({
      kind: "assignment", id: "security-defect:" + row.id, title: row.title, createdAt: row.updatedAt,
      detail: "Security defect assigned to you",
      href: "/dashboard/security?report=" + encodeURIComponent(row.reportId) + "&finding=" + row.position,
    })),
    ...records.map((row): Notification => ({
      kind: "assignment", id: "task:" + row.id, title: row.title, createdAt: row.updatedAt,
      detail: row.caseId ? "Case assigned to you" : "Task assigned to you",
      href: row.caseId ? caseLink(row.caseId) : "/dashboard/studio?tab=board",
    })),
    ...failures.map((row): Notification => ({
      kind: "assignment", id: "cluster:" + row.id, title: failureSummary(row.category).title, createdAt: row.lastSeenAt,
      detail: "Failure assigned to you", href: "/dashboard/quality?tab=incidents&cluster=" + encodeURIComponent(row.id),
    })),
    ...plans.map((row): Notification => ({
      kind: "assignment", id: "plan:" + row.id, title: row.testPlan.name, createdAt: row.updatedAt,
      detail: "Test plan case assigned to you", href: "/dashboard/test-plans/" + encodeURIComponent(row.testPlan.id),
    })),
  ]);
}

async function caseReviews(workspaceId: string, userId: string): Promise<Notification[]> {
  // A card can still say "review" after an edit. Reuse the library's definition
  // signature check for just the preview candidates instead of loading all cases.
  const candidates = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT c.id FROM "LabRecord" card
    JOIN "TestCase" c ON c.id = card.parentId AND c.workspaceId = card.workspaceId
    WHERE card.workspaceId = ${workspaceId} AND card.kind = ${kinds.card}
      AND json_extract(CASE WHEN json_valid(card.data) THEN card.data END, '$.review.stage') = 'review'
      AND json_extract(CASE WHEN json_valid(card.data) THEN card.data END, '$.review.submittedBy') != ${userId}
    ORDER BY card.updatedAt DESC, card.id LIMIT ${limit}
  `;
  if (!candidates.length) return [];
  const rows = await loadCases(prisma, workspaceId, await getFields(prisma, workspaceId), candidates.map(c => c.id));
  return rows.flatMap(({ summary, record }) => {
    if (!record || summary.review.stage !== "review" || summary.review.submittedBy === userId) return [];
    return [{
      id: "review:" + record.id + ":" + record.version, kind: "approval", title: summary.title,
      detail: "Case awaiting approval", href: "/dashboard/test-cases?preview=" + encodeURIComponent(summary.id),
      createdAt: record.updatedAt,
    }];
  });
}

async function approvals(workspaceId: string, userId: string, permissions: readonly WorkspacePermission[]) {
  const [cases, reviews, heals] = await Promise.all([
    permissions.includes("cases:write") && permissions.includes("quality:manage") ? caseReviews(workspaceId, userId) : [],
    permissions.includes("runs:review") ? prisma.run.findMany({
      where: { workspaceId, flow: { workspaceId }, visualReviewStatus: "pending" },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: limit,
      select: { id: true, createdAt: true, flow: { select: { name: true } } },
    }) : [],
    permissions.includes("flows:write") ? prisma.healSuggestion.findMany({
      where: { workspaceId, flow: { workspaceId }, run: { workspaceId }, status: "pending" },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: limit,
      select: { id: true, createdAt: true, flow: { select: { name: true } } },
    }) : [],
  ]);
  return recent([
    ...cases,
    ...reviews.map((row): Notification => ({
      id: "visual:" + row.id, kind: "approval", title: row.flow.name, createdAt: row.createdAt,
      detail: "Visual changes awaiting review", href: "/dashboard/quality?tab=reviews",
    })),
    ...heals.map((row): Notification => ({
      id: "heal:" + row.id, kind: "approval", title: row.flow.name, createdAt: row.createdAt,
      detail: "Selector change awaiting review", href: "/dashboard/healing",
    })),
  ]);
}

navbarRoutes.get("/activity", async c => {
  const workspaceId = c.get("workspaceId"), userId = c.get("userId");
  if (c.req.query("runsOnly") === "1") return c.json(await activeRuns(workspaceId));
  const [activity, failures, assigned, comments, pending, reports] = await Promise.all([
    activeRuns(workspaceId), recentFailures(workspaceId), assignments(workspaceId, userId),
    mentions(workspaceId, userId), approvals(workspaceId, userId, c.get("workspacePermissions")), failedReports(workspaceId),
  ]);
  const notifications = [...failures, ...assigned, ...comments, ...pending, ...reports].sort(newest)
    .map(row => ({ ...row, title: notificationLabel(row.title).slice(0, 240) }));
  return c.json({ ...activity, notifications });
});
