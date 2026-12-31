import { validRun } from "../../../verification.js";
import { projectQuery } from "./projects.js";
import { createApiClient } from "../api.js";
import { resolveConfig } from "../config.js";
import { error, info, statusColor, table } from "../output.js";
import { timeoutSeconds, waitForRun } from "./runs.js";

type FlowSummary = {
  id: string;
  name: string;
  source: string;
  stepCount: number;
  createdAt: string;
};

type EnvironmentSummary = {
  id: string;
  name: string;
  label: string;
  baseUrl: string;
  isDefault: boolean;
};

export async function flowsListCommand(opts: { project?: string; api?: string }): Promise<void> {
  const client = createApiClient(resolveConfig({ apiUrl: opts.api }));
  const query = await projectQuery(client, opts.project);
  const flows = await client.request<FlowSummary[]>(`/api/flows${query.size ? `?${query}` : ""}`);
  info(
    table(
      flows.map((f) => ({
        id: f.id,
        name: f.name.length > 50 ? f.name.slice(0, 47) + "…" : f.name,
        source: f.source,
        steps: f.stepCount,
        created: new Date(f.createdAt).toISOString().slice(0, 19).replace("T", " "),
      })),
      [
        { key: "id", label: "ID" },
        { key: "name", label: "Name" },
        { key: "source", label: "Source" },
        { key: "steps", label: "Steps" },
        { key: "created", label: "Created" },
      ],
    ),
  );
}

export async function flowsRunCommand(
  flowId: string,
  opts: {
    api?: string;
    env?: string;
    url?: string;
    browser?: string;
    location?: string;
    wait?: boolean;
    timeout?: string;
  },
): Promise<void> {
  const config = resolveConfig({ apiUrl: opts.api });
  const client = createApiClient(config);

  // Resolve --env (name) → environmentId
  let environmentId: string | undefined;
  if (opts.env) {
    const envs = await client.request<EnvironmentSummary[]>("/api/environments");
    const match = envs.find((e) => e.name === opts.env || e.id === opts.env);
    if (!match) {
      error(`Environment "${opts.env}" not found in this workspace.`);
      process.exit(1);
    }
    environmentId = match.id;
  }

  if (!environmentId && !opts.url) {
    error("Provide either --env <name> or --url <https://...>");
    process.exit(1);
  }

  const timeoutMs = opts.wait ? timeoutSeconds(opts.timeout ?? "300") : 0;
  const payload: Record<string, unknown> = {
    browser: opts.browser ?? "chromium",
  };
  if (environmentId) payload.environmentId = environmentId;
  if (opts.url) payload.targetUrl = opts.url;
  if (opts.location) payload.locationId = opts.location;

  const run = await client.request<{ id: string; status: string }>(
    `/api/flows/${encodeURIComponent(flowId)}/run`,
    { method: "POST", body: JSON.stringify(payload) },
  );

  if (!validRun(run)) throw new Error("Flow dispatch did not return a run ID.");
  info(`Run ${run.id} dispatched (status: ${statusColor(run.status)}).`);

  if (opts.wait) {
    const final = await waitForRun(client, run.id, timeoutMs);
    info(`Quality: ${statusColor(final.qualityVerdict.status)} (${final.qualityVerdict.attempts} attempt(s)) ${final.qualityVerdict.reasons.join(", ")}`);
    if (final.qualityVerdict.status !== "passed") {
      process.exit(1);
    }
  }
}
