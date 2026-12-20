import type { FlowLibraryItem } from "../lib/types";
import { prisma } from "./db";
import { safeJson } from "./quality-intelligence";

type StoredRun = {
  id: string;
  flowId: string;
  status: string;
  createdAt: Date;
  duration: bigint | null;
  environment: string;
  browser: string;
};

function testType(source: string, externalTestKey: string | null, steps: string): FlowLibraryItem["type"] {
  if (externalTestKey) return "External";
  const parsed = safeJson<unknown>(steps, []);
  const actions = new Set(Array.isArray(parsed) ? parsed.map((step) => step?.action) : []);
  if (source === "mobile" || actions.has("mobile")) return "Mobile";
  if (actions.has("api")) return actions.size > 1 ? "Hybrid" : "API";
  return !actions.size && source === "api" ? "API" : "Browser";
}

export async function getFlowLibrary(workspaceId: string, projectId?: string | null): Promise<FlowLibraryItem[]> {
  const [flows, recent] = await prisma.$transaction([
    prisma.flow.findMany({
      where: { workspaceId, projectId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        projectId: true,
        name: true,
        source: true,
        externalTestKey: true,
        stepCount: true,
        createdAt: true,
        steps: true,
        suiteFlows: {
          where: { suite: { workspaceId } },
          select: { suite: { select: { id: true, name: true } } },
          orderBy: [{ suite: { name: "asc" } }, { suiteId: "asc" }],
        },
      },
    }),
    // Rank within each test in SQLite so even a long history sends at most ten
    // rows per test to the application, without one query per test.
    prisma.$queryRaw<StoredRun[]>`
      WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY flowId ORDER BY createdAt DESC, id DESC) AS position
        FROM "Run"
        WHERE workspaceId = ${workspaceId}
      )
      SELECT r.id, r.flowId, r.status, r.createdAt, r.duration, r.environment, r.browser
      FROM ranked JOIN "Run" r ON r.id = ranked.id
      WHERE ranked.position <= 10
      ORDER BY ranked.position
    `,
  ]);

  const byFlow = new Map<string, FlowLibraryItem["runs"]>();
  for (const { flowId, createdAt, duration, ...run } of recent) {
    const runs = byFlow.get(flowId) ?? [];
    runs.push({
      ...run,
      createdAt: createdAt.toISOString(),
      duration: duration == null ? null : Number(duration),
    });
    byFlow.set(flowId, runs);
  }
  return flows.map(({ steps, createdAt, suiteFlows, ...flow }) => ({
    ...flow,
    createdAt: createdAt.toISOString(),
    type: testType(flow.source, flow.externalTestKey, steps),
    suites: suiteFlows.map(({ suite }) => suite),
    runs: byFlow.get(flow.id) ?? [],
  }));
}
