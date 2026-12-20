import { normalizeExecutionParameters } from "../lib/product-namespace";
import { resolveBrowserCloudTarget } from "./browser-cloud";
import {assertBrowserJourneySupport} from "../lib/browser-cloud/context";
import { prisma } from "./db";
import { randomUUID } from "node:crypto";
import { launchRunWorker } from "./run-launcher";
import { isHosted } from "./deployment";
import { assertHostedTarget, assertHostedParameters, assertManagedSteps, assertManagedUrl, isManagedRunner, resolveRunnerLocation } from "./hosted-runners";
import { checkHostedRunQuota } from "./hosted-quotas";
import { assertRunnerLabTarget } from "./advanced-execution";
import { getQualityPolicy, safeJson } from "./quality-intelligence";
import { freezeFlowDefinition, freezeRunEnvironment } from "./definitions";
import { contextOptions, resolveDeviceProfile } from "./device-profiles";
import { freezeMobileTarget, mobileOptionsSchema } from "./device-lab";
import { readExecutionDefinition } from "./definitions";

type TriggerSource = "manual" | "schedule";
type ExecutionMode = "cloud" | "private";

export type LaunchSuiteRunsInput = {
  suiteId: string;
  userId: string;
  workspaceId: string;
  targetUrl: string;
  environment: string;
  browser: string;
  triggerSource: TriggerSource;
  executionMode?: ExecutionMode;
  privateLocationId?: string | null;
  suiteScheduleId?: string | null;
  alertWebhookUrl?: string | null;
  environmentId?: string | null;
  executionConfig?: Record<string, unknown> | null;
  commitSha?: string | null;
  repoSlug?: string | null;
  /** Hold cloud jobs until external check metadata is persisted. */
  deferLaunch?: boolean;
  testPlanId?: string | null;
  selectedFlowIds?: string[];
  selectionMetadata?: Record<string, unknown>;
};

export type LaunchSuiteRunsResult = {
  suiteId: string;
  batchId: string;
  runs: Array<{ id: string; flowId: string; matrixKey: string | null }>;
};

type SuiteExecutionConfig = {
  browsers?: string[];
  environmentIds?: string[];
  deviceProfileIds?: string[];
  browserCloudTargetIds?: string[];
  mobileDeviceIds?: string[];
  mobileMode?: "web" | "native";
  appBuildId?: string;
  mobileOptions?: Record<string, unknown>;
  dataSetId?: string;
  parameters?: Record<string, unknown>;
  maxAttempts?: number;
  maxRuns?: number;
  accessibility?: boolean;
  performance?: boolean;
  quarantineFlaky?: boolean;
};

const SUPPORTED_BROWSERS = new Set(["chromium", "firefox", "webkit"]);
const ABSOLUTE_MAX_MATRIX_RUNS = 250;

function normalizeExecutionConfig(value: unknown): SuiteExecutionConfig {
  const config = value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
  return {
    browsers: Array.isArray(config.browsers)
      ? [...new Set(config.browsers.filter(
          (item): item is string => typeof item === "string" && SUPPORTED_BROWSERS.has(item),
        ))]
      : undefined,
    environmentIds: Array.isArray(config.environmentIds)
      ? [...new Set(config.environmentIds.filter(
          (item): item is string => typeof item === "string" && item.length > 0,
        ))]
      : undefined,
    deviceProfileIds: Array.isArray(config.deviceProfileIds)
      ? [...new Set(config.deviceProfileIds.filter((item): item is string => typeof item === "string" && item.length > 0))]
      : undefined,
    browserCloudTargetIds: Array.isArray(config.browserCloudTargetIds)?[...new Set(config.browserCloudTargetIds.filter((id):id is string=>typeof id==="string"&&id.length>0))]:undefined,
    mobileDeviceIds: Array.isArray(config.mobileDeviceIds) ? [...new Set(config.mobileDeviceIds.filter((id): id is string => typeof id === "string" && id.length > 0))] : undefined,
    mobileMode: config.mobileMode === "native" || config.mobileMode === "web" ? config.mobileMode : undefined,
    appBuildId: typeof config.appBuildId === "string" ? config.appBuildId : undefined,
    mobileOptions: config.mobileOptions && typeof config.mobileOptions === "object" && !Array.isArray(config.mobileOptions) ? mobileOptionsSchema.parse(config.mobileOptions) : undefined,
    dataSetId: typeof config.dataSetId === "string"
      ? config.dataSetId
      : typeof config.datasetId === "string"
        ? config.datasetId
        : undefined,
    parameters: config.parameters && typeof config.parameters === "object" && !Array.isArray(config.parameters)
      ? normalizeExecutionParameters(config.parameters)
      : undefined,
    maxAttempts: Number.isInteger(config.maxAttempts)
      ? Math.min(Math.max(Number(config.maxAttempts), 1), 10)
      : Number.isInteger(config.retryLimit)
        ? Math.min(Math.max(Number(config.retryLimit) + 1, 1), 10)
        : undefined,
    maxRuns: Number.isInteger(config.maxRuns)
      ? Math.min(Math.max(Number(config.maxRuns), 1), ABSOLUTE_MAX_MATRIX_RUNS)
      : undefined,
    accessibility: typeof config.accessibility === "boolean" ? config.accessibility : undefined,
    performance: typeof config.performance === "boolean" ? config.performance : undefined,
    quarantineFlaky: typeof config.quarantineFlaky === "boolean" ? config.quarantineFlaky : undefined,
  };
}

export class SuiteRunLaunchError extends Error {
  status: 400 | 404 | 422;

  constructor(status: 400 | 404 | 422, message: string) {
    super(message);
    this.status = status;
    this.name = "SuiteRunLaunchError";
  }
}

export async function launchSuiteRuns({
  suiteId,
  userId,
  workspaceId,
  targetUrl,
  environment,
  browser,
  triggerSource,
  executionMode = "cloud",
  privateLocationId,
  suiteScheduleId,
  alertWebhookUrl,
  environmentId,
  executionConfig,
  commitSha,
  repoSlug,
  deferLaunch = false,
  testPlanId,
  selectedFlowIds,
  selectionMetadata,
}: LaunchSuiteRunsInput): Promise<LaunchSuiteRunsResult> {
  const suite = await prisma.suite.findFirst({
    where: { id: suiteId, workspaceId },
    include: {
      suiteFlows: {
        select: { flowId: true },
        orderBy: { position: "asc" },
      },
    },
  });

  if (!suite) throw new SuiteRunLaunchError(404, "Suite not found");
  if (testPlanId && !(await prisma.testPlan.findFirst({ where: { id: testPlanId, workspaceId, suiteId }, select: { id: true } }))) {
    throw new SuiteRunLaunchError(404, "Test plan was not found for this workspace and suite");
  }
  if (suite.suiteFlows.length === 0) {
    throw new SuiteRunLaunchError(400, "Suite has no flows");
  }
  if (selectedFlowIds !== undefined) {
    const selected = new Set(selectedFlowIds);
    if (!selected.size || selected.size !== selectedFlowIds.length || [...selected].some((id) => !suite.suiteFlows.some((item) => item.flowId === id))) throw new SuiteRunLaunchError(400, "Selected tests must be a nonempty, unique subset of this suite.");
    suite.suiteFlows = suite.suiteFlows.filter((item) => selected.has(item.flowId));
  }

  const savedConfig = safeJson<Record<string, unknown>>(suite.executionConfig, {});
  if (isHosted()) {
    assertHostedTarget({ browser, alertWebhookUrl });
    assertHostedTarget(savedConfig);
    assertHostedTarget(executionConfig ?? {});
    privateLocationId = resolveRunnerLocation(workspaceId, privateLocationId);
    executionMode = "private";
  }
  const suiteConfig = normalizeExecutionConfig(savedConfig);
  if (await prisma.flow.count({ where: { workspaceId, id: { in: suite.suiteFlows.map((item) => item.flowId) }, externalTestKey: { not: null } } })) throw new SuiteRunLaunchError(422, "This suite includes external tests. Run them in their framework and upload a report.");
  const overrideConfig = normalizeExecutionConfig(executionConfig);
  const config: SuiteExecutionConfig = {
    ...suiteConfig,
    ...Object.fromEntries(
      Object.entries(overrideConfig).filter(([, value]) => value !== undefined),
    ),
  };

  const requestedEnvironmentIds = config.environmentIds?.length
    ? config.environmentIds
    : environmentId
      ? [environmentId]
      : [];
  const resolvedEnvironments = requestedEnvironmentIds.length
    ? await prisma.environment.findMany({
        where: { id: { in: requestedEnvironmentIds }, workspaceId },
        select: { id: true, name: true, baseUrl: true },
      })
    : [];
  if (resolvedEnvironments.length !== requestedEnvironmentIds.length) {
    throw new SuiteRunLaunchError(404, "One or more environments were not found");
  }
  const mobileIds = config.mobileDeviceIds || [];
  const cloudIds=config.browserCloudTargetIds||[];
  if(cloudIds.length&&(mobileIds.length||executionMode!=="cloud"))throw new SuiteRunLaunchError(400,"Desktop BrowserStack targets cannot combine with mobile devices or private runners.");
  const mobileMode = config.mobileMode || "web";
  const environmentTargets = resolvedEnvironments.length
    ? requestedEnvironmentIds.map((id) => resolvedEnvironments.find((item) => item.id === id)!)
    : [{ id: null, name: environment || "device", baseUrl: targetUrl || (mobileIds.length && mobileMode === "native" ? `native://${config.appBuildId || "application"}` : "") }];
  if (environmentTargets.some((target) => !target.baseUrl)) {
    throw new SuiteRunLaunchError(400, "A target URL or execution-profile environment is required");
  }

  const browsers = mobileIds.length || cloudIds.length ? [browser] : config.browsers?.length ? config.browsers : [browser];
  const deviceProfiles = await Promise.all((!mobileIds.length && config.deviceProfileIds?.length ? config.deviceProfileIds : [undefined]).map((id) => resolveDeviceProfile(prisma, workspaceId, id)));
  if (browsers.includes("firefox") && deviceProfiles.some((profile) => contextOptions(profile.deviceConfig).isMobile)) {
    throw new SuiteRunLaunchError(400, "Firefox does not support mobile emulation. Choose Chromium or WebKit for mobile profiles.");
  }
  const dataSet = config.dataSetId
    ? await prisma.testDataSet.findFirst({
        where: { id: config.dataSetId, workspaceId },
        select: { rows: true },
      })
    : null;
  if (config.dataSetId && !dataSet) {
    throw new SuiteRunLaunchError(404, "Test data set not found");
  }
  const dataRows = dataSet
    ? safeJson<Array<Record<string, unknown>>>(dataSet.rows, [])
    : [{}];
  if (dataRows.length === 0) dataRows.push({});

  const managed = isManagedRunner(workspaceId, privateLocationId);
  if (managed) for (const target of environmentTargets) assertManagedUrl(target.baseUrl);
  if (isHosted()) for (const row of dataRows) assertHostedParameters(row);
  const policy = await getQualityPolicy(workspaceId);
  const maxAttempts = managed ? 1 : config.maxAttempts ?? Math.min(policy.retryLimit + 1, 10);
  const plannedCount = suite.suiteFlows.length * environmentTargets.length * browsers.length * dataRows.length * deviceProfiles.length * Math.max(1, mobileIds.length) * Math.max(1,cloudIds.length);
  const matrixLimit = config.maxRuns ?? ABSOLUTE_MAX_MATRIX_RUNS;
  if (plannedCount > matrixLimit || plannedCount > ABSOLUTE_MAX_MATRIX_RUNS) {
    throw new SuiteRunLaunchError(
      400,
      `Execution matrix would create ${plannedCount} runs; the configured limit is ${Math.min(matrixLimit, ABSOLUTE_MAX_MATRIX_RUNS)}.`,
    );
  }

  let resolvedPrivateLocationId: string | null = null;
  if (executionMode === "private" && !mobileIds.length) {
    if (!privateLocationId) {
      throw new SuiteRunLaunchError(400, "privateLocationId is required for private execution");
    }
    const location = await prisma.privateLocation.findFirst({
      where: { id: privateLocationId, workspaceId, active: true },
      select: { id: true, status: true, name: true, capabilities: true, maxConcurrency: true, currentJobs: true },
    });
    if (!location) {
      throw new SuiteRunLaunchError(404, "Private location not found");
    }
    // Refuse to dispatch into a dead connector. Without this, the scheduler
    // will quietly stack pending runs that nothing will ever claim — exactly
    // the bug that filled the queue with 130+ stuck rows.
    if (location.status !== "online") {
      throw new SuiteRunLaunchError(
        400,
        `Private connector "${location.name}" is offline — skipping dispatch.`,
      );
    }
    const capabilities = safeJson<string[]>(location.capabilities, []);
    const unsupported = browsers.filter(
      (candidate) => capabilities.length > 0 && !capabilities.includes(candidate) && !capabilities.includes(`browser:${candidate}`),
    );
    if (unsupported.length > 0) {
      throw new SuiteRunLaunchError(
        400,
        `Private connector "${location.name}" does not support: ${unsupported.join(", ")}.`,
      );
    }
    if (location.currentJobs >= location.maxConcurrency) {
      throw new SuiteRunLaunchError(400, `Private connector "${location.name}" is at capacity.`);
    }
    resolvedPrivateLocationId = location.id;
  }

  const matrix = suite.suiteFlows.flatMap((sf) =>
    environmentTargets.flatMap((target) =>
      browsers.flatMap((matrixBrowser) =>
        deviceProfiles.flatMap((deviceProfile) => (mobileIds.length ? mobileIds : [null]).flatMap((mobileDeviceId) => (cloudIds.length?cloudIds:[null]).flatMap(browserCloudTargetId=>dataRows.map((row, rowIndex) => ({ sf, target, matrixBrowser, row, rowIndex, deviceProfile, mobileDeviceId,browserCloudTargetId }))))) ,
      ),
    ),
  );

  const suiteBatchId = randomUUID();
  const runs = await prisma.$transaction(async (tx) => {
    if (managed) await checkHostedRunQuota(workspaceId, matrix.length, tx);
    const definitions = new Map<string, Awaited<ReturnType<typeof freezeFlowDefinition>>>();
    const environments = new Map<string, string>();
    const created = [];
    const mobileTargets = new Map<string, Awaited<ReturnType<typeof freezeMobileTarget>>>();
    for (const { sf, target, matrixBrowser, row, rowIndex, deviceProfile, mobileDeviceId,browserCloudTargetId } of matrix) {
      let frozen = definitions.get(sf.flowId);
      if (!frozen) { frozen = await freezeFlowDefinition(tx, workspaceId, sf.flowId, userId); definitions.set(sf.flowId, frozen); }
      const steps = readExecutionDefinition(frozen.executionDefinition)!.steps;
      if (managed) assertManagedSteps(steps);
      try { assertRunnerLabTarget(readExecutionDefinition(frozen.executionDefinition)!, { executionMode, mobile: Boolean(mobileDeviceId) }); } catch (error) { throw new SuiteRunLaunchError(400, error instanceof Error ? error.message : "Unsupported advanced target."); }
      if (!mobileDeviceId && steps.some((step) => step.action === "mobile")) throw new SuiteRunLaunchError(400, "Choose Device Lab targets for suites containing mobile steps.");
      if (mobileDeviceId && mobileMode === "native" && steps.some((step) => !["mobile", "api"].includes(step.action))) throw new SuiteRunLaunchError(400, "Native matrices use mobile and API steps; use web mode for browser flows.");
      const cloud=browserCloudTargetId?await resolveBrowserCloudTarget(tx,workspaceId,{targetId:browserCloudTargetId,browser:matrixBrowser,deviceConfig:deviceProfile.deviceConfig}):undefined;
      try{assertBrowserJourneySupport(steps,{browser:cloud?.browser||matrixBrowser,executionMode,mobile:Boolean(mobileDeviceId)});}catch(error){throw new SuiteRunLaunchError(400,error instanceof Error?error.message:'Unsupported browser context target.');}
      let mobile = mobileDeviceId ? mobileTargets.get(mobileDeviceId) : undefined;
      if (mobileDeviceId && !mobile) { mobile = await freezeMobileTarget(tx, workspaceId, { deviceId: mobileDeviceId, mode: mobileMode, appBuildId: config.appBuildId, options: config.mobileOptions }, userId); mobileTargets.set(mobileDeviceId, mobile); }
      const environmentKey = target.id ?? "adhoc";
      let environmentSnapshot = environments.get(environmentKey);
      if (environmentSnapshot === undefined) { environmentSnapshot = await freezeRunEnvironment(tx, workspaceId, target.id, target.baseUrl); environments.set(environmentKey, environmentSnapshot); }
      created.push(await tx.run.create({
        data: {
          flowId: sf.flowId,
          suiteId,
          suiteBatchId,
          suiteScheduleId: suiteScheduleId ?? null,
          userId,
          workspaceId,
          environmentId: target.id,
          targetUrl: target.baseUrl,
          environment: target.name,
          browser: matrixBrowser,
          triggerSource,
          executionMode,
          privateLocationId: resolvedPrivateLocationId,
          alertWebhookUrl: alertWebhookUrl ?? null,
          status: deferLaunch ? "preparing" : "pending",
          commitSha: commitSha ?? null,
          repoSlug: repoSlug ?? null,
          maxAttempts,
          ...frozen,
          ...deviceProfile,
          environmentSnapshot,
          testPlanId: testPlanId ?? null,
          parameters: JSON.stringify({
            ...(config.parameters ?? {}),
            ...row,
            __testimprint: {
              ...(config.parameters?.__testimprint && typeof config.parameters.__testimprint === "object" && !Array.isArray(config.parameters.__testimprint) ? Object.fromEntries(Object.entries(config.parameters.__testimprint).filter(([key]) => key !== "impactSelection")) : {}),
              accessibility: config.accessibility ?? false,
              performance: config.performance ?? false,
              quarantineFlaky: config.quarantineFlaky ?? false,
              ...(selectionMetadata ? { impactSelection: selectionMetadata } : {}),
            },
          }),
          matrixKey: `${target.id ?? "adhoc"}:${mobile ? mobile.deviceProfileKey : cloud ? cloud.deviceProfileKey : `${matrixBrowser}:${deviceProfile.deviceProfileKey}`}:row-${rowIndex + 1}`,
          ...(mobile ? { ...mobile, deviceProfileId: null, browser: JSON.parse(mobile.mobileTarget).platform === "ios" ? "webkit" : "chromium" } : {}),
          ...(cloud||{}),
        },
      }));
    }
    return created;
  }, { timeout: 30_000 });

  if (!deferLaunch) for (const run of runs) if (run.executionMode === "cloud") launchRunWorker(run.id);

  return {
    suiteId,
    batchId: suiteBatchId,
    runs: runs.map((run) => ({ id: run.id, flowId: run.flowId, matrixKey: run.matrixKey })),
  };
}
