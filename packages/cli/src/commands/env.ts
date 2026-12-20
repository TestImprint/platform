import { createApiClient } from "../api.js";
import { resolveConfig } from "../config.js";
import { error, info, table } from "../output.js";

type EnvironmentSummary = {
  id: string;
  name: string;
  label: string;
  baseUrl: string;
  isDefault: boolean;
  variableCount: number;
};

type EnvVar = {
  id: string;
  key: string;
  isSecret: boolean;
  value: string | null;
  preview: string | null;
};

export async function envListCommand(opts: { api?: string }): Promise<void> {
  const client = createApiClient(resolveConfig({ apiUrl: opts.api }));
  const envs = await client.request<EnvironmentSummary[]>("/api/environments");
  info(
    table(
      envs.map((e) => ({
        name: e.name,
        label: e.label,
        baseUrl: e.baseUrl,
        vars: e.variableCount,
        default: e.isDefault ? "yes" : "",
      })),
      [
        { key: "name", label: "Name" },
        { key: "label", label: "Label" },
        { key: "baseUrl", label: "Base URL" },
        { key: "vars", label: "Vars" },
        { key: "default", label: "Default" },
      ],
    ),
  );
}

async function resolveEnvByName(
  client: ReturnType<typeof createApiClient>,
  nameOrId: string,
): Promise<EnvironmentSummary> {
  const envs = await client.request<EnvironmentSummary[]>("/api/environments");
  const match = envs.find((e) => e.name === nameOrId || e.id === nameOrId);
  if (!match) {
    error(`Environment "${nameOrId}" not found.`);
    process.exit(1);
  }
  return match!;
}

/**
 * Prints variables for an environment. With --shell, emits `export KEY=value`
 * lines suitable for `eval $(testimprint env get staging --shell)`. Secret values
 * are revealed via the owner-only reveal endpoint, so this requires owner
 * privilege on the workspace.
 */
export async function envGetCommand(
  nameOrId: string,
  opts: { api?: string; shell?: boolean; json?: boolean; reveal?: boolean },
): Promise<void> {
  const client = createApiClient(resolveConfig({ apiUrl: opts.api }));
  const env = await resolveEnvByName(client, nameOrId);
  const vars = await client.request<EnvVar[]>(
    `/api/environments/${env.id}/variables`,
  );

  // For --shell or --reveal, fetch plaintext for any secret values
  const shouldReveal = !!opts.shell || !!opts.reveal;
  const resolved: Array<{ key: string; value: string; isSecret: boolean }> = [];
  for (const v of vars) {
    if (v.isSecret && shouldReveal) {
      const r = await client.request<{ key: string; value: string }>(
        `/api/environments/${env.id}/variables/${v.id}/reveal`,
        { method: "POST" },
      );
      resolved.push({ key: v.key, value: r.value, isSecret: true });
    } else {
      resolved.push({
        key: v.key,
        value: v.isSecret ? (v.preview ?? "********") : (v.value ?? ""),
        isSecret: v.isSecret,
      });
    }
  }

  if (opts.json) {
    info(
      JSON.stringify(
        {
          name: env.name,
          baseUrl: env.baseUrl,
          variables: Object.fromEntries(resolved.map((v) => [v.key, v.value])),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (opts.shell) {
    info(`# TestImprint environment: ${env.name} (${env.label})`);
    info(`export TESTIMPRINT_BASE_URL=${shellQuote(env.baseUrl)}`);
    for (const v of resolved) {
      info(`export ${v.key}=${shellQuote(v.value)}`);
    }
    return;
  }

  info(`Environment: ${env.label} (${env.name})`);
  info(`Base URL:    ${env.baseUrl}`);
  info("");
  info(
    table(
      resolved.map((v) => ({
        key: v.key,
        value: v.value,
        secret: v.isSecret ? "yes" : "",
      })),
      [
        { key: "key", label: "Key" },
        { key: "value", label: "Value" },
        { key: "secret", label: "Secret" },
      ],
    ),
  );
}

function shellQuote(value: string): string {
  // Use single quotes; escape any embedded single quotes by closing and reopening.
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
