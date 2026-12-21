import { normalizeExecutionParameters } from "../product-namespace";
/**
 * Flow runner - executed as a child process.
 * Usage: npx tsx src/lib/runner/execute.ts <runId>
 */
import { chromium, firefox, webkit, type BrowserType, type Browser, type Page } from "playwright";
import { type Prisma } from "@prisma/client";
import { createRuntimePrismaClient } from "../../server/platform-runner-env";
import { canHealSelector } from "./assertions";
import { createRunnerContext, executeStep, executeStepWithSelector, collectSensitiveStepSelectors } from "./step-executor";
import { suggestSelector, HEAL_CONFIDENCE_THRESHOLD } from "./healer";
import { emitRunCompleted, emitHealSuggested } from "../../server/events/hooks";
import {
  applyEnvToStep,
  loadEnvironmentContext,
  maskRunOutput,
  rebaseUrl,
} from "./environment-context";
import { writeStepScreenshot, writeStepDiff, deleteStoredImage } from "../../server/screenshot-storage";
import { findBaselineDetailsForStep, diffAgainstBaseline } from "../../server/visual-diff";
import type { FlowStep } from "./types";
import { assertAdvancedExecutionSupport } from "./advanced-types";
import { resolveNetworkMockVariables } from "./advanced-network";
import type { RunnerLabResources } from "./advanced-types";
import { redactDiagnosticReport } from "../snapshots";
import {
  applyParametersToStep,
  installNetworkMocks,
  installPerformanceObservers,
} from "./runner-plan";
import {
  completeQualityFinalization,
  getQualityPolicy,
  safeJson,
} from "../../server/quality-intelligence";
import { beginClaimedRun, claimSpecificRun, clearRunClaimData, refreshRunLease, runClaimWhere, withRunClaimWrite } from "../../server/run-queue";
import { createBrowserEvidenceRecorder } from "./evidence-recorder";
import { persistRunObservation } from "../../server/run-observations";
import { acknowledgeRunDataAction, finishRunDataCleanup, prepareRunData, requestRunDataCleanup } from "../../server/managed-data";
import { runManagedDataPhase, type ManagedRunData } from "./managed-data";
import { createRunDebugger } from "./debug-control";
import { prepareBrowserStep, browserPageFor, closeBrowserJourney, browserScope, browserScreenshotMasks } from "../browser-cloud/context";
import { closeWebAuthn } from "../browser-cloud/webauthn";
import { openBrowserCloudTarget, recordBrowserCloudSession, reconcileBrowserCloudRun } from "../../server/browser-cloud";
import { connectBrowserStack, readBrowserStackSession } from "../browser-cloud/browserstack";
import { createRunObserver } from "./run-observability";
import { createRunSecurityCollector } from "./security-coverage";
import { observeSecurityDocuments } from "./security-documents";

let activeClaim: { runId: string; token: string } | null = null;
let activeBrowser: { close(): Promise<void> } | undefined;
let workerHeartbeat: ReturnType<typeof setInterval> | undefined;
let activeManagedData: ManagedRunData | null = null;
function stopWorkerHeartbeat() {
  if (workerHeartbeat) clearInterval(workerHeartbeat);
  workerHeartbeat = undefined;
}

function claimedWrite<T>(write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  if (!activeClaim) throw new Error("Worker has no run claim.");
  return withRunClaimWrite(activeClaim.runId, activeClaim.token, write);
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    stopWorkerHeartbeat();
    void Promise.allSettled([activeBrowser?.close(), prisma.$disconnect()]).finally(() => process.exit(0));
  });
}

async function failClaimedRun(error: unknown) {
  if (!activeClaim) return;
  stopWorkerHeartbeat();
  if (activeManagedData) await prisma.$transaction((tx) => requestRunDataCleanup(tx, activeManagedData!.runId, activeManagedData!.token));
  const updated = await prisma.run.updateMany({
    where: runClaimWhere(activeClaim.runId, activeClaim.token),
    data: {
      status: "error", finishedAt: new Date(), qualityFinalizedAt: new Date(),
      metrics: JSON.stringify({ executionError: error instanceof Error ? error.message : String(error) }),
      ...clearRunClaimData,
    },
  });
  if (updated.count) await emitRunCompleted(activeClaim.runId);
}
import { postWebhookJson } from "../../server/webhook";
import { launchRunWorker } from "../../server/run-launcher";
import { freezeFlowDefinition, freezeRunEnvironment, readExecutionDefinition } from "../../server/definitions";
import { contextOptions } from "../../server/device-profiles";
import { executeApiStep, redactApiEvidence } from "./api-steps";
import { collectRunQuality } from "./runner-quality";

const prisma = createRuntimePrismaClient();

/**
 * Capture a PNG of the current viewport, persist it, and pixel-diff against
 * the matching step on the most recent passing run. Returns the persistence
 * fields the caller writes onto the StepResult row. Best-effort: any error
 * (capture, diff, write) yields a partial result rather than failing the run.
 */
async function captureAndDiffStep(
  page: Page,
  flowId: string,
  workspaceId: string,
  runId: string,
  stepId: string,
  stepIndex: number,
  environment: string,
  browser: string,
  retentionDays: number,
  deviceProfileKey: string,
  sensitiveSelectors: string[] = [],
): Promise<{
  screenshotPath: string | null;
  diffPixels: number | null;
  diffPercent: number | null;
  diffPath: string | null;
}> {
  let png: Buffer | null = null;
  try {
    png = await page.screenshot({ type: "png", fullPage: false, timeout: 5_000, mask: browserScreenshotMasks(page,sensitiveSelectors), maskColor: "#000000" });
  } catch (err) {
    console.warn(`[runner] step ${stepIndex} png capture failed:`, err instanceof Error ? err.message : err);
    return { screenshotPath: null, diffPixels: null, diffPercent: null, diffPath: null };
  }

  let screenshotPath: string | null = null;
  try {
    const written = await writeStepScreenshot(workspaceId, runId, stepIndex, png, activeClaim?.token);
    screenshotPath = written.relPath;
    await claimedWrite((tx) => tx.artifact.upsert({
      where: { provider_key: { provider: written.provider, key: written.key } },
      update: {
        byteSize: written.byteSize,
        checksum: written.checksum,
        expiresAt: new Date(Date.now() + retentionDays * 86_400_000),
      },
      create: {
        workspaceId,
        runId,
        provider: written.provider,
        key: written.key,
        category: "screenshot",
        mimeType: "image/png",
        byteSize: written.byteSize,
        checksum: written.checksum,
        metadata: JSON.stringify({ stepIndex, stepId }),
        expiresAt: new Date(Date.now() + retentionDays * 86_400_000),
      },
    }));
  } catch (err) {
    if (screenshotPath && isQuotaFailure(err)) {
      await deleteStoredImage(screenshotPath).catch(() => {});
      screenshotPath = null;
    }
    console.warn(`[runner] step ${stepIndex} screenshot persist failed:`, err instanceof Error ? err.message : err);
    return { screenshotPath: null, diffPixels: null, diffPercent: null, diffPath: null };
  }

  let baseline: Awaited<ReturnType<typeof findBaselineDetailsForStep>> = null;
  try {
    baseline = await findBaselineDetailsForStep(
      flowId,
      workspaceId,
      runId,
      stepId,
      stepIndex,
      environment,
      browser,
      deviceProfileKey,
    );
  } catch {
    // Treat lookup errors as "no baseline" — diff is best-effort.
  }

  const diff = await diffAgainstBaseline(
    png,
    baseline?.path ?? null,
    baseline?.ignoreRegions ?? [],
  );
  if (diff.kind !== "ok") {
    return { screenshotPath, diffPixels: null, diffPercent: null, diffPath: null };
  }

  let diffPath: string | null = null;
  try {
    const written = await writeStepDiff(workspaceId, runId, stepIndex, diff.diffPng, activeClaim?.token);
    diffPath = written.relPath;
    await claimedWrite((tx) => tx.artifact.upsert({
      where: { provider_key: { provider: written.provider, key: written.key } },
      update: {
        byteSize: written.byteSize,
        checksum: written.checksum,
        expiresAt: new Date(Date.now() + retentionDays * 86_400_000),
      },
      create: {
        workspaceId,
        runId,
        provider: written.provider,
        key: written.key,
        category: "visual-diff",
        mimeType: "image/png",
        byteSize: written.byteSize,
        checksum: written.checksum,
        metadata: JSON.stringify({ stepIndex, stepId }),
        expiresAt: new Date(Date.now() + retentionDays * 86_400_000),
      },
    }));
  } catch (err) {
    if (diffPath && isQuotaFailure(err)) {
      await deleteStoredImage(diffPath).catch(() => {});
      diffPath = null;
    }
    console.warn(`[runner] step ${stepIndex} diff persist failed:`, err instanceof Error ? err.message : err);
  }

  return {
    screenshotPath,
    diffPixels: diff.pixelsChanged,
    diffPercent: diff.percentChanged,
    diffPath,
  };
}

async function main() {
  const runId = process.argv[2];
  if (!runId) {
    console.error("Usage: npx tsx src/lib/runner/execute.ts <runId>");
    process.exit(1);
  }

  const run = await prisma.run.findUnique({
    where: { id: runId },
  });

  if (!run) {
    console.error(`Run ${runId} not found`);
    process.exit(1);
  }

  const token = process.env.TESTIMPRINT_RUN_CLAIM_TOKEN || (await claimSpecificRun(runId))?.token;
  if (!token || !(await beginClaimedRun(runId, token))) {
    console.log(`Run ${runId} is already claimed, finished, or waiting for capacity.`);
    await prisma.$disconnect();
    return;
  }
  activeClaim = { runId, token };
  workerHeartbeat = setInterval(() => {
    void refreshRunLease(runId, token).then((owned) => {
      if (!owned) { console.error(`Run ${runId} worker lease was lost.`); process.exit(1); }
    }).catch((error) => { console.error("Worker heartbeat failed:", error); process.exit(1); });
  }, 10_000);
  workerHeartbeat.unref();

  let rawSteps: FlowStep[] = [];
  let networkMocks = [];
  let definition: ReturnType<typeof readExecutionDefinition> = null;
  let environmentSnapshot = run.environmentSnapshot;
  try {
    definition = readExecutionDefinition(run.executionDefinition);
    if (!definition) {
      definition = await claimedWrite(async (tx) => {
        const frozen = await freezeFlowDefinition(tx, run.workspaceId, run.flowId, run.userId);
        if (!environmentSnapshot) environmentSnapshot = await freezeRunEnvironment(tx, run.workspaceId, run.environmentId, run.targetUrl);
        await tx.run.update({ where: { id: runId }, data: { ...frozen, environmentSnapshot } });
        return readExecutionDefinition(frozen.executionDefinition);
      });
    }
    if (!definition) throw new Error("Missing execution definition");
    if (!environmentSnapshot) {
      environmentSnapshot = await claimedWrite(async (tx) => {
        const snapshot = await freezeRunEnvironment(tx, run.workspaceId, run.environmentId, run.targetUrl);
        await tx.run.update({ where: { id: runId }, data: { environmentSnapshot: snapshot } });
        return snapshot;
      });
    }
    rawSteps = definition.steps;
    assertAdvancedExecutionSupport(rawSteps, { executionMode: run.executionMode });
    networkMocks = definition.networkMocks;
  } catch {
    await failClaimedRun(new Error("Failed to parse flow steps"));
    console.error("Failed to parse flow steps");
    process.exit(1);
  }

  // Resolve environment-scoped variables and the base URL the run targets.
  // For ad-hoc runs (no environmentId), context is empty and steps run against
  // the recorded URLs as-is.
  const envContext = await loadEnvironmentContext(prisma, run.environmentId, environmentSnapshot);
  activeManagedData = await claimedWrite((tx) => prepareRunData(tx, runId));
  const parameters = normalizeExecutionParameters(safeJson(run.parameters, {}));
  const executionOverrides = parameters.__testimprint && typeof parameters.__testimprint === "object"
    ? parameters.__testimprint as Record<string, unknown>
    : {};
  const steps: FlowStep[] = rawSteps.map((step) =>
    applyEnvToStep(applyParametersToStep(step, parameters), envContext),
  );
  const startUrl = envContext.baseUrl
    ? rebaseUrl(rawSteps[0]?.url || run.targetUrl, envContext)
    : run.targetUrl;

  const startTime = Date.now();
  let browser:Browser|undefined;
  const cloudTarget=run.browserCloudTarget?openBrowserCloudTarget(run.browserCloudTarget):undefined;
  let allPassed = true;
  const qualityPolicy = definition?.qualityPolicy ?? await getQualityPolicy(run.workspaceId);
  const security = createRunSecurityCollector(qualityPolicy, run.flowId);
  let finishSecurity: ReturnType<typeof observeSecurityDocuments> | undefined;
  let metrics: Record<string, unknown> = { required: qualityPolicy.performanceEnabled || executionOverrides.performance === true };
  let accessibility: Record<string, unknown> = { required: qualityPolicy.accessibilityEnabled || executionOverrides.accessibility === true };
  const hasBrowserSteps = steps.some((step) => step.action !== "api");
  const runnerContext = createRunnerContext({
    security,
    requestDelayMs: Math.min(2000, Math.max(0, Number(executionOverrides.latencyMs) || 0)),
    workspaceId: run.workspaceId, runId, advancedResults: {}, runnerLab: (definition as { runnerLab?: RunnerLabResources }).runnerLab,
    vars: { ...envContext.variables, ...Object.fromEntries(Object.entries(parameters).filter(([name, value]) => name !== "__testimprint" && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")).map(([name, value]) => [name, String(value)])), ...activeManagedData?.variables },
    secretValues: [...envContext.secretValues, ...(activeManagedData?.secretValues || [])], targetUrl: startUrl, allowPrivateApi: run.executionMode === "private",
  });
  if(cloudTarget) runnerContext.secretValues.push(cloudTarget.credentials.username,cloudTarget.credentials.accessKey,encodeURIComponent(cloudTarget.credentials.accessKey));
  let recorder: ReturnType<typeof createBrowserEvidenceRecorder> | undefined;
  const debuggerControl = createRunDebugger({ runId, workspaceId: run.workspaceId, claimToken: token, secretValues: () => runnerContext.secretValues, sensitiveSelectors: () => runnerContext.sensitiveSelectors || [] });
  let observer: Awaited<ReturnType<typeof createRunObserver>> | undefined;
  if (!hasBrowserSteps) recorder = createBrowserEvidenceRecorder(undefined, { startedAt: startTime, secrets: () => runnerContext.secretValues, emit: async (evidence) => { await persistRunObservation(runId, run.workspaceId, token, evidence, runnerContext.secretValues, claimedWrite); } });
  const acknowledgeData = (phase: "setup" | "cleanup") => (index: number, result: import("./managed-data").ManagedDataActionResult) => claimedWrite((tx) => acknowledgeRunDataAction(tx, runId, activeManagedData!.token, phase, index, result));

  try {
    if (activeManagedData) await runManagedDataPhase({ phase: "setup", data: activeManagedData, context: runnerContext, onAction: acknowledgeData("setup") });
    let page: Page | undefined;
    if (hasBrowserSteps) {
      const browserTypes: Record<string, BrowserType> = { chromium, firefox, webkit };
      browser = cloudTarget ? await connectBrowserStack(cloudTarget, `${run.flowId} · ${runId}`) : await (browserTypes[run.browser] ?? chromium).launch({ headless: true });
      activeBrowser = browser;
      const context = await browser.newContext({ ...contextOptions(run.deviceConfig), ...(activeManagedData?.storageState ? { storageState: activeManagedData.storageState } : {}) });
      if (security) finishSecurity = observeSecurityDocuments(context, security);
      recorder = createBrowserEvidenceRecorder(context, { startedAt: startTime, secrets: () => runnerContext.secretValues, sensitiveSelectors: () => runnerContext.sensitiveSelectors || [], scope: page=>browserScope(page,runnerContext), emit: async (evidence) => { await persistRunObservation(runId, run.workspaceId, token, evidence, runnerContext.secretValues, claimedWrite); } });
      runnerContext.browser = browser;
      runnerContext.actorContextOptions = contextOptions(run.deviceConfig);
      runnerContext.networkMockController = await installNetworkMocks(context, resolveNetworkMockVariables(networkMocks, runnerContext.vars));
      observer = await createRunObserver(context, { runId, workspaceId: run.workspaceId, claimToken: token, flowId: run.flowId, attempt: run.attempt, browser: run.browser, secretValues: () => runnerContext.secretValues, retentionDays: qualityPolicy.retentionDays, latencyMs: Number(executionOverrides.latencyMs) || 0 });
      page = await context.newPage();
      if(cloudTarget){const sessionId=await readBrowserStackSession(page);await claimedWrite(tx=>recordBrowserCloudSession(tx,run.workspaceId,runId,cloudTarget,sessionId));}
      await observer.ready();
      if (metrics.required) await installPerformanceObservers(page);
      await page.goto(startUrl, { waitUntil: "domcontentloaded" });
    }

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if(page) page=await prepareBrowserStep(page,step,runnerContext);
      const stepStart = Date.now();
      for (const selector of collectSensitiveStepSelectors(step, runnerContext)) if (!(runnerContext.sensitiveSelectors ??= []).includes(selector)) runnerContext.sensitiveSelectors.push(selector);
      await debuggerControl.checkpoint(page, step, i);
      await observer?.beforeStep(step, i);
      // Advanced children inherit this parent index; callers may wrap this hook with debug checkpoints.
      runnerContext.advancedBudget = { remaining: 500 };
      runnerContext.beforeAdvancedStep = async (_childPage, child, path) => {
        await claimedWrite(async () => undefined);
        if (!path.includes("/actor-")) await debuggerControl.checkpoint(_childPage, child, i, path);
        recorder?.add("step", `Executing child ${child.action}`, "info", { path }, { stepIndex: i, stepId: step.id }, "before");
      };
      runnerContext.afterAdvancedStep = async (_childPage, child, path, status) => {
        recorder?.add("step", `Child ${child.action} ${status}`, status === "failed" ? "error" : "info", { path, status }, { stepIndex: i, stepId: step.id }, "after");
      };
      await recorder?.beforeStep(page, step, i);
      if (step.action === "api") {
        let status = "passed";
        let errorMessage: string | null = null;
        try { await executeApiStep(step, runnerContext); }
        catch (error) { status = "failed"; allPassed = false; errorMessage = redactApiEvidence(error instanceof Error ? error.message : "API step failed.", runnerContext.secretValues); }
        await claimedWrite((tx) => tx.stepResult.create({ data: {
          runId, stepIndex: i, stepId: step.id, action: "api", selector: "", status, errorMessage,
          duration: Date.now() - stepStart,
          apiResult: runnerContext.apiResults[step.id] ? JSON.stringify(runnerContext.apiResults[step.id]) : null,
        } }));
        await recorder?.afterStep(page, step, i, status, runnerContext.apiResults[step.id]);
        continue;
      }
      if (!page) throw new Error("Browser step has no browser context.");

      try {
        await executeStep(page, step, runnerContext);
        page=browserPageFor(runnerContext,page);

        const visual = await captureAndDiffStep(
          page,
          run.flowId,
          run.workspaceId,
          runId,
          step.id,
          i,
          run.environment,
          run.browser,
          qualityPolicy.retentionDays,
          run.deviceProfileKey,
          runnerContext.sensitiveSelectors,
        );

        await claimedWrite((tx) => tx.stepResult.create({
          data: {
            runId,
            stepIndex: i,
            stepId: step.id,
            action: step.action,
            advancedResult: runnerContext.contextResults?.[step.id] ? JSON.stringify(runnerContext.contextResults[step.id]) : runnerContext.advancedResults?.[step.id] ? JSON.stringify(redactDiagnosticReport(runnerContext.advancedResults[step.id], runnerContext.secretValues)) : null,
            selector: step.selector,
            status: "passed",
            duration: Date.now() - stepStart,
            screenshotPath: visual.screenshotPath,
            diffPixels: visual.diffPixels,
            diffPercent: visual.diffPercent,
            diffPath: visual.diffPath,
          },
        }));
      } catch (err) {
        // Abort before healing or writing evidence if another worker owns this run.
        await claimedWrite(async () => undefined);
        const rawErrorMessage =
          err instanceof Error ? err.message : String(err);
        const errorMessage = redactApiEvidence(maskRunOutput(rawErrorMessage, envContext) ?? rawErrorMessage, runnerContext.secretValues);

        // Attempt AI healing
        const healResult = canHealSelector(step) ? await suggestSelector(page, step, run.workspaceId, runnerContext.secretValues) : null;
        let finalStatus: "failed" | "healed" = "failed";
        let healedSelector: string | undefined;

        if (
          healResult &&
          healResult.confidence >= HEAL_CONFIDENCE_THRESHOLD
        ) {
          try {
            await executeStepWithSelector(
              page,
              step,
              healResult.suggestedSelector,
              runnerContext,
            );
            finalStatus = "healed";
            healedSelector = healResult.suggestedSelector;
          } catch {
            // Healed selector also failed
            finalStatus = "failed";
          }
        }

        // Inline JPEG kept for the existing failure-screenshot UI; the
        // PNG capture below feeds visual-diff on both healed and failed.
        let screenshot: string | null = null;
        if (finalStatus === "failed") {
          try {
            const buf = await page.screenshot({
              type: "jpeg",
              quality: 60,
              fullPage: false,
              timeout: 5_000,
              mask: browserScreenshotMasks(page,runnerContext.sensitiveSelectors || []),
              maskColor: "#000000",
            });
            screenshot = `data:image/jpeg;base64,${buf.toString("base64")}`;
          } catch (screenshotErr) {
            console.warn(`[runner] screenshot capture failed:`, screenshotErr);
          }
        }

        const visual = await captureAndDiffStep(
          page,
          run.flowId,
          run.workspaceId,
          runId,
          step.id,
          i,
          run.environment,
          run.browser,
          qualityPolicy.retentionDays,
          run.deviceProfileKey,
          runnerContext.sensitiveSelectors,
        );

        await claimedWrite((tx) => tx.stepResult.create({
          data: {
            runId,
            stepIndex: i,
            stepId: step.id,
            action: step.action,
            advancedResult: runnerContext.contextResults?.[step.id] ? JSON.stringify(runnerContext.contextResults[step.id]) : runnerContext.advancedResults?.[step.id] ? JSON.stringify(redactDiagnosticReport(runnerContext.advancedResults[step.id], runnerContext.secretValues)) : null,
            selector: step.selector,
            status: finalStatus,
            healedSelector,
            errorMessage,
            screenshot,
            duration: Date.now() - stepStart,
            screenshotPath: visual.screenshotPath,
            diffPixels: visual.diffPixels,
            diffPercent: visual.diffPercent,
            diffPath: visual.diffPath,
          },
        }));

        // Create heal suggestion if healing was attempted
        if (healResult) {
          const heal = await claimedWrite((tx) => tx.healSuggestion.create({
            data: {
              runId,
              flowId: run.flowId,
              stepIndex: i,
              stepId: step.id,
              originalSelector: step.selector,
              suggestedSelector: healResult.suggestedSelector,
              confidence: healResult.confidence,
              reasoning: healResult.reasoning,
              domSnapshot: healResult.domSnapshot,
              status: "pending",
              userId: run.userId,
              workspaceId: run.workspaceId,
            },
          }));
          await emitHealSuggested(heal);
        }

        if (finalStatus === "failed") {
          allPassed = false;
        }
      }
      const observed = await prisma.stepResult.findFirst({ where: { runId, stepIndex: i }, select: { status: true } });
      await recorder?.afterStep(page, step, i, observed?.status || "error");
    }

    runnerContext.networkMockController?.assertAll();
    const qualityReport = await collectRunQuality(page, qualityPolicy, executionOverrides);
    metrics = qualityReport.metrics;
    accessibility = qualityReport.accessibility;
    if (!qualityReport.passed) allPassed = false;

    await recorder?.stop();
    await observer?.finish().catch((error) => { metrics.observationError = redactApiEvidence(error instanceof Error ? error.message : "Run observations unavailable.", runnerContext.secretValues); });
    await finishSecurity?.();
    if (browser) await browser.close();
  } catch (err) {
    const message = redactApiEvidence(err instanceof Error ? err.message : "Runner failed.", runnerContext.secretValues);
    console.error("Runner error:", message);
    metrics.executionError = message;
    allPassed = false;

    if (browser) {
      try {
        await finishSecurity?.();
        await observer?.finish().catch(() => undefined);
        await browser.close();
      } catch {}
    }
  } finally {
    if (security) metrics.security = security.report();
    await recorder?.stop().catch(() => undefined);
    await closeWebAuthn(runnerContext); closeBrowserJourney(runnerContext);
    if(cloudTarget)await claimedWrite(async tx=>{const current=await tx.run.findUnique({where:{id:runId},select:{browserCloudResult:true}});if(current?.browserCloudResult)await tx.run.update({where:{id:runId},data:{browserCloudResult:JSON.stringify({...JSON.parse(current.browserCloudResult),sensitiveInput:!!runnerContext.sensitiveSelectors?.length,cleanup:{state:browser&&!browser.isConnected()?"closed":"unknown"}})}});}).catch(()=>undefined);
    if (activeManagedData) {
      try {
        await claimedWrite((tx) => requestRunDataCleanup(tx, runId, activeManagedData!.token));
        await runManagedDataPhase({ phase: "cleanup", data: activeManagedData, context: { ...runnerContext, signal: AbortSignal.timeout(120_000) }, onAction: acknowledgeData("cleanup") });
        const clean = await claimedWrite((tx) => finishRunDataCleanup(tx, runId, activeManagedData!.token, { ok: true }));
        metrics.dataCleanup = { status: clean ? "released" : "cleanup_pending" };
        if (!clean) allPassed = false;
      } catch (error) {
        const message = redactApiEvidence(error instanceof Error ? error.message : "Managed data cleanup failed.", runnerContext.secretValues);
        metrics.dataCleanup = { status: "cleanup_pending", error: message }; allPassed = false;
        await claimedWrite((tx) => finishRunDataCleanup(tx, runId, activeManagedData!.token, { ok: false, error: message })).catch(() => undefined);
      }
    }
  }

  const duration = Date.now() - startTime;
  const finalStatus = allPassed ? "passed" : "failed";
  const finishedAt = new Date();
  const finished = await prisma.run.updateMany({
    where: runClaimWhere(runId, token),
    data: {
      status: finalStatus,
      duration,
      finishedAt,
      metrics: JSON.stringify(metrics),
      accessibility: JSON.stringify(accessibility),
    },
  });
  if (!finished.count) throw new Error(`Run ${runId} worker lease was lost before completion.`);

  // Auto-trigger AI failure-triage on failed runs. Imported lazily so the
  // happy path doesn't pull in the Anthropic SDK, and awaited so the runner
  // process stays alive long enough for the analysis to finish — we run as
  // a child process whose lifetime ends with `main()`. Wrapped in try/catch
  // so a triage failure (e.g. missing API key) never masks the run result.
  if (finalStatus === "failed") {
    try {
      const { runTriageForRun } = await import("../../server/ai/runTriage");
      await runTriageForRun(runId, activeClaim ?? undefined, true);
    } catch (err) {
      console.warn(`[runner] auto-triage failed for ${runId}:`, err instanceof Error ? err.message : err);
    }
  }

  if (definition?.testCases.length) {
    const snapshots = definition.testCases;
    await claimedWrite(async (tx) => {
      const existing = new Set((await tx.testCase.findMany({ where: { id: { in: snapshots.map((item) => item.id) }, workspaceId: run.workspaceId }, select: { id: true } })).map((item) => item.id));
      const data = snapshots.filter((item) => existing.has(item.id)).map((item) => ({
        testCaseId: item.id, runId, status: finalStatus === "passed" ? "passed" : "failed",
        userId: run.userId, workspaceId: run.workspaceId,
        definitionSnapshot: item.definitionSnapshot, definitionRevisionId: item.definitionRevisionId,
      }));
      if (data.length) await tx.testCaseResult.createMany({ data });
    });
  }
  const retryId = await completeQualityFinalization(runId, () => runClaimWhere(runId, token));
  stopWorkerHeartbeat();
  if (retryId && run.executionMode === "cloud") launchRunWorker(retryId);
  await emitRunCompleted(runId);
  if(cloudTarget)await reconcileBrowserCloudRun(run.workspaceId,runId).catch(()=>undefined);
  await debuggerControl.close().catch(() => undefined);

  if (run.alertWebhookUrl) {
    await postWebhookJson(run.alertWebhookUrl, {
      event: "run.completed",
      runId,
      flowId: run.flowId,
      suiteId: run.suiteId,
      suiteScheduleId: run.suiteScheduleId,
      triggerSource: run.triggerSource,
      status: finalStatus,
      duration,
      targetUrl: run.targetUrl,
      environment: run.environment,
      browser: run.browser,
      finishedAt: finishedAt.toISOString(),
    });
  }

  if (retryId) console.log(`[runner] queued retry ${retryId} for ${runId}`);

  await prisma.$disconnect();
  console.log(
    `Run ${runId} finished: ${finalStatus} (${duration}ms)`,
  );
}

main().catch(async (err) => {
  console.error("Fatal runner error:", err);
  const runId = process.argv[2];
  if (runId) {
    try {
      await failClaimedRun(err);
    } catch {}
  }
  await prisma.$disconnect();
  process.exit(1);
});


function isQuotaFailure(error: unknown) {
  if (!(error instanceof Error)) return false;
  const prismaError = error as { code?: string; meta?: { modelName?: string; constraint?: string | null } };
  return error.message.includes("Workspace artifact quota reached") ||
    (prismaError.code === "P2003" && prismaError.meta?.modelName === "Artifact" && prismaError.meta.constraint === null);
}
