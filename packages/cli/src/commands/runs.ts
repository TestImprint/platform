import { projectQuery } from "./projects.js";
import { createApiClient, type ApiClient } from "../api.js";
import { resolveConfig } from "../config.js";
import { dim, info, statusColor, table } from "../output.js";

const POLL_INTERVAL_MS = 2_000;

export type RunVerdict = {
  status: "pending" | "passed" | "failed";
  terminal: boolean;
  effectiveRunId: string;
  reasons: string[];
  attempts: number;
};

type WatchedRun = { id: string; status: string; duration: number | null; qualityVerdict: RunVerdict };

type RunRow = {
  id: string;
  status: string;
  duration: number | null;
  targetUrl: string;
  environment: string;
  flow: { name: string };
  createdAt: string;
};

export async function waitForRun(
  client: ApiClient,
  runId: string,
  timeoutMs: number,
): Promise<WatchedRun> {
  const start = Date.now();
  let lastStatus = "";
  while (true) {
    const run = await client.request<WatchedRun>(
      `/api/runs/${runId}`,
    );
    if (!run.qualityVerdict) throw new Error("Server did not return a quality verdict. Upgrade TestImprint before waiting on a release gate.");
    const currentStatus = `${run.qualityVerdict.status}:${run.qualityVerdict.reasons.join(",")}`;
    if (currentStatus !== lastStatus) {
      info(dim(`  · ${new Date().toISOString().slice(11, 19)} ${statusColor(run.qualityVerdict.status)} ${run.qualityVerdict.reasons.join(", ")}`));
      lastStatus = currentStatus;
    }
    if (run.qualityVerdict.terminal) return run;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for run ${runId} after ${timeoutMs / 1000}s`);
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

export async function runsListCommand(opts: { project?: string;
  api?: string;
  limit?: string;
  status?: string;
  flow?: string;
  suite?: string;
}): Promise<void> {
  const client = createApiClient(resolveConfig({ apiUrl: opts.api }));
  const sp = await projectQuery(client, opts.project);
  if (opts.limit) sp.set("limit", opts.limit);
  if (opts.status) sp.set("status", opts.status);
  if (opts.flow) sp.set("flowId", opts.flow);
  if (opts.suite) sp.set("suiteId", opts.suite);
  const qs = sp.toString();

  const runs = await client.request<RunRow[]>(`/api/runs${qs ? `?${qs}` : ""}`);
  info(
    table(
      runs.map((r) => ({
        id: r.id,
        status: r.status,
        flow: r.flow.name.slice(0, 40),
        env: r.environment,
        duration: r.duration ? `${r.duration}ms` : "-",
        created: new Date(r.createdAt).toISOString().slice(0, 19).replace("T", " "),
      })),
      [
        { key: "id", label: "ID" },
        { key: "status", label: "Status" },
        { key: "flow", label: "Flow" },
        { key: "env", label: "Env" },
        { key: "duration", label: "Duration" },
        { key: "created", label: "Created" },
      ],
    ),
  );
}

export async function runsStatusCommand(
  runId: string,
  opts: { api?: string; json?: boolean },
): Promise<void> {
  const client = createApiClient(resolveConfig({ apiUrl: opts.api }));
  const run = await client.request<unknown>(`/api/runs/${runId}`);
  if (opts.json) {
    info(JSON.stringify(run, null, 2));
    return;
  }
  const r = run as RunRow & { finishedAt: string | null; qualityVerdict?: RunVerdict };
  info(`Run:        ${r.id}`);
  info(`Status:     ${statusColor(r.status)}`);
  if (r.qualityVerdict) info(`Quality:    ${statusColor(r.qualityVerdict.status)} ${r.qualityVerdict.reasons.join(", ")}`);
  info(`Flow:       ${r.flow.name}`);
  info(`Env:        ${r.environment}`);
  info(`Target URL: ${r.targetUrl}`);
  info(`Duration:   ${r.duration ?? "-"}ms`);
  info(`Created:    ${r.createdAt}`);
  info(`Finished:   ${r.finishedAt ?? "-"}`);
}

export async function runsWatchCommand(
  runId: string,
  opts: { api?: string; timeout?: string },
): Promise<void> {
  const client = createApiClient(resolveConfig({ apiUrl: opts.api }));
  const timeoutMs = (parseInt(opts.timeout ?? "300") || 300) * 1000;
  const final = await waitForRun(client, runId, timeoutMs);
  info(`Quality: ${statusColor(final.qualityVerdict.status)} (${final.qualityVerdict.attempts} attempt(s)) ${final.qualityVerdict.reasons.join(", ")}`);
  if (final.qualityVerdict.status !== "passed") process.exit(1);
}
