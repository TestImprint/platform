import { runProjectSql, type ProjectId } from "./projects";
import { Prisma } from "@prisma/client";
import type { RunHistoryData, RunHistoryFilters, RunHistoryRow } from "../lib/run-history";
import { prisma } from "./db";

const DAY_MS = 86_400_000;
const PAGE_SIZE = 25;
const RECENT_SIZE = 11;
const newest = Prisma.sql`r.createdAt DESC, r.id DESC`;
const oldest = Prisma.sql`r.createdAt ASC, r.id ASC`;
const flowJoin = Prisma.sql`JOIN "Flow" f ON f.id = r.flowId AND f.workspaceId = r.workspaceId`;

function scope(workspaceId: string, filters: RunHistoryFilters, midnight: number, projectId: ProjectId) {
  const conditions = [Prisma.sql`r.workspaceId = ${workspaceId}`, runProjectSql(projectId)];
  const { days = 7, flowId, suiteId, triggerSource, executionMode } = filters;
  if (days !== "all") {
    conditions.push(Prisma.sql`r.createdAt >= ${midnight - (days - 1) * DAY_MS} AND r.createdAt < ${midnight + DAY_MS}`);
  }
  if (flowId) conditions.push(Prisma.sql`r.flowId = ${flowId}`);
  if (suiteId) conditions.push(Prisma.sql`r.suiteId = ${suiteId}`);
  if (triggerSource) conditions.push(Prisma.sql`r.triggerSource = ${triggerSource}`);
  if (executionMode) conditions.push(Prisma.sql`r.executionMode = ${executionMode}`);
  const term = filters.search?.trim();
  if (term) {
    // Use literal substring matching so punctuation in URLs isn't a wildcard.
    const id = term.replace(/^#/, "") || term;
    conditions.push(Prisma.sql`(instr(lower(r.id), lower(${id})) OR
      instr(lower(f.name), lower(${term})) OR instr(lower(r.targetUrl), lower(${term})))`);
  }
  return Prisma.join(conditions, " AND ");
}

type StoredRow = Omit<RunHistoryRow, "createdAt" | "duration" | "flow" | "suite" | "privateLocation" | "_count"> & {
  createdAt: Date;
  duration: bigint | null;
  flowName: string;
  projectId: string | null;
  source: string;
  suiteName: string | null;
  locationName: string | null;
};

function selectRuns(tx: Prisma.TransactionClient, where: Prisma.Sql, order: Prisma.Sql, limit: number, offset = 0) {
  return tx.$queryRaw<StoredRow[]>`
    SELECT r.id, r.flowId, r.status, r.environment, r.browser, r.targetUrl, r.triggerSource,
           r.executionMode, r.createdAt, r.duration, f.name AS flowName, f.source, f.projectId,
           s.name AS suiteName, l.name AS locationName
    FROM "Run" r ${flowJoin}
    LEFT JOIN "Suite" s ON s.id = r.suiteId AND s.workspaceId = r.workspaceId
    LEFT JOIN "PrivateLocation" l ON l.id = r.privateLocationId AND l.workspaceId = r.workspaceId
    WHERE ${where}
    ORDER BY ${order}
    LIMIT ${limit} OFFSET ${offset}
  `;
}

// One step-count lookup for the bounded set of visible runs, including the timeline.
async function withSteps(tx: Prisma.TransactionClient, runs: StoredRow[]): Promise<RunHistoryRow[]> {
  if (!runs.length) return [];
  const counts = await tx.stepResult.groupBy({
    by: ["runId"], where: { runId: { in: runs.map(r => r.id) } }, _count: { _all: true },
  });
  const steps = new Map(counts.map(item => [item.runId, item._count._all]));
  return runs.map(({ createdAt, duration, flowName, projectId, source, suiteName, locationName, ...run }) => ({
    ...run, createdAt: createdAt.toISOString(), duration: duration == null ? null : Number(duration),
    flow: { name: flowName, source, projectId },
    suite: suiteName == null ? null : { name: suiteName },
    privateLocation: locationName == null ? null : { name: locationName },
    _count: { stepResults: steps.get(run.id) ?? 0 },
  }));
}

type Group = { day: string | null; status: string; amount: bigint; measured: bigint; elapsed: bigint };
const average = (sum: number, measured: number) => measured ? Math.round(sum / measured) : null;

async function summarize(tx: Prisma.TransactionClient, where: Prisma.Sql, allTime: boolean) {
  // Aggregating only by status for all-time queries keeps the result bounded.
  const day = allTime ? Prisma.sql`NULL` : Prisma.sql`date(r.createdAt / 1000, 'unixepoch')`;
  const groups = await tx.$queryRaw<Group[]>`
    SELECT ${day} AS day, r.status, COUNT(*) AS amount,
           COUNT(r.duration) AS measured, COALESCE(SUM(r.duration), 0) AS elapsed
    FROM "Run" r ${flowJoin}
    WHERE ${where}
    GROUP BY day, r.status
    ORDER BY day
  `;
  const counts: Record<string, number> = Object.create(null);
  const days = new Map<string, { passed: number; failed: number; error: number; elapsed: number; measured: number }>();
  let elapsed = 0, measured = 0;
  for (const group of groups) {
    const { day, status } = group;
    counts[status] = (counts[status] ?? 0) + Number(group.amount);
    if (status !== "passed" && status !== "failed" && status !== "error") continue;
    elapsed += Number(group.elapsed);
    measured += Number(group.measured);
    if (day) {
      const bucket = days.get(day) ?? { passed: 0, failed: 0, error: 0, elapsed: 0, measured: 0 };
      bucket[status] += Number(group.amount);
      bucket.measured += Number(group.measured);
      bucket.elapsed += Number(group.elapsed);
      days.set(day, bucket);
    }
  }
  const buckets = Array.from(days, ([date, { measured, elapsed, ...outcomes }]) => ({
    date, ...outcomes, avgDuration: average(elapsed, measured),
  }));
  return { counts, avgDuration: average(elapsed, measured), buckets };
}

export function getRunHistory(workspaceId: string, filters: RunHistoryFilters, projectId?: ProjectId): Promise<RunHistoryData> {
  const midnight = new Date().setUTCHours(0, 0, 0, 0);
  const today = new Date(midnight).toISOString().slice(0, 10);
  const where = scope(workspaceId, filters, midnight, projectId);
  const ascending = filters.direction === "asc";
  const order = filters.sort === "duration"
    ? Prisma.sql`r.duration ${ascending ? Prisma.sql`ASC` : Prisma.sql`DESC`} NULLS LAST, ${newest}`
    : ascending ? oldest : newest;

  // One snapshot prevents a run that finishes mid-request from changing the
  // tab totals, timeline and table independently.
  return prisma.$transaction(async tx => {
    const summary = await summarize(tx, where, filters.days === "all");
    const { status } = filters;
    const total = status ? summary.counts[status] ?? 0 : Object.values(summary.counts).reduce((a, b) => a + b, 0);
    const page = Math.max(1, Math.min(filters.page ?? 1, Math.ceil(total / PAGE_SIZE)));
    const selected = status ? Prisma.sql`${where} AND r.status = ${status}` : where;
    const rows = await selectRuns(tx, selected, order, PAGE_SIZE, (page - 1) * PAGE_SIZE);
    const reusePage = page === 1 && !status && order === newest;
    const recent = reusePage ? [] : await selectRuns(tx, where, newest, RECENT_SIZE);
    const results = await withSteps(tx, [...rows, ...recent]);
    return {
      ...summary, today, total, page, pageSize: PAGE_SIZE,
      rows: results.slice(0, rows.length),
      recent: reusePage ? results.slice(0, RECENT_SIZE) : results.slice(rows.length),
    };
  });
}

export function getRunContext(workspaceId: string, id: string) {
  return prisma.$transaction(async tx => {
    const [run] = await selectRuns(tx, Prisma.sql`r.workspaceId = ${workspaceId} AND r.id = ${id}`, newest, 1);
    if (!run) return null;
    const sameFlow = Prisma.sql`r.workspaceId = ${workspaceId} AND r.flowId = ${run.flowId}`;
    const key = Prisma.sql`(${run.createdAt.getTime()}, ${run.id})`;
    const newer = await selectRuns(tx, Prisma.sql`${sameFlow} AND (r.createdAt, r.id) > ${key}`, oldest, 3);
    const older = await selectRuns(tx, Prisma.sql`${sameFlow} AND (r.createdAt, r.id) < ${key}`, newest, 3);
    return withSteps(tx, [...newer.reverse(), run, ...older]);
  });
}
