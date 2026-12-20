import { completeRunErrors } from "../failure-clusters";
import { normalizeExecutionParameters } from "../../lib/product-namespace";
import { mobileStepVisuals } from "../mobile-evidence";
import { HTTPException } from "hono/http-exception";
import { MobileTargetChangedError, acquireMobileRunLease, mobileLeaseWhere, releaseMobileRunLease } from "../device-lab";
import { getMobileConnection } from "../mobile-providers";
import type { FrozenMobileTarget } from "../../lib/mobile/types";
import { Hono } from "hono";
import { z } from "zod";
import {
  generateOpaqueToken,
  hashOpaqueToken,
  tokenHashEquals,
} from "../connector-auth";
import { prisma } from "../db";
import { requireConnector, type AppEnv } from "../middleware";
import { postWebhookJson } from "../webhook";
import { emitRunCompleted } from "../events/hooks";
import { readJsonObject } from "../validation";
import { securityForPolicy } from "../../lib/security-policy";
import { completeQualityFinalization, getQualityPolicy, safeJson } from "../quality-intelligence";
import { getQualityVerdict } from "../quality-verdict";
import { freezeFlowDefinition, freezeRunEnvironment, readExecutionDefinition } from "../definitions";
import { applyEnvToStep, loadEnvironmentContext, type EnvironmentContext } from "../../lib/runner/environment-context";
import { applyParametersToStep } from "../../lib/runner/runner-plan";
import { redactApiEvidence } from "../../lib/runner/api-steps";
import { randomUUID } from "node:crypto";
import { CLAIM_LEASE_MS, claimTransaction, clearRunClaimData } from "../run-queue";
import { ManagedDataBusyError, prepareRunData, requestRunDataCleanup, decodeManagedValue } from "../managed-data";
import type { ManagedRunData } from "../../lib/runner/managed-data";
import { redactDiagnosticReport } from "../../lib/snapshots";
import { isHosted } from "../deployment";
import { assertManagedSteps, assertManagedUrl, isManagedRunner } from "../hosted-runners";
import { finishHostedRun, HostedCapacityBusy, reserveHostedRun } from "../hosted-quotas";
import type { FlowStep } from "../../lib/runner/types";

export const connectorRoutes = new Hono<AppEnv>();
const mobileResultScalar = z.union([z.string().max(2000), z.number().finite(), z.boolean(), z.null()]);
const nativeQualitySchema = z.object({
  schemaVersion: z.literal(1), startedAt: z.string().datetime(), finishedAt: z.string().datetime().optional(),
  checks: z.array(z.object({ stepId: z.string().max(300), kind: z.enum(["startup", "memory", "crash", "network", "permission", "lifecycle"]), status: z.enum(["passed", "failed", "unsupported", "error"]), startedAt: z.string().datetime(), finishedAt: z.string().datetime(), source: z.string().max(2000), metric: z.object({ name: z.string().max(100), value: z.number().finite(), unit: z.string().max(30), maximum: z.number().finite().optional(), includesDriverLatency: z.boolean().optional() }).strict().optional(), details: z.record(z.string(), z.unknown()).optional(), message: z.string().max(4000).optional() }).strict()).max(250),
  capabilities: z.array(z.object({ name: z.string().max(200), supported: z.boolean().nullable(), reason: z.string().max(2000).optional() }).strict()).max(50),
}).strict();
const mobileResultSchema = z.object({
  schemaVersion: z.number().int().min(1).max(100).optional(),
  driver: z.enum(["appium", "playwright-android"]).optional(),
  mode: z.enum(["web", "native"]).optional(),
  deviceKind: z.enum(["physical", "emulator", "simulator", "cloud"]).optional(),
  platform: z.enum(["android", "ios"]).optional(),
  deviceName: z.string().max(300).optional(),
  platformVersion: z.string().max(100).optional(),
  cohortKey: z.string().max(300).optional(),
  nativeQuality: nativeQualitySchema.optional(),
  actualDevice: z.record(z.string().max(100), mobileResultScalar).refine((device) => Object.keys(device).length <= 64, "actualDevice supports at most 64 fields.").optional(),
  evidenceErrors: z.array(z.string().max(2000)).max(100).optional(),
  cleanupErrors: z.array(z.string().max(2000)).max(100).optional(),
  cleanupRequired: z.boolean().optional(),
  error: z.string().max(4000).optional(),
}).passthrough();
function readMobileResult(raw: unknown): z.infer<typeof mobileResultSchema> {
  if (raw === undefined) return {};
  let serialized: string;
  try { serialized = JSON.stringify(raw); } catch { throw new HTTPException(400, { message: "mobileResult must contain serializable JSON." }); }
  if (Buffer.byteLength(serialized, "utf8") > 128 * 1024) throw new HTTPException(400, { message: "mobileResult exceeds its 128KB limit." });
  const parsed = mobileResultSchema.safeParse(raw);
  if (!parsed.success) throw new HTTPException(400, { message: `Invalid mobileResult: ${parsed.error.issues[0]?.message || "expected bounded diagnostic fields"}` });
  return parsed.data;
}


type ConnectorStepResultRow = {
  runId: string;
  stepIndex: number;
  stepId: string;
  action: string;
  selector: string;
  status: "passed" | "failed" | "healed" | "skipped";
  errorMessage: string | null;
  healedSelector: string | null;
  duration: number | null;
  apiResult: string | null;
  screenshotPath?: string | null;
};

/* ── POST /api/connectors/enroll ── */
connectorRoutes.post("/enroll", async (c) => {
  const body = await readJsonObject(c);
  const locationId = typeof body.locationId === "string" ? body.locationId.trim() : "";
  const enrollmentToken =
    typeof body.enrollmentToken === "string" ? body.enrollmentToken.trim() : "";
  const connectorName =
    typeof body.connectorName === "string" ? body.connectorName.trim().slice(0, 120) : null;

  if (!locationId || !enrollmentToken) {
    return c.json({ error: "locationId and enrollmentToken are required" }, 400);
  }

  const location = await prisma.privateLocation.findUnique({
    where: { id: locationId },
  });
  if (!location || !location.active) {
    return c.json({ error: "Invalid location" }, 404);
  }

  if (!tokenHashEquals(enrollmentToken, location.enrollmentTokenHash)) {
    return c.json({ error: "Invalid enrollment token" }, 401);
  }

  const connectorToken = generateOpaqueToken("qvloc_conn_");
  const now = new Date();
  const enrolled = await prisma.privateLocation.updateMany({
    where: {
      id: locationId, active: true, enrollmentTokenHash: location.enrollmentTokenHash,
      ...(isManagedRunner(location.workspaceId, locationId) ? { connectorTokenHash: null } : {}),
    },
    data: {
      connectorTokenHash: hashOpaqueToken(connectorToken),
      connectorName: connectorName || location.connectorName,
      status: "online",
      lastSeenAt: now,
    },
  });
  if (!enrolled.count) return c.json({ error: "Enrollment is no longer available for this runner." }, 409);

  return c.json({
    connectorToken,
    location: {
      id: location.id,
      name: location.name,
      userId: location.userId,
    },
    pollIntervalMs: 3000,
  });
});

/* ── POST /api/connectors/heartbeat ── */
connectorRoutes.post("/heartbeat", requireConnector, async (c) => {
  const locationId = c.get("connectorLocationId");
  const body = await readJsonObject(c);
  const connectorName =
    typeof body.connectorName === "string" ? body.connectorName.trim().slice(0, 120) : null;

  const updated = await prisma.privateLocation.update({
    where: { id: locationId },
    data: {
      status: "online",
      lastSeenAt: new Date(),
      ...(connectorName ? { connectorName } : {}),
    },
    select: {
      id: true,
      name: true,
      status: true,
      lastSeenAt: true,
      connectorName: true,
    },
  });
  return c.json(updated);
});

/* ── POST /api/connectors/jobs/claim ── */
connectorRoutes.post("/jobs/claim", requireConnector, async (c) => {
  const locationId = c.get("connectorLocationId");
  const workspaceId = c.get("connectorWorkspaceId");
  const managed = isManagedRunner(workspaceId, locationId);
  const hosted = isHosted();

  const body = await readJsonObject(c);
  const supportsMobile = body.mobile === true || body.mobileEnabled === true;
  const supportsEvidence = body.evidence === true;
  const supportsManagedData = body.managedData === true;
  if (managed !== (body.managedRunner === true) || (managed && (!supportsEvidence || body.hostedDeadline !== true))) {
    return c.json({ error: "Connector configuration does not match the assigned runner." }, 403);
  }
  const candidates = await prisma.run.findMany({
    where: {
      workspaceId, executionMode: "private", privateLocationId: locationId, status: "pending",
      ...(hosted ? { mobileTarget: null, browserCloudTarget: null, browser: "chromium" } : supportsMobile ? {} : { mobileTarget: null }),
    },
    orderBy: { createdAt: "asc" }, take: 25,
  });
  let pending: typeof candidates[number] | undefined;
  let deviceToken: string | undefined;
  let browserToken: string | undefined;
  let deadlineAt: Date | undefined;
  let managedData: ManagedRunData | null = null;
  for (const candidate of candidates) {
    const parameters = normalizeExecutionParameters(safeJson(candidate.parameters, {}));
    const options = parameters.__testimprint && typeof parameters.__testimprint === "object" ? parameters.__testimprint as Record<string, unknown> : {};
    if (options.managedData && (hosted || !supportsManagedData)) continue;
    let invalidManagedData = false;
    try {
      const owned = await claimTransaction(prisma, async (tx) => {
        const privateToken = !candidate.mobileTarget && supportsEvidence ? randomUUID() : undefined;
        const now = new Date();
        const claim = await tx.run.updateMany({ where: { id: candidate.id, workspaceId, privateLocationId: locationId, status: "pending", qualityFinalizedAt: null }, data: { status: "running", ...(privateToken ? { workerClaimToken: privateToken, workerClaimedAt: now, workerHeartbeatAt: now, workerLeaseExpiresAt: new Date(now.getTime() + CLAIM_LEASE_MS) } : {}) } });
        if (!claim.count) return null;
        const deadline = managed ? await reserveHostedRun(tx, workspaceId, candidate.id, now) : undefined;
        if (deadline && deadline.getTime() < now.getTime() + CLAIM_LEASE_MS) {
          await tx.run.update({ where: { id: candidate.id }, data: { workerLeaseExpiresAt: deadline } });
        }
        const lease = candidate.mobileTarget ? await acquireMobileRunLease(tx, candidate.id) : null;
        let data: ManagedRunData | null = null;
        if (!hosted) {
          try { data = await prepareRunData(tx, candidate.id); } catch (error) { invalidManagedData = !(error instanceof ManagedDataBusyError); throw error; }
        }
        await tx.privateLocation.update({
          where: { id: locationId },
          data: { status: "online", lastSeenAt: now },
        });
        return { run: candidate, token: lease?.token, privateToken, data, deadline };
      });
      if (owned) { pending = owned.run; deviceToken = owned.token; browserToken = owned.privateToken; managedData = owned.data; deadlineAt = owned.deadline; break; }
    } catch (error) {
      if (error instanceof HostedCapacityBusy) break;
      if (error instanceof MobileTargetChangedError || invalidManagedData) {
        await completeRunErrors(prisma, { where: { id: candidate.id, status: "pending", qualityFinalizedAt: null }, data: { status: "error", finishedAt: new Date(), qualityFinalizedAt: new Date(), metrics: JSON.stringify({ executionError: error instanceof HTTPException ? error.message : "Managed test data configuration is invalid." }) } });
        void emitRunCompleted(candidate.id);
      } else if (!(error instanceof HTTPException && error.status === 409)) throw error;
    }
  }
  if (!pending) return c.json({ job: null });

  let steps: FlowStep[] = [];
  let mobileTarget: FrozenMobileTarget | undefined;
  let mobileConnection: Awaited<ReturnType<typeof getMobileConnection>> | undefined;
  let definition: ReturnType<typeof readExecutionDefinition> = null;
  let environmentSnapshot = pending.environmentSnapshot;
  let environmentContext: EnvironmentContext | undefined;
  try {
    definition = readExecutionDefinition(pending.executionDefinition);
    if (!definition) {
      const frozen = await claimTransaction(prisma, async (tx) => {
        const snapshot = await freezeFlowDefinition(tx, pending.workspaceId, pending.flowId, pending.userId);
        const env = await freezeRunEnvironment(tx, pending.workspaceId, pending.environmentId, pending.targetUrl);
        await tx.run.update({ where: { id: pending.id }, data: { ...snapshot, environmentSnapshot: env } });
        return { ...snapshot, environmentSnapshot: env };
      });
      definition = readExecutionDefinition(frozen.executionDefinition);
      environmentSnapshot = frozen.environmentSnapshot;
    }
    if (!definition) throw new Error("Missing execution definition");
    if (!environmentSnapshot) {
      environmentSnapshot = await claimTransaction(prisma, async (tx) => {
        const snapshot = await freezeRunEnvironment(tx, pending.workspaceId, pending.environmentId, pending.targetUrl);
        await tx.run.update({ where: { id: pending.id }, data: { environmentSnapshot: snapshot } });
        return snapshot;
      });
    }
    const resolvedEnvironment = await loadEnvironmentContext(prisma, pending.environmentId, environmentSnapshot);
    environmentContext = resolvedEnvironment;
    const parameters = normalizeExecutionParameters(safeJson(pending.parameters, {}));
    steps = definition.steps.map((step) => applyEnvToStep(applyParametersToStep(step, parameters), resolvedEnvironment));
    if (managed) {
      assertManagedUrl(pending.targetUrl);
      assertManagedSteps(steps);
    }
    if (pending.mobileTarget) {
      mobileTarget = JSON.parse(pending.mobileTarget) as FrozenMobileTarget;
      if (mobileTarget.app?.kind === "local") mobileTarget = { ...mobileTarget, app: { ...mobileTarget.app, downloadPath: `/api/connectors/mobile/jobs/${pending.id}/app` } };
      mobileConnection = await getMobileConnection(prisma, pending.workspaceId, mobileTarget);
    }
  } catch {
    const failedId = pending.id;
    await claimTransaction(prisma, async (tx) => {
      const failedAt = new Date();
      const failed = await tx.run.updateMany({
        where: { id: failedId, status: "running", workerClaimToken: browserToken },
        data: { status: "error", finishedAt: failedAt, qualityFinalizedAt: failedAt, ...clearRunClaimData },
      });
      if (failed.count && managed) await finishHostedRun(tx, workspaceId, failedId, failedAt, true);
    });
    if (deviceToken) await claimTransaction(prisma, (tx) => releaseMobileRunLease(tx, pending!.id, deviceToken!));
    if (managedData) await claimTransaction(prisma, (tx) => requestRunDataCleanup(tx, pending!.id, managedData!.token));
    emitRunCompleted(pending.id);
    return c.json({ job: null });
  }

  return c.json({
    job: {
      runId: pending.id,
      ...(mobileTarget ? { mobileTarget, mobileConnection, claimToken: deviceToken } : {}),
      ...(browserToken ? { claimToken: browserToken, evidenceEnabled: true } : {}),
      ...(deadlineAt ? { deadlineAt: deadlineAt.toISOString() } : {}),
      ...(managedData ? { managedData } : {}),
      flowId: pending.flowId,
      flowName: definition?.flow.name ?? "Recorded flow",
      flowSource: "frozen",
      targetUrl: pending.targetUrl,
      browser: pending.browser,
      environment: pending.environment,
      steps,
      networkMocks: definition?.networkMocks ?? [],
      deviceConfig: pending.deviceConfig,
      deviceProfileKey: pending.deviceProfileKey,
      qualityPolicy: definition?.qualityPolicy,
      parameters: normalizeExecutionParameters(safeJson(pending.parameters, {})),
      contextVariables: environmentContext?.variables ?? {},
      secretValues: environmentContext?.secretValues ?? [],
    },
  });
});

/* ── POST /api/connectors/jobs/:runId/complete ── */
connectorRoutes.post("/jobs/:runId/complete", requireConnector, async (c) => {
  const locationId = c.get("connectorLocationId");
  const runId = c.req.param("runId");
  const body = await readJsonObject(c);

  const status =
    body.status === "passed" || body.status === "failed" || body.status === "error"
      ? body.status
      : null;
  if (!status) return c.json({ error: "status must be passed, failed, or error" }, 400);
  const mobileResult = readMobileResult(body.mobileResult);

  const run = await prisma.run.findFirst({
    where: { id: runId, workspaceId: c.get("connectorWorkspaceId"), privateLocationId: locationId, executionMode: "private" },
    select: {
      id: true,
      flowId: true,
      suiteId: true,
      suiteScheduleId: true,
      triggerSource: true,
      targetUrl: true,
      environment: true,
      browser: true,
      alertWebhookUrl: true,
      workspaceId: true,
      status: true,
      qualityFinalizedAt: true,
      parameters: true,
      executionDefinition: true,
      mobileTarget: true,
      mobileDeviceId: true,
      deviceSessionToken: true,
      deviceProfileKey: true,
      environmentSnapshot: true,
      environmentId: true,
      userId: true,
      workerClaimToken: true,
      workerLeaseExpiresAt: true,
    },
  });
  if (!run) return c.json({ error: "Run not found" }, 404);
  if (!run.mobileTarget && run.workerClaimToken && (body.claimToken !== run.workerClaimToken || !run.workerLeaseExpiresAt || run.workerLeaseExpiresAt <= new Date())) return c.json({ error: "Private execution lease was lost." }, 409);
  if (run.mobileTarget && (typeof body.claimToken !== "string" || body.claimToken !== run.deviceSessionToken)) return c.json({ error: "Mobile device lease is no longer owned by this completion." }, 409);
  if (run.qualityFinalizedAt) {
    return c.json({ id: runId, status: run.status, qualityVerdict: await getQualityVerdict(run.workspaceId, runId) });
  }
  if (run.status !== "running") return c.json({ error: "Run is not running" }, 409);
  const definition = readExecutionDefinition(run.executionDefinition);
  const envContext = await loadEnvironmentContext(prisma, run.environmentId, run.environmentSnapshot);
  const managedLease = await prisma.runDataLease.findUnique({ where: { runId } });
  if (managedLease) { const context = decodeManagedValue<{ secretValues: string[] }>(managedLease.encryptedContext); envContext.secretValues.push(...context.secretValues); }
  if (managedLease && status === "passed") {
    const ledger = safeJson<{ setup: string[]; cleanup: string[] }>(managedLease.ledger, { setup: [], cleanup: [] });
    if (managedLease.status !== "released" || ledger.setup.some((state) => state !== "succeeded") || ledger.cleanup.some((state) => state !== "succeeded")) return c.json({ error: "Managed setup and cleanup must be acknowledged before a passing run can complete." }, 409);
  }

  const rawStepResults: Array<Record<string, unknown>> = Array.isArray(body.stepResults)
    ? (body.stepResults as Array<Record<string, unknown>>)
    : [];
  const stepResults = rawStepResults
    .map((r: Record<string, unknown>, i: number) => {
      if (!r || typeof r !== "object") return null;
      const stepIndex =
        Number.isInteger(r.stepIndex)
          ? Number(r.stepIndex)
          : i;
      const stepId =
        typeof r.stepId === "string"
          ? r.stepId
          : `step-${stepIndex}`;
      const action =
        typeof r.action === "string"
          ? r.action
          : "unknown";
      const selector =
        typeof r.selector === "string"
          ? r.selector
          : "";
      const statusRaw = r.status;
      const stepStatus: ConnectorStepResultRow["status"] =
        statusRaw === "passed" ||
        statusRaw === "failed" ||
        statusRaw === "healed" ||
        statusRaw === "skipped"
          ? statusRaw
          : "failed";
      const errorMessage =
        typeof r.errorMessage === "string"
          ? redactApiEvidence(r.errorMessage, envContext.secretValues)
          : null;
      const healedSelector =
        typeof r.healedSelector === "string"
          ? r.healedSelector
          : null;
      const duration =
        Number.isInteger(r.duration)
          ? Number(r.duration)
          : null;
      return {
        runId,
        stepIndex,
        stepId,
        action,
        selector,
        status: stepStatus,
        errorMessage,
        healedSelector,
        duration,
        apiResult: r.apiResult && typeof r.apiResult === "object" && JSON.stringify(r.apiResult).length <= 1024 * 1024 ? redactApiEvidence(JSON.stringify(r.apiResult), envContext.secretValues) : null,
      };
    })
    .filter((r: ConnectorStepResultRow | null): r is ConnectorStepResultRow => !!r);

  if (run.mobileTarget || run.workerClaimToken) {
    if (!definition || stepResults.length > definition.steps.length || new Set(stepResults.map((row) => row.stepIndex)).size !== stepResults.length || stepResults.some((result) => result.stepId !== definition.steps[result.stepIndex]?.id || result.action !== definition.steps[result.stepIndex]?.action)) return c.json({ error: "Execution results must match the frozen execution definition." }, 400);
    if (status === "passed" && (stepResults.length !== definition.steps.length || stepResults.some((result) => !["passed", "healed"].includes(result.status)))) return c.json({ error: "A passing run requires all steps to pass." }, 400);
    for (const [stepIndex, step] of definition.steps.entries()) if (!stepResults.some((row) => row.stepIndex === stepIndex)) stepResults.push({ runId, stepIndex, stepId: step.id, action: step.action, selector: step.selector, status: "skipped", errorMessage: null, healedSelector: null, duration: 0, apiResult: null });
    stepResults.sort((left, right) => left.stepIndex - right.stepIndex);
    if (run.mobileTarget) {
    const ownedWrite = <T>(write: (tx: import("@prisma/client").Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(async (tx) => {
      if (!await tx.mobileDevice.count({ where: { id: run.mobileDeviceId!, ...mobileLeaseWhere(runId, String(body.claimToken)) } })) throw new HTTPException(409, { message: "Mobile device lease expired." });
      return write(tx);
    });
    const visuals = await mobileStepVisuals(run, String(body.claimToken), stepResults, ownedWrite);
    for (const result of stepResults) Object.assign(result, visuals.get(result.stepIndex) || {});
    }
  }
  const duration = Number.isInteger(body.duration) ? Number(body.duration) : null;
  const finishedAt = new Date();
  const policy = definition?.qualityPolicy ?? await getQualityPolicy(run.workspaceId);
  const parameters = normalizeExecutionParameters(safeJson(run.parameters, {}));
  const overrides = parameters.__testimprint && typeof parameters.__testimprint === "object"
    ? parameters.__testimprint as Record<string, unknown> : {};
  const metrics = body.metrics && typeof body.metrics === "object" && !Array.isArray(body.metrics)
    ? body.metrics as Record<string, unknown> : {};
  const accessibility = body.accessibility && typeof body.accessibility === "object" && !Array.isArray(body.accessibility)
    ? body.accessibility as Record<string, unknown> : {};

  const accepted = await prisma.$transaction(async (tx) => {
    if (run.mobileTarget && !await tx.mobileDevice.count({ where: { id: run.mobileDeviceId!, ...mobileLeaseWhere(runId, String(body.claimToken)) } })) throw new HTTPException(409, { message: "Mobile device lease expired before completion." });
    const completion = await tx.run.updateMany({
      where: { id: runId, status: "running", qualityFinalizedAt: null, ...(!run.mobileTarget && run.workerClaimToken ? { workerClaimToken: String(body.claimToken), workerLeaseExpiresAt: { gt: new Date() } } : {}) },
      data: {
        status, duration, finishedAt,
        metrics: JSON.stringify({
          ...metrics, required: policy.performanceEnabled || overrides.performance === true,
          security: run.mobileTarget ? undefined : securityForPolicy(policy, metrics.security),
        }),
        accessibility: JSON.stringify({ ...accessibility, required: policy.accessibilityEnabled || overrides.accessibility === true }),
        ...(run.mobileTarget ? { mobileResult: JSON.stringify(redactDiagnosticReport(mobileResult, envContext.secretValues)) } : {}),
      },
    });
    if (!completion.count) return false;
    if (isHosted()) await finishHostedRun(tx, run.workspaceId, runId, finishedAt);
    if (run.mobileTarget && mobileResult.cleanupRequired === true) await tx.mobileDevice.updateMany({ where: { id: run.mobileDeviceId!, leaseToken: String(body.claimToken) }, data: { enabled: false } });
    await tx.stepResult.deleteMany({ where: { runId } });
    if (stepResults.length > 0) {
      await tx.stepResult.createMany({ data: stepResults });
    }
    if (definition?.testCases.length) {
      const snapshots = definition.testCases;
      const existing = new Set((await tx.testCase.findMany({ where: { id: { in: snapshots.map((item) => item.id) }, workspaceId: run.workspaceId }, select: { id: true } })).map((item) => item.id));
      const data = snapshots.filter((item) => existing.has(item.id)).map((item) => ({ testCaseId: item.id, runId, status: status === "passed" ? "passed" : "failed", userId: run.userId, workspaceId: run.workspaceId, definitionRevisionId: item.definitionRevisionId, definitionSnapshot: item.definitionSnapshot }));
      if (data.length) await tx.testCaseResult.createMany({ data });
    }
    return true;
  });
  if (!accepted) return c.json({ error: "Run completion was already accepted" }, 409);
  if (managedLease) await prisma.$transaction((tx) => requestRunDataCleanup(tx, runId, managedLease.token));

  await completeQualityFinalization(runId);
  if (run.mobileTarget && run.deviceSessionToken) await prisma.$transaction((tx) => releaseMobileRunLease(tx, runId, run.deviceSessionToken!));
  await emitRunCompleted(runId);

  if (!isHosted() && run.alertWebhookUrl) {
    await postWebhookJson(run.alertWebhookUrl, {
      event: "run.completed",
      runId,
      flowId: run.flowId,
      suiteId: run.suiteId,
      suiteScheduleId: run.suiteScheduleId,
      triggerSource: run.triggerSource,
      status,
      duration,
      targetUrl: run.targetUrl,
      environment: run.environment,
      browser: run.browser,
      finishedAt: finishedAt.toISOString(),
    });
  }

  return c.json({ id: runId, status, qualityVerdict: await getQualityVerdict(run.workspaceId, runId) });
});
