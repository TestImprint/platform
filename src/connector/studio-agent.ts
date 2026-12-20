import { createHash } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { executeStudioJob } from "../lib/mobile/studio-driver";
import { collectDeviceSetup } from "../lib/mobile/setup-diagnostics";
import type { StudioJob } from "../lib/mobile/studio-types";
import type { MobileConnection } from "../lib/mobile/types";

export async function downloadStudioApp(job: StudioJob, options: { apiBaseUrl: string; token: string; directory: string; signal?: AbortSignal; fetcher?: typeof fetch }) {
  if (job.target.app?.kind !== "local") return undefined;
  const app = job.target.app;
  if (!app.checksum || !/^[a-f0-9]{64}$/i.test(app.checksum)) throw new Error("Studio app checksum is missing.");
  const response = await (options.fetcher ?? fetch)(new URL(`/api/connectors/studio/sessions/${encodeURIComponent(job.sessionId)}/app`, options.apiBaseUrl), { redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(options.signal ? [options.signal] : [])]), headers: { Authorization: `Bearer ${options.token}`, "X-Studio-Session-Token": job.sessionToken, "X-Studio-Command-Token": job.claimToken } });
  if (!response.ok || !response.body) throw new Error(`Studio app download failed (HTTP ${response.status}).`);
  const file = join(options.directory, basename(app.fileName || "application.apk").replace(/[^A-Za-z0-9._-]/g, "_"));
  const handle = await open(file, "wx", 0o600), reader = response.body.getReader(), hash = createHash("sha256"); let bytes = 0;
  try { while (true) { const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.byteLength; if (bytes > 200 * 1024 * 1024) throw new Error("Studio app exceeds 200MB."); hash.update(chunk.value); await handle.writeFile(chunk.value); } if (!bytes || hash.digest("hex") !== app.checksum) throw new Error("Studio app checksum verification failed."); return file; }
  catch (error) { await reader.cancel().catch(() => undefined); await rm(file, { force: true }); throw error; }
  finally { await handle.close(); }
}

/** Independent polling lets Studio remain responsive while normal tests run. */
export function startStudioPolling(options: { apiBaseUrl: string; token: () => string; onWarning?: (message: string) => void; mobileEnabled?: boolean; fetcher?: typeof fetch }) {
  let stopped = false, diagnosticRunning = false;
  const transport = options.fetcher ?? fetch, workers = new Set<Promise<void>>(), controllers = new Set<AbortController>(), known = new Map<string, StudioJob>();
  const request = async <T>(path: string, body: unknown): Promise<T> => { const response = await transport(new URL(path, options.apiBaseUrl), { method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000), headers: { Authorization: `Bearer ${options.token()}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }); if (!response.ok) throw new Error(`Studio connector request failed (HTTP ${response.status}).`); return response.json() as Promise<T>; };
  async function execute(job: StudioJob) {
    const controller = new AbortController(); controllers.add(controller); let directory: string | undefined, driverRan = false;
    const renew = () => request("/api/connectors/studio/heartbeat", { sessionId: job.sessionId, sessionToken: job.sessionToken }).catch(() => { controller.abort(); });
    const heartbeat = setInterval(() => { void renew(); }, 15_000);
    try {
      await renew(); if (controller.signal.aborted) return;
      let appPath;
      if (job.type === "start" && job.target.app?.kind === "local") { directory = await mkdtemp(join(tmpdir(), "testimprint-studio-app-")); appPath = await downloadStudioApp(job, { ...options, token: options.token(), directory, signal: controller.signal }); }
      driverRan = true;
      const result = await executeStudioJob(job, { appPath, signal: controller.signal, fetcher: transport });
      if (result.driverState?.sessionId) known.set(job.sessionId, { ...job, driverState: result.driverState }); else known.delete(job.sessionId);
      await request(`/api/connectors/studio/commands/${encodeURIComponent(job.commandId)}/complete`, { claimToken: job.claimToken, sessionToken: job.sessionToken, result });
    } catch (error) { options.onWarning?.(error instanceof Error ? error.message : "Studio connector command failed."); if (!driverRan) await request(`/api/connectors/studio/commands/${encodeURIComponent(job.commandId)}/complete`, { claimToken: job.claimToken, sessionToken: job.sessionToken, result: { error: "Studio app download or setup failed before driver creation." } }).catch(() => undefined); }
    finally { clearInterval(heartbeat); controllers.delete(controller); if (directory) await rm(directory, { recursive: true, force: true }); }
  }
  const loop = (async () => {
    while (!stopped) {
      try {
        if (options.mobileEnabled !== false && workers.size < 4) { const { job } = await request<{ job: StudioJob | null }>("/api/connectors/studio/claim", {}); if (job) { const work = execute(job); workers.add(work); void work.finally(() => workers.delete(work)); } }
        if (!diagnosticRunning) { const { job } = await request<{ job: { id: string; claimToken: string; connection?: MobileConnection } | null }>("/api/connectors/studio/setup/claim", {}); if (job) { diagnosticRunning = true; const diagnostic = collectDeviceSetup({ connection: job.connection }).then((report) => request(`/api/connectors/studio/setup/${encodeURIComponent(job.id)}/complete`, { claimToken: job.claimToken, report })).catch((error) => options.onWarning?.(error instanceof Error ? error.message : "Device diagnostics failed.")).finally(() => { diagnosticRunning = false; }); void diagnostic; } }
      } catch (error) { options.onWarning?.(error instanceof Error ? error.message : "Studio poll failed."); }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  })();
  return { async stop() { stopped = true; controllers.forEach((controller) => controller.abort()); await loop; await Promise.allSettled(workers); for (const job of known.values()) { try { const result = await executeStudioJob({ ...job, type: "stop" }, { fetcher: transport }); await request(`/api/connectors/studio/sessions/${encodeURIComponent(job.sessionId)}/disconnect`, { sessionToken: job.sessionToken, cleanupRequired: !!result.cleanupRequired, error: result.error }); } catch { /* Server lease expiry quarantines unconfirmed cleanup. */ } } } };
}
