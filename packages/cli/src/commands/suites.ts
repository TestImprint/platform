import { projectQuery } from "./projects.js";
import { createApiClient } from "../api.js";
import { resolveConfig } from "../config.js";
import { error, info, statusColor, table } from "../output.js";
import { waitForRun } from "./runs.js";

type SuiteSummary = {
  id: string;
  name: string;
  description: string | null;
  _count?: { suiteFlows: number };
  updatedAt: string;
};

type EnvironmentSummary = {
  id: string;
  name: string;
};

export async function suitesListCommand(opts: { project?: string; api?: string }): Promise<void> {
  const client = createApiClient(resolveConfig({ apiUrl: opts.api }));
  const query = await projectQuery(client, opts.project);
  const suites = await client.request<SuiteSummary[]>(`/api/suites${query.size ? `?${query}` : ""}`);
  info(
    table(
      suites.map((s) => ({
        id: s.id,
        name: s.name,
        flows: s._count?.suiteFlows ?? "-",
        updated: new Date(s.updatedAt).toISOString().slice(0, 19).replace("T", " "),
      })),
      [
        { key: "id", label: "ID" },
        { key: "name", label: "Name" },
        { key: "flows", label: "Flows" },
        { key: "updated", label: "Updated" },
      ],
    ),
  );
}

export async function suitesRunCommand(
  suiteId: string,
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

  const payload: Record<string, unknown> = {
    browser: opts.browser ?? "chromium",
  };
  if (environmentId) payload.environmentId = environmentId;
  if (opts.url) payload.targetUrl = opts.url;
  if (opts.location) payload.locationId = opts.location;

  const launched = await client.request<{
    suiteId: string;
    runs: Array<{ id: string; flowId: string }>;
  }>(`/api/suites/${suiteId}/run`, { method: "POST", body: JSON.stringify(payload) });

  info(`Suite ${launched.suiteId} dispatched ${launched.runs.length} run(s):`);
  for (const r of launched.runs) info(`  · ${r.id}`);

  if (opts.wait) {
    const timeoutMs = (parseInt(opts.timeout ?? "600") || 600) * 1000;
    let allPassed = true;
    for (const r of launched.runs) {
      info(`Waiting on ${r.id}…`);
      const final = await waitForRun(client, r.id, timeoutMs);
      info(`  → ${statusColor(final.qualityVerdict.status)} (${final.qualityVerdict.attempts} attempt(s)) ${final.qualityVerdict.reasons.join(", ")}`);
      if (final.qualityVerdict.status !== "passed") allPassed = false;
    }
    if (!allPassed) process.exit(1);
  }
}
