/**
 * Aggregation helper for the public workspace dashboard.
 *
 * Pulls a workspace's last-30-days run data, suite breakdowns, top
 * failing flows, latest visual-diff drift, and AI triage highlights into
 * a single JSON payload safe for an unauthenticated client to render.
 *
 * The dashboard is the team-level view that complements per-run share
 * links: stakeholders see "are we green?" without seeing internal
 * selectors, error messages, or anything we wouldn't put on a status
 * page. When `showFailureDetails` is false we additionally redact
 * everything that could leak internal API shape (URLs, error strings,
 * selectors) — keeping only AI triage summaries, which are deliberately
 * written to be non-technical.
 */

import { prisma } from "./db";

export type DashboardPayload = {
  workspace: { name: string };
  generatedAt: string;
  showFailureDetails: boolean;
  // Headline metrics for the last 30 days.
  metrics: {
    totalRuns: number;
    passed: number;
    failed: number;
    passRate: number | null; // null when totalRuns === 0
    meanDurationMs: number | null;
    flakeRate: number | null; // % of flows with mixed pass/fail history
  };
  // Sparkline-friendly daily counts over the last 30 days.
  trend: Array<{
    date: string; // YYYY-MM-DD
    passed: number;
    failed: number;
  }>;
  // Per-suite roll-up for the period.
  suites: Array<{
    id: string;
    name: string;
    passed: number;
    failed: number;
    passRate: number | null;
    flowCount: number;
  }>;
  // Up to 5 flows with the most failures in the last 30 days.
  topFailingFlows: Array<{
    id: string;
    name: string;
    failures: number;
    runs: number;
    // AI triage from the most recent failed run, if available.
    latestTriage: { category: string; summary: string; suggestedAction: string } | null;
    // Raw error message — only included when showFailureDetails === true.
    latestError: string | null;
  }>;
  // Highest visual-diff drift across recent passing runs. Tells a
  // stakeholder "the UI looks different from before" without leaking
  // anything sensitive (just a percentage and which flow).
  visualDrift: Array<{
    flowId: string;
    flowName: string;
    diffPercent: number;
  }>;
};

const PERIOD_DAYS = 30;

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export async function buildDashboardPayload(
  workspaceId: string,
  options: {
    workspaceName: string;
    includedSuiteIds: string[]; // empty array → all suites
    showFailureDetails: boolean;
  },
): Promise<DashboardPayload> {
  const { workspaceName, includedSuiteIds, showFailureDetails } = options;
  const now = new Date();
  const since = new Date(now.getTime() - PERIOD_DAYS * 24 * 60 * 60_000);

  // Resolve suite filter: empty includedSuiteIds means all suites in
  // workspace. We always cap to workspace-owned suites so a stale slug
  // can't reference deleted ones.
  const allSuites = await prisma.suite.findMany({
    where: { workspaceId },
    include: { _count: { select: { suiteFlows: true } } },
    orderBy: { name: "asc" },
  });
  const allowedSuiteIds = new Set(allSuites.map((s) => s.id));
  const filterSuiteIds =
    includedSuiteIds.length === 0
      ? allSuites.map((s) => s.id)
      : includedSuiteIds.filter((id) => allowedSuiteIds.has(id));

  // Two-tier flow scope: when no suite filter, all workspace flows;
  // otherwise flows that belong to at least one filtered suite.
  let scopedFlowIds: string[] | null = null;
  if (filterSuiteIds.length > 0 && includedSuiteIds.length > 0) {
    const links = await prisma.suiteFlow.findMany({
      where: { suiteId: { in: filterSuiteIds } },
      select: { flowId: true },
    });
    scopedFlowIds = [...new Set(links.map((l) => l.flowId))];
  }

  const runWhere: Record<string, unknown> = {
    workspaceId,
    createdAt: { gte: since },
  };
  if (scopedFlowIds !== null) {
    runWhere.flowId = { in: scopedFlowIds };
  }

  // Pull all runs in window with the small slice of data we need.
  // Doing this in one query and aggregating in memory keeps the code
  // simple at the data sizes a single workspace will reasonably hit.
  const runs = await prisma.run.findMany({
    where: runWhere,
    select: {
      id: true,
      status: true,
      duration: true,
      flowId: true,
      suiteId: true,
      createdAt: true,
      finishedAt: true,
      flow: { select: { id: true, name: true } },
      analysis: { select: { category: true, summary: true, suggestedAction: true } },
      stepResults: {
        where: { OR: [{ status: "failed" }, { status: "error" }] },
        orderBy: { stepIndex: "asc" },
        take: 1,
        select: { errorMessage: true },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 5_000, // hard cap; a busy workspace with > 5k runs in 30 days
                 // gets a representative sample (most recent first)
  });

  const passed = runs.filter((r) => r.status === "passed").length;
  const failed = runs.filter((r) => r.status === "failed" || r.status === "error").length;
  const totalRuns = passed + failed;
  const passRate = totalRuns > 0 ? Math.round((passed / totalRuns) * 100) : null;
  const durations = runs
    .map((r) => r.duration)
    .filter((d): d is number => typeof d === "number" && d > 0);
  const meanDurationMs =
    durations.length > 0
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : null;

  // Flake heuristic: a flow is flaky if, in this window, it has both at
  // least one pass and at least one fail. Reported as % of flows with
  // any runs.
  const flowOutcomes = new Map<string, { passes: number; fails: number }>();
  for (const r of runs) {
    if (!r.flowId) continue;
    const acc = flowOutcomes.get(r.flowId) ?? { passes: 0, fails: 0 };
    if (r.status === "passed") acc.passes += 1;
    else if (r.status === "failed" || r.status === "error") acc.fails += 1;
    flowOutcomes.set(r.flowId, acc);
  }
  const flakyFlowCount = [...flowOutcomes.values()].filter(
    (v) => v.passes > 0 && v.fails > 0,
  ).length;
  const flakeRate =
    flowOutcomes.size > 0
      ? Math.round((flakyFlowCount / flowOutcomes.size) * 100)
      : null;

  // Build the daily trend by binning runs to YYYY-MM-DD. Pre-fill every
  // day in the period so the sparkline has 30 points even for sparse
  // weekends — gaps would otherwise read as 0% pass rate.
  const trendMap = new Map<string, { passed: number; failed: number }>();
  for (let d = 0; d < PERIOD_DAYS; d++) {
    const date = new Date(since.getTime() + d * 24 * 60 * 60_000);
    trendMap.set(formatDate(date), { passed: 0, failed: 0 });
  }
  for (const r of runs) {
    const key = formatDate(r.createdAt);
    const bucket = trendMap.get(key);
    if (!bucket) continue;
    if (r.status === "passed") bucket.passed += 1;
    else if (r.status === "failed" || r.status === "error") bucket.failed += 1;
  }
  const trend = [...trendMap.entries()].map(([date, v]) => ({ date, ...v }));

  // Per-suite roll-up.
  const suiteOutcomes = new Map<string, { passed: number; failed: number }>();
  for (const r of runs) {
    if (!r.suiteId) continue;
    const acc = suiteOutcomes.get(r.suiteId) ?? { passed: 0, failed: 0 };
    if (r.status === "passed") acc.passed += 1;
    else if (r.status === "failed" || r.status === "error") acc.failed += 1;
    suiteOutcomes.set(r.suiteId, acc);
  }
  const suites = allSuites
    .filter((s) => filterSuiteIds.includes(s.id))
    .map((s) => {
      const o = suiteOutcomes.get(s.id) ?? { passed: 0, failed: 0 };
      const total = o.passed + o.failed;
      return {
        id: s.id,
        name: s.name,
        passed: o.passed,
        failed: o.failed,
        passRate: total > 0 ? Math.round((o.passed / total) * 100) : null,
        flowCount: s._count.suiteFlows,
      };
    })
    .sort((a, b) => (b.passed + b.failed) - (a.passed + a.failed));

  // Top failing flows in window.
  const flowFailures = new Map<string, { name: string; fails: number; runs: number; latestErr: string | null; analysis: typeof runs[number]["analysis"]; }>();
  for (const r of runs) {
    if (!r.flow) continue;
    const acc = flowFailures.get(r.flow.id) ?? {
      name: r.flow.name,
      fails: 0,
      runs: 0,
      latestErr: null,
      analysis: null,
    };
    acc.runs += 1;
    if (r.status === "failed" || r.status === "error") {
      acc.fails += 1;
      // Capture the first (most-recent because we sorted desc) error and triage.
      if (acc.latestErr === null && r.stepResults[0]?.errorMessage) {
        acc.latestErr = r.stepResults[0].errorMessage;
      }
      if (acc.analysis === null && r.analysis) {
        acc.analysis = r.analysis;
      }
    }
    flowFailures.set(r.flow.id, acc);
  }
  const topFailingFlows = [...flowFailures.entries()]
    .filter(([, v]) => v.fails > 0)
    .sort(([, a], [, b]) => b.fails - a.fails)
    .slice(0, 5)
    .map(([id, v]) => ({
      id,
      name: v.name,
      failures: v.fails,
      runs: v.runs,
      latestTriage: v.analysis,
      latestError: showFailureDetails ? v.latestErr : null,
    }));

  // Visual diff drift — pull the last 30 step results in scope ordered
  // by diffPercent desc. Filter to one entry per flow to avoid the same
  // flow dominating the list.
  const driftRows = await prisma.stepResult.findMany({
    where: {
      run: runWhere,
      diffPercent: { gt: 1 }, // ignore <1% noise
    },
    orderBy: { diffPercent: "desc" },
    take: 50,
    select: {
      diffPercent: true,
      run: { select: { flowId: true, flow: { select: { name: true } } } },
    },
  });
  const seen = new Set<string>();
  const visualDrift: DashboardPayload["visualDrift"] = [];
  for (const row of driftRows) {
    const flowId = row.run.flowId;
    if (!flowId || seen.has(flowId)) continue;
    seen.add(flowId);
    visualDrift.push({
      flowId,
      flowName: row.run.flow?.name ?? "Unknown flow",
      diffPercent: row.diffPercent ?? 0,
    });
    if (visualDrift.length >= 5) break;
  }

  return {
    workspace: { name: workspaceName },
    generatedAt: now.toISOString(),
    showFailureDetails,
    metrics: {
      totalRuns,
      passed,
      failed,
      passRate,
      meanDurationMs,
      flakeRate,
    },
    trend,
    suites,
    topFailingFlows,
    visualDrift,
  };
}
