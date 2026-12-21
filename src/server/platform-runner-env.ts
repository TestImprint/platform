import { PrismaClient, type Prisma } from "@prisma/client";

// Workers receive execution configuration, not API/session/Git/Vault/AI secrets.
const executionKeys = [
  "PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "TZ",
  "NODE_ENV", "DATABASE_URL", "ENVIRONMENT_SECRET_KEY", "ENVIRONMENT_SECRET_KEY_ID", "ENVIRONMENT_SECRET_KEYRING",
  "PLAYWRIGHT_BROWSERS_PATH", "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD", "SCREENSHOT_DIR", "SNAPSHOT_DIR", "MOBILE_APP_DIR",
  "ARTIFACT_STORAGE_PROVIDER", "S3_BUCKET", "S3_PREFIX", "S3_REGION", "S3_ENDPOINT", "S3_FORCE_PATH_STYLE",
  "ALLOW_PRIVATE_API_TARGETS", "ALLOW_PRIVATE_WEBHOOKS", "REDIS_TLS",
  "TESTIMPRINT_PREVIOUS_NAMESPACE",
] as const;
export function runnerEnvironment(token: string, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = Object.fromEntries(executionKeys.flatMap((key) => source[key] === undefined ? [] : [[key, source[key]]]));
  // Optional credentials have an explicit runner-specific source and should use
  // least-privilege S3/Redis identities, rather than inheriting API identities.
  for (const key of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_REGION", "AWS_DEFAULT_REGION", "REDIS_URL"]) if (source[`RUNNER_${key}`]) result[key] = source[`RUNNER_${key}`];
  return { ...result, TESTIMPRINT_RUN_CLAIM_TOKEN: token, TESTIMPRINT_ISOLATED_RUNNER: "1", DOTENV_CONFIG_PATH: process.platform === "win32" ? "NUL" : "/dev/null", DOTENV_CONFIG_QUIET: "true", RUN_QUEUE_WORKER_DISABLED: "1", HEALTH_TICK_DISABLED: "1" };
}

// SQLite permits one writer. A second connection waiting for that lock can
// starve the interactive transaction holding it on a low-CPU Prisma engine.
// Queue within this client and let SQLite continue to fence other processes.
export function sqliteRuntimeUrl(url: string | undefined, singleConnection = false) {
  if (!url?.startsWith("file:")) return url;
  const query = url.indexOf("?");
  if (query < 0) return url + "?connection_limit=1";
  const params = new URLSearchParams(url.slice(query + 1));
  if (params.has("connection_limit")) {
    if (!singleConnection) return url;
    params.set("connection_limit", "1");
    return url.slice(0, query + 1) + params;
  }
  return url + (url.endsWith("?") || url.endsWith("&") ? "" : "&") + "connection_limit=1";
}

export function createRuntimePrismaClient(options?: { singleConnection?: boolean }) {
  const url = process.env.DATABASE_URL;
  const datasourceUrl = sqliteRuntimeUrl(url, options?.singleConnection);
  const runtime: Prisma.PrismaClientOptions = datasourceUrl && datasourceUrl !== url ? { datasourceUrl } : {};
  if (process.env.TESTIMPRINT_ISOLATED_RUNNER !== "1") return new PrismaClient(runtime);
  // Prisma 6's constructor otherwise auto-loads the application's .env even when
  // the child starts with a clean environment. This internal constructor hook is
  // pinned/tested against the locked Prisma 6 runtime; regular API clients do not
  // use it. No generated files or schema are modified.
  const isolated = { __internal: { configOverride: (config: Record<string, unknown>) => ({ ...config, relativeEnvPaths: { rootEnvPath: null, schemaEnvPath: null }, injectableEdgeEnv: undefined }) } } as unknown as Prisma.PrismaClientOptions;
  return new PrismaClient({ ...isolated, ...runtime });
}
