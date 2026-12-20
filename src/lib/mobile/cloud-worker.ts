import { openBrowserStackMobileTarget,recordBrowserCloudSession,reconcileBrowserCloudRun } from "../../server/browser-cloud";
import { encryptSecret } from "../../server/secret-crypto";
import { postWebhookJson } from "../../server/webhook";
import "dotenv/config";
import { prisma } from "../../server/db";
import { beginClaimedRun, claimSpecificRun, refreshRunLease, runClaimWhere, withRunClaimWrite } from "../../server/run-queue";
import { mobileLeaseWhere, releaseMobileRunLease } from "../../server/device-lab";
import { readExecutionDefinition } from "../../server/definitions";
import { getMobileConnection, resolveMobileAppPath, uploadMobileCloudApp } from "../../server/mobile-providers";
import { mobileStepVisuals, persistMobileEvidence } from "../../server/mobile-evidence";
import { completeQualityFinalization, safeJson } from "../../server/quality-intelligence";
import { emitRunCompleted } from "../../server/events/hooks";
import { launchRunWorker } from "../../server/run-launcher";
import { loadEnvironmentContext, applyEnvToStep } from "../runner/environment-context";
import { applyParametersToStep } from "../runner/runner-plan";
import { redactApiEvidence } from "../runner/api-steps";
import { runMobileJob, type MobileRunResult } from "./runtime";
import type { FrozenMobileTarget } from "./types";
import { acknowledgeRunDataAction, finishRunDataCleanup, prepareRunData, requestRunDataCleanup } from "../../server/managed-data";
import { redactDiagnosticReport } from "../snapshots";

async function main() {
  const runId = process.argv[2];
  if (!runId) throw new Error("A mobile run ID is required.");
  const token = process.env.TESTIMPRINT_RUN_CLAIM_TOKEN || (await claimSpecificRun(runId))?.token;
  if (!token || !await beginClaimedRun(runId, token)) return;
  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGTERM", stop); process.once("SIGINT", stop);
  const write = <T>(action: Parameters<typeof withRunClaimWrite<T>>[2]) => withRunClaimWrite(runId, token, async (tx) => {
    if (run.deviceSessionToken && !await tx.mobileDevice.count({ where: { id: run.mobileDeviceId!, ...mobileLeaseWhere(runId, run.deviceSessionToken) } })) throw new Error("Mobile device lease was lost.");
    return action(tx);
  });
  const heartbeat = setInterval(() => { void refreshRunLease(runId, token).then((owned) => { if (!owned) controller.abort(); }).catch(() => controller.abort()); }, 10_000);
  heartbeat.unref();
  try {
    if (!run.mobileTarget || !run.mobileDeviceId || !run.deviceSessionToken) throw new Error("The mobile device or its reserved session is no longer available.");
    const definition = readExecutionDefinition(run.executionDefinition);
    if (!definition || !definition.steps.length) throw new Error("A mobile run needs a frozen test with at least one step.");
    let target = JSON.parse(run.mobileTarget) as FrozenMobileTarget;
    if (target.schemaVersion !== 1 || target.deviceId !== run.mobileDeviceId || target.deviceKind !== "cloud" || target.driver !== "appium") throw new Error("Cloud mobile runs require a captured Appium cloud target.");
    const environment = await loadEnvironmentContext(prisma, run.environmentId, run.environmentSnapshot);
    const managedData = await write((tx) => prepareRunData(tx, runId));
    const parameters = safeJson<Record<string, unknown>>(run.parameters, {});
    const cloudSnapshot=run.browserCloudTarget?openBrowserStackMobileTarget(run.browserCloudTarget):undefined;
    const connection = await getMobileConnection(prisma, run.workspaceId, target,cloudSnapshot?.credentials);
    if (target.app?.kind === "local") {
      const build = await prisma.mobileAppBuild.findFirst({ where: { id: run.appBuildId!, workspaceId: run.workspaceId } });
      const path = await resolveMobileAppPath(target, build?.storagePath || null);
      const provider = await prisma.mobileProvider.findFirst({ where: { id: target.providerId!, workspaceId: run.workspaceId, enabled: true } });
      if (!provider || !path) throw new Error("Cloud app upload requires its configured provider and uploaded build.");
      target = await uploadMobileCloudApp(cloudSnapshot?{...provider,encryptedCredentials:encryptSecret(JSON.stringify(cloudSnapshot.credentials))}:provider, target, path);
    }
    const secrets = [...environment.secretValues, ...(managedData?.secretValues || [])];
    const result = await runMobileJob({ target, connection,onSessionCreated:async sessionId=>{if(cloudSnapshot)await write(tx=>recordBrowserCloudSession(tx,run.workspaceId,runId,cloudSnapshot,sessionId));}, steps: definition.steps.map((step) => applyEnvToStep(applyParametersToStep(step, parameters), environment)), targetUrl: run.targetUrl, networkMocks: definition.networkMocks, parameters, contextVariables: environment.variables, secretValues: secrets, managedData: managedData || undefined, onManagedDataAction: async (phase, index, result) => { await write((tx) => acknowledgeRunDataAction(tx, runId, managedData!.token, phase, index, result)); }, onManagedDataCleanup: async (result) => { const complete = await write(async (tx) => { await requestRunDataCleanup(tx, runId, managedData!.token); return finishRunDataCleanup(tx, runId, managedData!.token, result); }); if (!complete) throw new Error("Managed data cleanup is incomplete."); }, qualityPolicy: definition.qualityPolicy, signal: controller.signal, onEvidence: async (evidence) => { await persistMobileEvidence(runId, run.workspaceId, run.deviceSessionToken!, evidence, secrets, write); } });
    const byIndex = new Map(result.stepResults.map((step) => [step.stepIndex, step]));
    const rows: MobileRunResult["stepResults"] = definition.steps.map((step, index) => {
      const result = byIndex.get(index);
      return { ...(result || {}), stepIndex: index, stepId: step.id, action: step.action, selector: step.selector || step.mobile?.selector?.value || "", status: result?.status || "skipped", duration: result?.duration || 0 };
    });
    const visuals = await mobileStepVisuals(run, run.deviceSessionToken, rows, write);
    await write(async (tx) => {
      await tx.stepResult.deleteMany({ where: { runId } });
      await tx.stepResult.createMany({ data: rows.map((row) => ({ runId, stepIndex: row.stepIndex, stepId: row.stepId, action: row.action, selector: row.selector, status: row.status, duration: row.duration, errorMessage: row.errorMessage ? redactApiEvidence(row.errorMessage, environment.secretValues) : null, apiResult: row.apiResult ? redactApiEvidence(JSON.stringify(row.apiResult), environment.secretValues) : null, ...visuals.get(row.stepIndex) })) });
      const cloudResult=cloudSnapshot?(await tx.run.findUnique({where:{id:runId},select:{browserCloudResult:true}}))?.browserCloudResult:null;
      await tx.run.update({ where: { id: runId }, data: { ...(cloudResult?{browserCloudResult:JSON.stringify({...JSON.parse(cloudResult),sensitiveInput:result.mobileResult.sensitiveInput===true,cleanup:{state:result.mobileResult.cleanupRequired?"unknown":"closed"}})}:{}),status: result.status, finishedAt: new Date(), duration: result.duration, metrics: JSON.stringify(result.metrics), accessibility: JSON.stringify(result.accessibility), mobileResult: JSON.stringify(redactDiagnosticReport(result.mobileResult, secrets)) } });
      if (result.mobileResult.cleanupRequired) await tx.mobileDevice.updateMany({ where: { id: run.mobileDeviceId!, leaseToken: run.deviceSessionToken }, data: { enabled: false } });
      const existing = new Set((await tx.testCase.findMany({ where: { workspaceId: run.workspaceId, id: { in: definition.testCases.map((item) => item.id) } }, select: { id: true } })).map((item) => item.id));
      const cases = definition.testCases.filter((item) => existing.has(item.id)).map((item) => ({ testCaseId: item.id, runId, workspaceId: run.workspaceId, userId: run.userId, status: result.status === "passed" ? "passed" : "failed", definitionRevisionId: item.definitionRevisionId, definitionSnapshot: item.definitionSnapshot }));
      if (cases.length) await tx.testCaseResult.createMany({ data: cases });
    });
    const retryId = await completeQualityFinalization(runId, () => runClaimWhere(runId, token));
    await prisma.$transaction((tx) => releaseMobileRunLease(tx, runId, run.deviceSessionToken!));
    await emitRunCompleted(runId);
    if(cloudSnapshot)await reconcileBrowserCloudRun(run.workspaceId,runId).catch(()=>undefined);
    if (run.alertWebhookUrl) await postWebhookJson(run.alertWebhookUrl, { event: "run.completed", runId, flowId: run.flowId, suiteId: run.suiteId, suiteScheduleId: run.suiteScheduleId, triggerSource: run.triggerSource, status: result.status, duration: result.duration, targetUrl: run.targetUrl, environment: run.environment, browser: run.browser, finishedAt: new Date().toISOString() }).catch(() => console.error("[mobile-runner] Webhook delivery failed."));
    if (retryId) launchRunWorker(retryId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Mobile execution failed.";
    try {
      await withRunClaimWrite(runId, token, async (tx) => {
        await tx.run.update({ where: { id: runId }, data: { status: "error", finishedAt: new Date(), metrics: JSON.stringify({ executionError: message }), mobileResult: JSON.stringify({ error: message, cleanupRequired: controller.signal.aborted }) } });
        const managed = await tx.runDataLease.findUnique({ where: { runId } });
        if (managed) await requestRunDataCleanup(tx, runId, managed.token);
        if (controller.signal.aborted && run.mobileDeviceId && run.deviceSessionToken) await tx.mobileDevice.updateMany({ where: { id: run.mobileDeviceId, leaseToken: run.deviceSessionToken }, data: { enabled: false } });
      });
      await completeQualityFinalization(runId, () => runClaimWhere(runId, token));
      if (run.deviceSessionToken) await prisma.$transaction((tx) => releaseMobileRunLease(tx, runId, run.deviceSessionToken!));
      await emitRunCompleted(runId);
    } catch { /* An expired claim is finalized by durable lease recovery. */ }
    console.error("[mobile-runner] Execution failed.");
  } finally {
    clearInterval(heartbeat); process.removeListener("SIGTERM", stop); process.removeListener("SIGINT", stop);
    await prisma.$disconnect();
  }
}
main().catch(async () => { console.error("[mobile-runner] Worker failed to initialize."); await prisma.$disconnect(); process.exitCode = 1; });
