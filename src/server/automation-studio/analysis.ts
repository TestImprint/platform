import { HTTPException } from "hono/http-exception";
import type { Comparison, Dependencies, Named } from "../../lib/automation-studio";
import { prisma } from "../db";
import { getQualityVerdict } from "../quality-verdict";

const named = { id: true, name: true } as const;
const runFields = {
  id: true, flowId: true, flow: { select: { name: true } }, environment: true, environmentId: true,
  browser: true, status: true, duration: true, createdAt: true, definitionRevisionId: true,
} as const;
const completed = (workspaceId: string) => ({
  workspaceId, flow: { workspaceId }, status: { in: ["passed", "failed", "error"] },
});

function parse(value: string | null): unknown {
  if (value) try { return JSON.parse(value); } catch { /* Older records may lack valid JSON. */ }
  return null;
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const ids = (value: string) => array(parse(value)).filter((id): id is string => typeof id === "string");

export const listRuns = (workspaceId: string) => prisma.run.findMany({
  where: completed(workspaceId), select: runFields, orderBy: { createdAt: "desc" }, take: 200,
});

export async function compareRuns(workspaceId: string, before: string, after: string): Promise<Comparison> {
  if (before === after) throw new HTTPException(400, { message: "Choose two distinct runs." });
  const attempts = await Promise.all([before, after].map(id => prisma.run.findFirst({
    where: { id, ...completed(workspaceId) },
    select: {
      ...runFields,
      stepResults: {
        orderBy: { stepIndex: "asc" },
        select: { stepId: true, stepIndex: true, action: true, status: true, duration: true, apiResult: true },
      },
    },
  })));
  const [a, b] = attempts;
  if (!a || !b) throw new HTTPException(404, { message: "Finished run not found." });
  if (a.flowId !== b.flowId) throw new HTTPException(400, { message: "Choose two runs of the same flow." });
  const steps = new Map<string, Comparison["steps"][number]>();
  const runs = await Promise.all([a, b].map(async ({ stepResults, ...run }, index) => {
    const counts = new Map<string, number>();
    for (const step of stepResults) {
      const key = step.stepId || "index:" + step.stepIndex;
      const order = counts.get(key) ?? 0;
      counts.set(key, order + 1);
      const id = JSON.stringify([key, order]);
      const row = steps.get(id) ?? { id };
      const status = object(parse(step.apiResult)).status;
      row[index === 0 ? "before" : "after"] = {
        action: step.action, duration: step.duration, status: step.status,
        http: typeof status === "number" ? status : null,
      };
      steps.set(id, row);
    }
    const verdict = await getQualityVerdict(workspaceId, run.id);
    return {
      ...run, createdAt: run.createdAt.toISOString(), verdict: verdict?.status ?? "pending",
      effectiveRunId: verdict?.effectiveRunId ?? run.id,
    };
  }));
  return { runs, steps: [...steps.values()] };
}

export const listFlows = (workspaceId: string) => prisma.flow.findMany({
  where: { workspaceId }, select: named, orderBy: { name: "asc" },
});

export async function dependencies(workspaceId: string, flowId: string): Promise<Dependencies> {
  const flow = await prisma.flow.findFirst({
    where: { workspaceId, id: flowId },
    select: { ...named, dependencies: true, fragmentIds: true, steps: true, setupSteps: true, teardownSteps: true },
  });
  if (!flow) throw new HTTPException(404, { message: "Flow not found." });
  const [prerequisites, linked, fragments, suites, cases] = await Promise.all([
    prisma.flow.findMany({ where: { workspaceId, id: { in: ids(flow.dependencies) } }, select: named }),
    prisma.flow.findMany({ where: { workspaceId, dependencies: { contains: flowId } }, select: { ...named, dependencies: true } }),
    prisma.flowFragment.findMany({ where: { workspaceId, id: { in: ids(flow.fragmentIds) } }, select: { ...named, steps: true } }),
    prisma.suite.findMany({ where: { workspaceId, suiteFlows: { some: { flowId } } }, select: { ...named, executionConfig: true } }),
    prisma.testCase.findMany({ where: { workspaceId, flowId }, select: { id: true, title: true, steps: { select: { id: true } } } }),
  ]);
  const datasetIds = suites.map(suite => {
    const config = object(parse(suite.executionConfig));
    const id = config.dataSetId ?? config.datasetId;
    return typeof id === "string" ? id : "";
  });
  const [datasets, shared] = await Promise.all([
    prisma.testDataSet.findMany({ where: { workspaceId, id: { in: datasetIds } }, select: named }),
    cases.length ? prisma.labRecord.findMany({ where: { workspaceId, kind: "case-library.shared" }, select: { ...named, data: true } }) : [],
  ]);
  const refs = new Map(cases.map(c => [c.id, { steps: new Set(c.steps.map(s => s.id)), matches: new Map<string, Named>() }]));
  for (const group of shared) {
    for (const link of array(object(parse(group.data)).links)) {
      const { caseId, stepId } = object(link);
      if (typeof caseId !== "string" || typeof stepId !== "string") continue;
      const match = refs.get(caseId);
      if (match?.steps.has(stepId)) match.matches.set(group.id, { id: group.id, name: group.name });
    }
  }
  const services = new Set<string>();
  for (const json of [flow.setupSteps, flow.steps, flow.teardownSteps, ...fragments.map(f => f.steps)]) {
    for (const step of array(parse(json))) {
      const url = object(object(step).api).url;
      if (typeof url !== "string") continue;
      try {
        const endpoint = new URL(url);
        if (!/^https?:$/.test(endpoint.protocol) || /[{}$]/.test(endpoint.host)) throw new Error();
        services.add(endpoint.origin);
      } catch { services.add("Dynamic or relative API endpoint"); }
    }
  }
  return {
    flow: { id: flow.id, name: flow.name }, prerequisites, services: [...services],
    consumers: linked.filter(f => ids(f.dependencies).includes(flowId)).map(({ id, name }) => ({ id, name })),
    fragments: fragments.map(({ id, name }) => ({ id, name })),
    suites: suites.map(({ id, name }, i) => ({ id, name, dataset: datasets.find(d => d.id === datasetIds[i]) ?? null })),
    cases: cases.map(c => ({ id: c.id, name: c.title, shared: [...refs.get(c.id)!.matches.values()] })),
  };
}
