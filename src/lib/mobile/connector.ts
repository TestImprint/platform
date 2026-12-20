import { createHash } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { FlowStep } from "../runner/types";
import type { NetworkMock } from "../runner/runner-plan";
import type { RunnerQualityPolicy } from "../runner/runner-quality";
import type { FrozenMobileTarget, MobileConnection } from "./types";
import { runMobileJob, type MobileRunResult } from "./runtime";
import { runManagedDataPhase, type ManagedRunData } from "../runner/managed-data";
import { createRunnerContext } from "../runner/step-executor";
import { redactMobileText } from "./privacy";

export type MobileConnectorJob = {
  runId: string; claimToken: string; mobileTarget: FrozenMobileTarget; mobileConnection?: MobileConnection;
  steps: FlowStep[]; targetUrl: string; networkMocks?: NetworkMock[]; parameters?: Record<string, unknown>;
  contextVariables?: Record<string, string>; secretValues?: string[]; qualityPolicy?: RunnerQualityPolicy;
  managedData?: ManagedRunData;
};
export class MobileLeaseLostError extends Error { constructor() { super("Mobile device lease was lost; stale results were not submitted."); } }

/** Downloads only the authenticated, leased app endpoint; never follows external redirects. */
export async function downloadConnectorApp(options: { apiBaseUrl: string; connectorToken: string; job: MobileConnectorJob; directory: string; signal?: AbortSignal; fetcher?: typeof fetch }): Promise<string | undefined> {
  const { job, signal } = options;
  if (job.mobileTarget.app?.kind !== "local") return undefined;
  const app = job.mobileTarget.app;
  if (!app.checksum || !/^[a-f0-9]{64}$/i.test(app.checksum)) throw new Error("The frozen app build has no valid SHA-256 checksum.");
  const url = new URL(`/api/connectors/mobile/jobs/${encodeURIComponent(job.runId)}/app`, options.apiBaseUrl);
  const response = await (options.fetcher ?? fetch)(url, { redirect: "error", headers: { Authorization: `Bearer ${options.connectorToken}`, "X-Mobile-Claim-Token": job.claimToken }, signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]) });
  if (!response.ok || !response.body) throw new Error(`App build download failed (HTTP ${response.status}).`);
  const expected = app.checksum.toLowerCase(), declared = response.headers.get("X-Content-SHA256");
  if (declared && declared.toLowerCase() !== expected) { await response.body.cancel(); throw new Error("Downloaded app checksum header does not match its frozen build."); }
  const maxBytes = 200 * 1024 * 1024;
  if (Number(response.headers.get("Content-Length")) > maxBytes) { await response.body.cancel(); throw new Error("App builds are limited to 200MB."); }
  const file = join(options.directory, basename(app.fileName || (job.mobileTarget.platform === "android" ? "application.apk" : "application.ipa")).replace(/[^A-Za-z0-9._-]/g, "_"));
  const handle = await open(file, "wx", 0o600), reader = response.body.getReader(), hash = createHash("sha256");
  let bytes = 0, failed = false;
  try {
    while (true) { const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.byteLength; if (bytes > maxBytes) throw new Error("App builds are limited to 200MB."); hash.update(chunk.value); await handle.writeFile(chunk.value); }
    if (!bytes || hash.digest("hex") !== expected) throw new Error("Downloaded app bytes do not match the frozen build checksum.");
    return file;
  } catch (error) { failed = true; await reader.cancel().catch(() => undefined); throw error; }
  finally { await handle.close(); if (failed) await rm(file, { force: true }); }
}

/** Owns a fenced device job through completion, including long session creation/downloads. */
export async function processMobileConnectorJob(options: {
  apiBaseUrl: string; connectorToken: string; job: MobileConnectorJob; signal?: AbortSignal;
  fetcher?: typeof fetch; heartbeatMs?: number; onLocationHeartbeat?: () => Promise<void>;
}): Promise<MobileRunResult> {
  const { job } = options, transport = options.fetcher ?? fetch;
  if (!job.claimToken || !job.mobileTarget) throw new Error("Mobile connector job is missing its device lease or target snapshot.");
  const controller = new AbortController(); let lost = false, renewing = false, temporary: string | undefined;
  const cancel = () => controller.abort();
  options.signal?.addEventListener("abort", cancel, { once: true });
  if (options.signal?.aborted) cancel();
  const request = async (endpoint: string, body: unknown, cleanup = false) => {
    const response = await transport(new URL(endpoint, options.apiBaseUrl), { method: "POST", redirect: "error", headers: { Authorization: `Bearer ${options.connectorToken}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(!cleanup ? [controller.signal] : [])]) });
    if (!response.ok) throw new Error(`Mobile connector request failed (HTTP ${response.status}).`);
    return await response.json() as Record<string, unknown>;
  };
  const renew = async () => {
    if (renewing || lost) return;
    renewing = true;
    try { await request("/api/connectors/mobile/heartbeat", { runId: job.runId, claimToken: job.claimToken }, true); }
    catch { lost = true; controller.abort(); }
    finally { renewing = false; }
    if (!lost) await options.onLocationHeartbeat?.().catch(() => undefined);
  };
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  try {
    await renew(); if (lost) throw new MobileLeaseLostError();
    heartbeat = setInterval(() => { void renew(); }, options.heartbeatMs ?? 15_000);
    temporary = await mkdtemp(join(tmpdir(), "testimprint-mobile-app-"));
    let result: MobileRunResult;
    try {
      const appPath = await downloadConnectorApp({ ...options, directory: temporary, signal: controller.signal });
      result = await runMobileJob({ target: job.mobileTarget, connection: job.mobileConnection, steps: job.steps, targetUrl: job.targetUrl, networkMocks: job.networkMocks, parameters: job.parameters, contextVariables: job.contextVariables, secretValues: job.secretValues, qualityPolicy: job.qualityPolicy, signal: controller.signal, appPath, fetcher: transport, managedData: job.managedData,
        onManagedDataAction: async (phase, index, value) => { if (job.managedData) await request(`/api/connectors/data-lifecycle/jobs/${encodeURIComponent(job.runId)}/action`, { token: job.managedData.token, phase, index, ...value }, phase === "cleanup"); },
        onManagedDataCleanup: async (value) => { if (job.managedData) { const response = await request(`/api/connectors/data-lifecycle/jobs/${encodeURIComponent(job.runId)}/cleanup`, { token: job.managedData.token, ...value }, true); if (response.ok !== true) throw new Error("Managed test data cleanup is incomplete."); } },
        onEvidence: async (evidence) => { if (lost) throw new MobileLeaseLostError(); await request(`/api/connectors/mobile/jobs/${encodeURIComponent(job.runId)}/evidence`, { claimToken: job.claimToken, ...evidence }); },
      });
    } catch (error) {
      if (job.managedData) {
        const context = createRunnerContext({ targetUrl: job.targetUrl, allowPrivateApi: true, vars: { ...job.contextVariables, ...job.managedData.variables }, secretValues: [...(job.secretValues || []), ...job.managedData.secretValues], signal: AbortSignal.timeout(120_000) });
        let cleanupError: string | undefined;
        try { await runManagedDataPhase({ phase: "cleanup", data: job.managedData, context, onAction: async (index, value) => { await request(`/api/connectors/data-lifecycle/jobs/${encodeURIComponent(job.runId)}/action`, { token: job.managedData!.token, phase: "cleanup", index, ...value }, true); } }); } catch (cause) { cleanupError = redactMobileText(cause instanceof Error ? cause.message : "Managed cleanup failed.", context.secretValues); }
        await request(`/api/connectors/data-lifecycle/jobs/${encodeURIComponent(job.runId)}/cleanup`, { token: job.managedData.token, ok: !cleanupError, ...(cleanupError ? { error: cleanupError } : {}) }, true).catch(() => undefined);
      }
      if (lost) throw new MobileLeaseLostError();
      // An app-download failure occurs before any device command, and still
      // completes the owned run so its reservation is released promptly.
      const message = error instanceof Error ? error.message : "Mobile job setup failed.";
      result = { status: "error", duration: 0, stepResults: [], metrics: { executionError: message }, accessibility: {}, mobileResult: { error: message } };
    }
    if (lost) throw new MobileLeaseLostError();
    await request(`/api/connectors/jobs/${encodeURIComponent(job.runId)}/complete`, { ...result, claimToken: job.claimToken }, true);
    return result;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    options.signal?.removeEventListener("abort", cancel);
    if (temporary) await rm(temporary, { recursive: true, force: true });
  }
}
