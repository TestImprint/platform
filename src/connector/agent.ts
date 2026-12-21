import { normalizeExecutionParameters } from "../lib/product-namespace";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { chromium, firefox, webkit, type Browser, type Page, type BrowserType } from "playwright";
import { createRunnerContext, executeStep } from "../lib/runner/step-executor";
import type { FlowStep, RunStatus } from "../lib/runner/types";
import { executeApiStep, redactApiEvidence } from "../lib/runner/api-steps";
import { installNetworkMocks, installPerformanceObservers, type NetworkMock } from "../lib/runner/runner-plan";
import { collectRunQuality, type RunnerQualityPolicy } from "../lib/runner/runner-quality";
import { createRunSecurityCollector } from "../lib/runner/security-coverage";
import { observeSecurityDocuments } from "../lib/runner/security-documents";
import { contextOptions } from "../server/device-profiles";
import { discoverMobileDevices } from "../lib/mobile/discovery";
import { startStudioPolling } from "./studio-agent";
import { runManagedDataPhase, type ManagedRunData } from "../lib/runner/managed-data";
import { createBrowserEvidenceRecorder } from "../lib/runner/evidence-recorder";
import { processMobileConnectorJob, type MobileConnectorJob } from "../lib/mobile/connector";
import type { FrozenMobileTarget, MobileConnection } from "../lib/mobile/types";

type ConnectorJob = {
  runId: string;
  flowId: string;
  flowName: string;
  flowSource: string;
  targetUrl: string;
  browser: string;
  environment: string;
  steps: FlowStep[];
  networkMocks?: NetworkMock[];
  deviceConfig?: string;
  deviceProfileKey?: string;
  qualityPolicy?: RunnerQualityPolicy;
  parameters?: Record<string, unknown>;
  contextVariables?: Record<string, string>;
  secretValues?: string[];
  mobileTarget?: FrozenMobileTarget;
  mobileConnection?: MobileConnection;
  claimToken?: string;
  deadlineAt?: string;
  evidenceEnabled?: boolean;
  managedData?: ManagedRunData;
};

type ConnectorStepResult = {
  stepIndex: number;
  stepId: string;
  action: string;
  selector: string;
  status: "passed" | "failed" | "healed" | "skipped";
  duration: number;
  errorMessage?: string;
  healedSelector?: string;
  apiResult?: unknown;
};

const apiBaseUrl =
  (process.env.TESTIMPRINT_CONNECTOR_API_URL || "http://localhost:3001").replace(/\/+$/, "");
const locationId = (process.env.TESTIMPRINT_CONNECTOR_LOCATION_ID || "").trim();
const enrollmentToken = (process.env.TESTIMPRINT_CONNECTOR_ENROLLMENT_TOKEN || "").trim();
const connectorName =
  (process.env.TESTIMPRINT_CONNECTOR_NAME || `${os.hostname()}-connector`).trim();
const tokenFile = path.resolve(
  process.env.TESTIMPRINT_CONNECTOR_TOKEN_FILE || ".testimprint-connector-token",
);

let stopping = false;
const managedRunner = process.env.TESTIMPRINT_MANAGED_RUNNER === "1";
const runOnce = managedRunner && process.env.TESTIMPRINT_RUN_ONCE === "1";
const mobileEnabled = !managedRunner && process.env.TESTIMPRINT_MOBILE_ENABLED === "1";
let activeMobile: AbortController | undefined;
let activeBrowserAbort: AbortController | undefined;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readTokenFromDisk(): Promise<string | null> {
  try {
    const token = (await fs.readFile(tokenFile, "utf8")).trim();
    return token || null;
  } catch {
    return null;
  }
}

async function writeTokenToDisk(token: string): Promise<void> {
  await fs.writeFile(tokenFile, token, "utf8");
}

async function connectorFetch<T>(
  endpoint: string,
  token: string,
  init: RequestInit,
): Promise<T> {
  const res = await fetch(`${apiBaseUrl}${endpoint}`, {
    ...init,
    redirect: "error",
    signal: init.signal ?? AbortSignal.timeout(30_000),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`connector call ${endpoint} failed: ${res.status} ${text}`);
  }
  return (await res.json()) as T;
}

async function enrollConnector(): Promise<{ connectorToken: string; pollIntervalMs: number }> {
  if (!locationId || !enrollmentToken) {
    throw new Error(
      "TESTIMPRINT_CONNECTOR_LOCATION_ID and TESTIMPRINT_CONNECTOR_ENROLLMENT_TOKEN are required",
    );
  }

  const res = await fetch(`${apiBaseUrl}/api/connectors/enroll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      locationId,
      enrollmentToken,
      connectorName,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`enroll failed: ${res.status} ${text}`);
  }
  const data = (await res.json()) as {
    connectorToken: string;
    pollIntervalMs?: number;
  };
  if (!data.connectorToken) throw new Error("enroll response missing connectorToken");
  await writeTokenToDisk(data.connectorToken);
  return {
    connectorToken: data.connectorToken,
    pollIntervalMs:
      Number.isFinite(data.pollIntervalMs) && (data.pollIntervalMs || 0) > 0
        ? Number(data.pollIntervalMs)
        : 3000,
  };
}

async function heartbeat(token: string): Promise<void> {
  await connectorFetch("/api/connectors/heartbeat", token, {
    method: "POST",
    body: JSON.stringify({ connectorName }),
  });
}

async function reportMobileInventory(token: string): Promise<void> {
  if (!mobileEnabled) return;
  const inventory = await discoverMobileDevices({ androidDriver: process.env.TESTIMPRINT_MOBILE_ANDROID_DRIVER === "appium" || process.env.TESTIMPRINT_APPIUM_URL ? "appium" : "playwright-android" });
  for (const message of inventory.errors) console.warn(`[connector-agent] ${message}`);
  await connectorFetch("/api/connectors/mobile/inventory", token, { method: "POST", body: JSON.stringify({ devices: inventory.devices }) });
}

async function claimJob(token: string): Promise<ConnectorJob | null> {
  const data = await connectorFetch<{ job: ConnectorJob | null }>(
    "/api/connectors/jobs/claim",
    token,
    {
      method: "POST",
      body: JSON.stringify(managedRunner
        ? { managedRunner: true, hostedDeadline: true, evidence: true }
        : { evidence: true, managedData: true, ...(mobileEnabled ? { mobile: true } : {}) }),
    },
  );
  return data.job;
}

async function completeJob(
  token: string,
  runId: string,
  payload: {
    claimToken?: string;
    status: RunStatus;
    duration: number;
    stepResults: ConnectorStepResult[];
    metrics?: Record<string, unknown>;
    accessibility?: Record<string, unknown>;
  },
): Promise<void> {
  await connectorFetch(`/api/connectors/jobs/${runId}/complete`, token, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

async function executeJob(job: ConnectorJob, token: string): Promise<{
  status: RunStatus; duration: number; stepResults: ConnectorStepResult[]; metrics?: Record<string, unknown>; accessibility?: Record<string, unknown>;
}> {
  const start = Date.now(), controller = new AbortController(); activeBrowserAbort = controller;
  const deadline = Date.parse(job.deadlineAt ?? "");
  if (managedRunner && (!Number.isFinite(deadline) || !job.claimToken || !job.evidenceEnabled ||
    job.browser !== "chromium" || job.managedData || job.mobileTarget)) {
    throw new Error("Expected a leased, time-limited managed Chromium job.");
  }
  let browser: Browser | null = null, observer: ReturnType<typeof createBrowserEvidenceRecorder> | undefined;
  controller.signal.addEventListener("abort", () => { void browser?.close().catch(() => undefined); }, { once: true });
  const stepResults: ConnectorStepResult[] = [];
  let status: RunStatus = "passed", metrics: Record<string, unknown> = {}, accessibility: Record<string, unknown> = {}, renewing = false;
  const parameters = normalizeExecutionParameters(job.parameters);
  const overrides = parameters.__testimprint && typeof parameters.__testimprint === "object" ? parameters.__testimprint as Record<string, unknown> : {};
  const qualityPolicy: RunnerQualityPolicy = job.qualityPolicy ?? { accessibilityEnabled: false, performanceEnabled: false, accessibilityStandard: "wcag2aa", performanceBudgets: "{}" };
  const security = createRunSecurityCollector(qualityPolicy, job.flowId);
  let finishSecurity: ReturnType<typeof observeSecurityDocuments> | undefined;
  const runnerContext = createRunnerContext({ security, targetUrl: job.targetUrl, allowPrivateApi: !managedRunner, signal: controller.signal, vars: { ...job.contextVariables, ...Object.fromEntries(Object.entries(parameters).filter(([name, value]) => name !== "__testimprint" && ["string", "number", "boolean"].includes(typeof value)).map(([name, value]) => [name, String(value)])) }, secretValues: [...(job.secretValues ?? [])] });
  const ack = (phase: "setup" | "cleanup") => async (index: number, result: { ok: boolean; started?: boolean; variables: Record<string, string>; secretValues: string[]; error?: string }) => { if (job.managedData) await connectorFetch(`/api/connectors/data-lifecycle/jobs/${job.runId}/action`, token, { method: "POST", body: JSON.stringify({ token: job.managedData.token, phase, index, ...result }) }); };
  const renew = async () => { if (!job.claimToken || renewing) return; renewing = true; try { await connectorFetch(`/api/connectors/jobs/${job.runId}/heartbeat`, token, { method: "POST", body: JSON.stringify({ claimToken: job.claimToken }) }); } catch { controller.abort(); await browser?.close().catch(() => undefined); } finally { renewing = false; } };
  const heartbeat = job.claimToken ? setInterval(() => { void renew(); }, 15_000) : undefined;
  const timeout = managedRunner ? setTimeout(() => controller.abort(), Math.max(0, deadline - start)) : undefined;
  try {
    if (job.claimToken) await renew();
    if (controller.signal.aborted) throw new Error("Private worker claim was lost; application actions stopped.");
    if (job.managedData) Object.assign(runnerContext.vars, job.managedData.variables);
    if (job.managedData) await runManagedDataPhase({ phase: "setup", data: job.managedData, context: runnerContext, onAction: ack("setup") });
    let page: Page | undefined;
    if (job.steps.some((step) => step.action !== "api")) {
      const browserTypes: Record<string, BrowserType> = { chromium, firefox, webkit };
      if (!browserTypes[job.browser]) throw new Error("Unsupported browser in connector job.");
      browser = await browserTypes[job.browser].launch({
        headless: true,
        ...(managedRunner ? {
          chromiumSandbox: true,
          env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG, TMPDIR: process.env.TMPDIR },
        } : {}),
      });
      if (controller.signal.aborted) throw new Error("Execution deadline or lease expired during browser startup.");
      const context = await browser.newContext({ ...contextOptions(job.deviceConfig ?? "{}"), ...(job.managedData?.storageState ? { storageState: job.managedData.storageState } : {}) });
      if (security) finishSecurity = observeSecurityDocuments(context, security);
      if (job.evidenceEnabled && job.claimToken) observer = createBrowserEvidenceRecorder(context, { startedAt: start, secrets: () => runnerContext.secretValues, emit: async (evidence) => { await connectorFetch(`/api/connectors/jobs/${job.runId}/evidence`, token, { method: "POST", body: JSON.stringify({ claimToken: job.claimToken, evidence }) }); } });
      await installNetworkMocks(context, job.networkMocks ?? []);
      page = await context.newPage();
      if (qualityPolicy.performanceEnabled || overrides.performance === true) await installPerformanceObservers(page);
      await page.goto(job.targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    }
    for (const [index, step] of job.steps.entries()) {
      if (controller.signal.aborted) throw new Error("Private worker claim was lost; application actions stopped.");
      const stepStart = Date.now();
      await observer?.beforeStep(page, step, index).catch((error) => console.warn(`[connector-agent] snapshot capture unavailable: ${error instanceof Error ? error.message : "capture failed"}`));
      let stepStatus: "passed" | "failed" = "passed", errorMessage: string | undefined;
      try { if (step.action === "api") await executeApiStep(step, runnerContext); else { if (!page) throw new Error("Browser step has no browser context."); await executeStep(page, step, runnerContext); } }
      catch (error) { status = "failed"; stepStatus = "failed"; errorMessage = redactApiEvidence(error instanceof Error ? error.message : String(error), runnerContext.secretValues); }
      stepResults.push({ stepIndex: index, stepId: step.id || `step-${index}`, action: step.action, selector: step.selector || "", status: stepStatus, duration: Date.now() - stepStart, ...(errorMessage ? { errorMessage } : {}), ...(runnerContext.apiResults[step.id] ? { apiResult: runnerContext.apiResults[step.id] } : {}) });
      await observer?.afterStep(page, step, index, stepStatus, runnerContext.apiResults[step.id]).catch((error) => console.warn(`[connector-agent] snapshot capture unavailable: ${error instanceof Error ? error.message : "capture failed"}`));
    }
    const quality = await collectRunQuality(page, qualityPolicy, overrides); metrics = quality.metrics; accessibility = quality.accessibility;
    if (!quality.passed) status = "failed";
  } catch (error) {
    status = "error";
    const message = redactApiEvidence(error instanceof Error ? error.message : String(error), runnerContext.secretValues);
    metrics.executionError = message;
    if (!stepResults.length && !job.evidenceEnabled) stepResults.push({ stepIndex: 0, stepId: "fatal", action: "fatal", selector: "", status: "failed", duration: Date.now() - start, errorMessage: message });
  } finally {
    await finishSecurity?.();
    if (security) metrics.security = security.report();
    await observer?.stop().catch((error) => console.warn(`[connector-agent] evidence flush unavailable: ${error instanceof Error ? error.message : "flush failed"}`));
    if (browser) await browser.close().catch(() => undefined);
    if (job.managedData) {
      let cleanupError: string | undefined;
      try { await runManagedDataPhase({ phase: "cleanup", data: job.managedData, context: { ...runnerContext, signal: AbortSignal.timeout(90_000) }, onAction: ack("cleanup") }); }
      catch (error) { cleanupError = redactApiEvidence(error instanceof Error ? error.message : "Managed data cleanup failed.", runnerContext.secretValues); status = "error"; metrics.cleanupError = cleanupError; }
      try { await connectorFetch(`/api/connectors/data-lifecycle/jobs/${job.runId}/cleanup`, token, { method: "POST", body: JSON.stringify({ token: job.managedData.token, ok: !cleanupError, error: cleanupError }) }); }
      catch { status = "error"; metrics.cleanupError = "Cleanup acknowledgement failed; inspect the data cleanup queue."; }
    }
    if (heartbeat) clearInterval(heartbeat);
    if (timeout) clearTimeout(timeout);
    activeBrowserAbort = undefined;
  }
  return { status, duration: Date.now() - start, stepResults, metrics, accessibility };
}

async function processManagedCleanup(token: string) {
  const { task } = await connectorFetch<{ task: { id: string; runId: string; claimToken: string; targetUrl?: string; data: ManagedRunData } | null }>("/api/connectors/data-lifecycle/cleanup/claim", token, { method: "POST", body: "{}" });
  if (!task) return;
  const context = createRunnerContext({ targetUrl: task.targetUrl, allowPrivateApi: true, vars: { ...task.data.variables }, secretValues: [...task.data.secretValues], signal: AbortSignal.timeout(90_000) });
  let error: string | undefined;
  try { await runManagedDataPhase({ phase: "cleanup", data: task.data, context, onAction: async (index, result) => { await connectorFetch(`/api/connectors/data-lifecycle/jobs/${task.runId}/action`, token, { method: "POST", body: JSON.stringify({ token: task.claimToken, phase: "cleanup", index, ...result }) }); } }); }
  catch (cause) { error = redactApiEvidence(cause instanceof Error ? cause.message : "Cleanup backlog failed.", context.secretValues); }
  await connectorFetch(`/api/connectors/data-lifecycle/cleanup/${task.id}/complete`, token, { method: "POST", body: JSON.stringify({ claimToken: task.claimToken, ok: !error, error }) });
}

async function getInitialToken(): Promise<{ token: string; pollIntervalMs: number }> {
  if (managedRunner) {
    const endpoint = new URL(apiBaseUrl);
    if (endpoint.protocol !== "https:" || endpoint.origin !== apiBaseUrl) {
      throw new Error("Set TESTIMPRINT_CONNECTOR_API_URL to the public HTTPS origin.");
    }
  }
  const envToken = (process.env.TESTIMPRINT_CONNECTOR_TOKEN || "").trim();
  if (envToken) return { token: envToken, pollIntervalMs: 3000 };
  if (managedRunner && !process.env.TESTIMPRINT_CONNECTOR_TOKEN_FILE?.trim()) {
    throw new Error("Managed runners require TESTIMPRINT_CONNECTOR_TOKEN_FILE or TESTIMPRINT_CONNECTOR_TOKEN.");
  }

  const diskToken = await readTokenFromDisk();
  if (diskToken) return { token: diskToken, pollIntervalMs: 3000 };
  if (managedRunner) throw new Error("Cannot read the provisioned managed runner token.");

  const enrolled = await enrollConnector();
  return { token: enrolled.connectorToken, pollIntervalMs: enrolled.pollIntervalMs };
}

async function run(): Promise<void> {
  const initial = await getInitialToken();
  let connectorToken = initial.token;
  let pollIntervalMs = initial.pollIntervalMs;
  let nextHeartbeatAt = 0;
  let nextInventoryAt = 0;
  const studio = managedRunner ? undefined : startStudioPolling({ apiBaseUrl, mobileEnabled, token: () => connectorToken, onWarning: (message) => console.warn(`[connector-agent] ${message}`) });

  console.log(`[connector-agent] online; api=${apiBaseUrl}; poll=${pollIntervalMs}ms`);

  while (!stopping) {
    const now = Date.now();
    try {
      if (now >= nextHeartbeatAt) {
        await heartbeat(connectorToken);
        nextHeartbeatAt = now + 15_000;
      }
      if (mobileEnabled && now >= nextInventoryAt) {
        await reportMobileInventory(connectorToken);
        nextInventoryAt = Date.now() + 30_000;
      }

      if (!managedRunner) await processManagedCleanup(connectorToken).catch((error) => console.warn(`[connector-agent] cleanup backlog: ${error instanceof Error ? error.message : "unavailable"}`));
      const job = await claimJob(connectorToken);
      if (!job) {
        await sleep(pollIntervalMs);
        continue;
      }

      if (runOnce) stopping = true;
      console.log(`[connector-agent] claimed run ${job.runId} (${job.steps.length} steps)`);
      let result: { status: RunStatus };
      if (job.mobileTarget) {
        if (!mobileEnabled || !job.claimToken) throw new Error("Mobile device job requires an enabled mobile connector and a valid lease.");
        activeMobile = new AbortController();
        if (!job.mobileConnection && job.mobileTarget.driver === "appium") job.mobileConnection = { serverUrl: job.mobileTarget.connectionConfig?.serverUrl || process.env.TESTIMPRINT_APPIUM_URL || "http://127.0.0.1:4723", username: process.env.TESTIMPRINT_APPIUM_USERNAME, accessKey: process.env.TESTIMPRINT_APPIUM_ACCESS_KEY };
        try { result = await processMobileConnectorJob({ apiBaseUrl, connectorToken, job: job as MobileConnectorJob, signal: activeMobile.signal, onLocationHeartbeat: () => heartbeat(connectorToken) }); }
        finally { activeMobile = undefined; }
      } else {
        result = await executeJob(job, connectorToken);
        await completeJob(connectorToken, job.runId, { ...result as Awaited<ReturnType<typeof executeJob>>, ...(job.claimToken ? { claimToken: job.claimToken } : {}) });
      }
      console.log(`[connector-agent] completed run ${job.runId} -> ${result.status}`);
    } catch (err) {
      if (managedRunner && stopping) throw err;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[connector-agent] loop error: ${message}`);

      if (!managedRunner && message.includes("401")) {
        try {
          const enrolled = await enrollConnector();
          connectorToken = enrolled.connectorToken;
          pollIntervalMs = enrolled.pollIntervalMs;
          nextHeartbeatAt = 0;
          console.log("[connector-agent] re-enrolled after auth failure");
          continue;
        } catch (enrollErr) {
          console.error(
            `[connector-agent] re-enroll failed: ${
              enrollErr instanceof Error ? enrollErr.message : String(enrollErr)
            }`,
          );
        }
      }

      await sleep(2000);
    }
  }
  await studio?.stop();
}

process.on("SIGINT", () => {
  stopping = true;
  activeMobile?.abort();
  activeBrowserAbort?.abort();
});
process.on("SIGTERM", () => {
  stopping = true;
  activeMobile?.abort();
  activeBrowserAbort?.abort();
});

run()
  .then(() => {
    console.log("[connector-agent] stopped");
  })
  .catch((err) => {
    console.error(`[connector-agent] fatal: ${err instanceof Error ? err.stack : String(err)}`);
    process.exit(1);
  });
