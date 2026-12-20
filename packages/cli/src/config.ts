import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";

const CONFIG_DIR = join(homedir(), ".testimprint");
const CONFIG_PATH = join(CONFIG_DIR, "config.json");

export type CliConfig = {
  apiUrl: string;
  apiKey?: string;
};

const DEFAULT_API_URL = "http://localhost:3001";

export function readConfig(): CliConfig {
  if (!existsSync(CONFIG_PATH)) {
    return { apiUrl: DEFAULT_API_URL };
  }
  try {
    const raw = readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<CliConfig>;
    return {
      apiUrl: parsed.apiUrl ?? DEFAULT_API_URL,
      apiKey: parsed.apiKey,
    };
  } catch {
    return { apiUrl: DEFAULT_API_URL };
  }
}

export function writeConfig(config: CliConfig): void {
  if (!existsSync(CONFIG_DIR)) {
    mkdirSync(CONFIG_DIR, { recursive: true });
  }
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), "utf8");
  // chmod 600 on POSIX so the API key isn't world-readable. No-op on Windows.
  try {
    chmodSync(CONFIG_PATH, 0o600);
  } catch {
    /* Windows or restricted FS - ignore */
  }
}

/**
 * Merge stored config with environment overrides. CLI flags should be applied
 * by the command itself before passing to {@link createApiClient}.
 */
export function resolveConfig(overrides?: Partial<CliConfig>): CliConfig {
  const file = readConfig();
  return {
    apiUrl: overrides?.apiUrl || process.env.TESTIMPRINT_API_URL || file.apiUrl,
    apiKey: overrides?.apiKey || process.env.TESTIMPRINT_API_KEY || file.apiKey,
  };
}

export function configPath(): string {
  return CONFIG_PATH;
}
