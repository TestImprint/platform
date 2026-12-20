import { normalizeExecutionParameters } from "../lib/product-namespace";
import { HTTPException } from "hono/http-exception";
import { prisma } from "./db";
import { freezeFlowDefinition, freezeRunEnvironment, readExecutionDefinition } from "./definitions";
import { resolveDeviceProfile } from "./device-profiles";
import { launchRunWorker } from "./run-launcher";
import { getQualityVerdict } from "./quality-verdict";
import { sameRunTarget } from "./failure-inbox";
import { publicObservationMetadata, readStepSnapshot } from "./run-observations";
import { compareSnapshots } from "../lib/snapshots";
import { createLabRecord, getLabRecord, serializeLabRecord, updateLabRecord } from "./lab-records";
import type { DebugState } from "../lib/runner/debug-control";
import type { RunTelemetry } from "../lib/runner/run-observability";

export async function investigationRun(workspaceId: string, id: string) {
  const run = await prisma.run.findFirst({ where: { id, workspaceId } });
  if (!run) throw new HTTPException(404, { message: "Run not found." });
  return run;
}

export async function startDebugSession(workspaceId: string, userId: string, input: { flowId: string; targetUrl?: string; environmentId?: string; browser: string; breakpoints: string[]; deviceProfileId?: string }) {
  if (await prisma.labRecord.count({ where: { workspaceId, kind: "debug-session", status: { in: ["pending", "paused", "running"] }, expiresAt: { gt: new Date() } } }) >= 3) throw new HTTPException(409, { message: "Close an active debug session before opening another." });
  const result = await prisma.$transaction(async (tx) => {
    const environment = input.environmentId ? await tx.environment.findFirst({ where: { id: input.environmentId, workspaceId } }) : null;
    if (input.environmentId && !environment) throw new HTTPException(404, { message: "Environment not found." });
    const targetUrl = environment?.baseUrl || input.targetUrl;
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) throw new HTTPException(400, { message: "Choose an environment or HTTP(S) target URL." });
    const definition = await freezeFlowDefinition(tx, workspaceId, input.flowId, userId);
    const captured = readExecutionDefinition(definition.executionDefinition)!;
    if (captured.steps.some((step) => step.action === "mobile")) throw new HTTPException(400, { message: "The live run debugger supports cloud browser/API flows. Use Device Studio for native interaction." });
    if (input.breakpoints.some((id) => !captured.steps.some((step) => step.id === id))) throw new HTTPException(400, { message: "A breakpoint references an unknown step." });
    const session = await tx.labRecord.create({ data: { workspaceId, kind: "debug-session", name: `Debug · ${captured.flow.name}`, status: "pending", createdById: userId, expiresAt: new Date(Date.now() + 30 * 60_000) } });
    const profile = await resolveDeviceProfile(tx, workspaceId, input.deviceProfileId);
    if (input.browser === "firefox" && JSON.parse(profile.deviceConfig).isMobile) throw new HTTPException(400, { message: "Firefox does not support mobile emulation." });
    const run = await tx.run.create({ data: { ...definition, ...profile, workspaceId, userId, flowId: input.flowId, targetUrl, environmentId: environment?.id, environment: environment?.name || "debug", browser: input.browser, environmentSnapshot: await freezeRunEnvironment(tx, workspaceId, environment?.id, targetUrl), maxAttempts: 1, parameters: JSON.stringify({ __testimprint: { debugSessionId: session.id } }) } });
    const data: DebugState = { runId: run.id, mode: "paused", breakpoints: input.breakpoints };
    const updated = await tx.labRecord.update({ where: { id: session.id }, data: { data: JSON.stringify(data) } });
    return { session: serializeLabRecord(updated), runId: run.id };
  }, { timeout: 15_000 });
  launchRunWorker(result.runId);
  return result;
}

export async function debugCommand(workspaceId: string, id: string, input: { version: number; kind: "pause" | "resume" | "step" | "probe" | "stop"; selector?: string; breakpoints?: string[] }) {
  const record = await getLabRecord(workspaceId, "debug-session", id);
  const state: DebugState = JSON.parse(record.data);
  const run = await investigationRun(workspaceId, state.runId);
  if (!["pending", "running"].includes(run.status) || record.expiresAt && record.expiresAt <= new Date()) throw new HTTPException(409, { message: "This debug run has finished or expired." });
  if (input.kind === "probe" && record.status !== "paused") throw new HTTPException(409, { message: "Pause the run before testing a selector." });
  if (state.command && state.command.sequence > (state.acknowledged || 0)) throw new HTTPException(409, { message: "Wait for the previous debug command to be acknowledged." });
  if (input.breakpoints) {
    const steps = readExecutionDefinition(run.executionDefinition)?.steps || [];
    if (input.breakpoints.some((point) => !steps.some((step) => step.id === point))) throw new HTTPException(400, { message: "A breakpoint references an unknown step." });
  }
  return updateLabRecord(workspaceId, "debug-session", id, input.version, { data: { ...state, ...(input.breakpoints ? { breakpoints: input.breakpoints } : {}), command: { sequence: (state.command?.sequence || 0) + 1, kind: input.kind, ...(input.selector ? { selector: input.selector } : {}) } } });
}

async function matchingPassingRun(workspaceId: string, runId: string) {
  const run = await investigationRun(workspaceId, runId);
  const candidates = await prisma.run.findMany({ where: { workspaceId, flowId: run.flowId, browser: run.browser, deviceProfileKey: run.deviceProfileKey, environment: run.environment, environmentId: run.environmentId, status: "passed", quarantined: false, qualityFinalizedAt: { not: null }, createdAt: { lt: run.createdAt } }, orderBy: { createdAt: "desc" }, take: 20 });
  for (const candidate of candidates) {
    if (!sameRunTarget(run, candidate)) continue;
    const verdict = await getQualityVerdict(workspaceId, candidate.id);
    if (verdict?.status === "passed" && !verdict.quarantined && verdict.effectiveRunId === candidate.id) return { run, baseline: candidate };
  }
  return { run, baseline: null };
}

export async function buildSnapshotWorkbench(workspaceId: string, runId: string) {
  const { run, baseline } = await matchingPassingRun(workspaceId, runId);
  if (!baseline) return { available: false, reason: "No canonical passing run matches this target, environment and browser/device cohort.", pairs: [] };
  const artifacts = await prisma.artifact.findMany({ where: { workspaceId, runId: { in: [run.id, baseline.id] }, category: "dom-snapshot" }, orderBy: { createdAt: "desc" }, take: 1000 });
  const definition = readExecutionDefinition(run.executionDefinition);
  const pairs: Array<{ stepId: string; stepIndex: number; currentId?: string; baselineId?: string; status: "changed" | "same" | "unavailable"; reason?: string; added?: number; removed?: number; changed?: number }> = [];
  for (const [stepIndex, step] of (definition?.steps || []).slice(0, 250).entries()) {
    const find = (id: string, attempt: number) => artifacts.find((artifact) => { const meta = publicObservationMetadata(artifact); return artifact.runId === id && meta.attempt === attempt && meta.phase === "after" && meta.stepId === step.id; });
    const current = find(run.id, run.attempt), previous = find(baseline.id, baseline.attempt);
    if (!current || !previous) { pairs.push({ stepIndex, stepId: step.id, status: "unavailable", reason: "An aligned after-state capture is missing." }); continue; }
    try {
      const [left, right] = await Promise.all([readStepSnapshot(previous), readStepSnapshot(current)]);
      if (left.kind !== right.kind) { pairs.push({ stepIndex, stepId: step.id, status: "unavailable", reason: "Capture kinds differ." }); continue; }
      const delta = compareSnapshots(left, right);
      pairs.push({ stepIndex, stepId: step.id, currentId: current.id, baselineId: previous.id, status: delta.added + delta.removed + delta.changed ? "changed" : "same", added: delta.added, removed: delta.removed, changed: delta.changed });
    } catch { pairs.push({ stepIndex, stepId: step.id, status: "unavailable", reason: "An aligned capture expired or failed integrity verification." }); }
  }
  const firstDifference = pairs.find((pair) => pair.status === "changed");
  return { available: true, baselineRunId: baseline.id, currentRunId: run.id, firstDifference, incompleteBeforeDifference: Boolean(firstDifference && pairs.some((pair) => pair.stepIndex < firstDifference.stepIndex && pair.status === "unavailable")), pairs, note: "This is the earliest observed structural difference among aligned retained captures; it does not establish the cause of failure." };
}

export async function startFlakeExperiment(workspaceId: string, userId: string, input: { runId: string; repetitions: number; latencyMs: number }) {
  const source = await investigationRun(workspaceId, input.runId);
  if (source.browserCloudTarget) throw new HTTPException(400, { message: "Remote-provider experiments require an explicit provider batch and concurrency budget. Choose a local-worker experiment." });
  if (source.mobileTarget || source.executionMode !== "cloud" || !source.executionDefinition || !source.environmentSnapshot) throw new HTTPException(400, { message: "Choose a cloud browser/API run with frozen inputs." });
  const experiment = await prisma.$transaction(async (tx) => {
    const record = await tx.labRecord.create({ data: { workspaceId, kind: "flake-experiment", name: `Controlled repeats · ${source.id}`, createdById: userId, status: "running", data: "{}" } });
    const parameters = normalizeExecutionParameters(JSON.parse(source.parameters || "{}"));
    for (const key of ["githubApp", "__githubChecks", "githubDeliveryId", "githubDispatchRecovered", "__testPlanExecutionId"]) delete parameters[key];
    const { debugSessionId: _debug, ...existingOverrides } = (parameters.__testimprint || {}) as Record<string, unknown>;
    const runIds = [];
    // Two cohorts separate repeated identical inputs from a deliberate latency perturbation.
    for (const latency of input.latencyMs ? [0, input.latencyMs] : [0]) for (let index = 0; index < input.repetitions; index++) {
      const run = await tx.run.create({ data: { workspaceId, userId, flowId: source.flowId, targetUrl: source.targetUrl, environment: source.environment, environmentId: source.environmentId, browser: source.browser, executionMode: "cloud", browserCloudTarget: source.browserCloudTarget, executionDefinition: source.executionDefinition, definitionRevisionId: source.definitionRevisionId, environmentSnapshot: source.environmentSnapshot, deviceConfig: source.deviceConfig, deviceProfileKey: source.deviceProfileKey, deviceProfileId: source.deviceProfileId, maxAttempts: 1, parameters: JSON.stringify({ ...parameters, __testimprint: { ...existingOverrides, latencyMs: latency, experimentId: record.id } }) } });
      runIds.push({ id: run.id, latencyMs: latency, iteration: index + 1 });
    }
    return tx.labRecord.update({ where: { id: record.id }, data: { data: JSON.stringify({ sourceRunId: source.id, definitionRevisionId: source.definitionRevisionId, repetitions: input.repetitions, runIds }) } });
  }, { timeout: 15_000 });
  for (const run of JSON.parse(experiment.data).runIds) launchRunWorker(run.id);
  return serializeLabRecord(experiment);
}

export async function flakeExperimentReport(workspaceId: string, id: string) {
  const record = await getLabRecord(workspaceId, "flake-experiment", id);
  const data = JSON.parse(record.data) as { runIds: Array<{ id: string; latencyMs: number; iteration: number }>; sourceRunId: string };
  const rows = await prisma.run.findMany({ where: { workspaceId, id: { in: data.runIds.map((run) => run.id) } }, include: { stepResults: { select: { stepId: true, status: true, duration: true } } } });
  const results = await Promise.all(data.runIds.map(async (input) => { const run = rows.find((row) => row.id === input.id); const verdict = run ? await getQualityVerdict(workspaceId, run.id) : null; return { ...input, status: verdict?.status || "unavailable", duration: run?.duration, steps: run?.stepResults || [] }; }));
  return { ...serializeLabRecord(record), data: { ...data, results, complete: results.every((run) => !["pending", "running"].includes(run.status)), cohorts: [...new Set(data.runIds.map((run) => run.latencyMs))].map((latencyMs) => { const cohort = results.filter((run) => run.latencyMs === latencyMs); return { latencyMs, total: cohort.length, passed: cohort.filter((run) => run.status === "passed").length, failed: cohort.filter((run) => ["failed", "error"].includes(run.status)).length }; }), note: "Small repeated samples show observed behavior, not proof of a root cause. Frozen inputs do not reset external application state; use isolated data factories." } };
}

export async function readRunTelemetry(workspaceId: string, runId: string): Promise<RunTelemetry | null> {
  const run = await investigationRun(workspaceId, runId);
  const candidates = await prisma.labRecord.findMany({ where: { workspaceId, kind: "run-telemetry", status: "complete", data: { contains: `"runId":${JSON.stringify(run.id)}` }, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, orderBy: { createdAt: "desc" }, take: 10 });
  return candidates.map((record) => JSON.parse(record.data) as RunTelemetry).find((entry) => entry.runId === run.id && entry.attempt === run.attempt) || null;
}

export async function coverageReport(workspaceId: string, runId: string) {
  const telemetry = await readRunTelemetry(workspaceId, runId);
  if (!telemetry) return { available: false, reason: "This run has no retained instrumentation. Execute a new cloud browser run." };
  const catalogs = await prisma.labRecord.findMany({ where: { workspaceId, kind: "coverage-catalog", data: { contains: `"flowId":${JSON.stringify(telemetry.flowId)}` } }, orderBy: { createdAt: "desc" }, take: 10 });
  const catalog = catalogs.map((record) => JSON.parse(record.data)).find((entry) => entry.flowId === telemetry.flowId);
  return { available: true, telemetry, expected: catalog || null, missing: { routes: (catalog?.routes || []).filter((route: string) => !telemetry.routes.includes(route)), endpoints: (catalog?.endpoints || []).filter((endpoint: string) => !telemetry.endpoints.some((entry) => `${entry.method} ${entry.path}` === endpoint)) }, note: "Observed controls cover captured checkpoints. Declared routes/endpoints define known blind spots; unseen application paths cannot be inferred from a run." };
}

export async function traceReport(workspaceId: string, runId: string) {
  const telemetry = await readRunTelemetry(workspaceId, runId);
  const records = await prisma.labRecord.findMany({ where: { workspaceId, kind: "application-traces", data: { contains: `"runId":${JSON.stringify(runId)}` }, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, orderBy: { createdAt: "desc" }, take: 100 });
  const spans = records.map((record) => JSON.parse(record.data)).filter((data) => data.runId === runId).flatMap((data) => data.spans).slice(0, 2000);
  return { requests: telemetry?.requests || [], spans, correlations: (telemetry?.requests || []).filter((request) => request.traceId).map((request) => ({ ...request, spans: spans.filter((span) => span.traceId === request.traceId) })), note: "Correlations use traceparent response headers. Import spans through an authenticated CI/observability adapter; request timing is measured through response headers." };
}

export const saveCoverageCatalog = (workspaceId: string, userId: string, data: { flowId: string; routes: string[]; endpoints: string[] }) => createLabRecord({ workspaceId, kind: "coverage-catalog", name: "Expected application coverage", data, createdById: userId });

export async function expireInvestigationRecords(now = new Date()) {
  const records = await prisma.labRecord.findMany({ where: { kind: "debug-session", status: { not: "expired" }, expiresAt: { lte: now } }, take: 200 });
  for (const record of records) {
    const { screenshot: _screen, probe: _probe, command: _command, workerClaimHash: _hash, ...data } = JSON.parse(record.data) as DebugState;
    await prisma.labRecord.updateMany({ where: { id: record.id, version: record.version }, data: { status: "expired", data: JSON.stringify({ ...data, mode: "stopped" }), version: { increment: 1 } } });
  }
}
