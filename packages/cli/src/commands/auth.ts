import { stdin } from "node:process";
import { createInterface } from "node:readline";
import { createApiClient } from "../api.js";
import {
  configPath,
  resolveConfig,
  writeConfig,
  type CliConfig,
} from "../config.js";
import { error, info, success } from "../output.js";

async function prompt(question: string, hidden = false): Promise<string> {
  const rl = createInterface({ input: stdin, output: process.stdout });
  if (hidden) {
    // Mute terminal echo while typing - best-effort, not perfectly secure on
    // every shell, but good enough to avoid keys being visible on screen.
    const muted = (rl as unknown as { _writeToOutput: (s: string) => void });
    const orig = muted._writeToOutput?.bind(muted);
    if (orig) muted._writeToOutput = (s: string) => orig(s.includes(question) ? s : "");
  }
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

export async function loginCommand(opts: { api?: string; key?: string }): Promise<void> {
  const apiUrl =
    opts.api || process.env.TESTIMPRINT_API_URL || resolveConfig().apiUrl;

  let key = opts.key || process.env.TESTIMPRINT_API_KEY;
  if (!key) {
    key = await prompt("Paste your TestImprint API key (qvk_...): ", true);
  }
  if (!key) {
    error("No API key provided.");
    process.exit(1);
  }

  // Validate by hitting /whoami before saving
  const client = createApiClient({ apiUrl, apiKey: key }, true);
  try {
    const me = await client.request<{
      user: { email: string };
      workspace: { name: string; role: string };
    }>("/api/auth/whoami");
    const config: CliConfig = { apiUrl, apiKey: key };
    writeConfig(config);
    success(
      `Logged in as ${me.user.email} (workspace: ${me.workspace.name}, role: ${me.workspace.role}).`,
    );
    info(`Config saved to ${configPath()}`);
  } catch (err) {
    error(
      err instanceof Error
        ? `Login failed: ${err.message}`
        : "Login failed: unknown error",
    );
    process.exit(1);
  }
}

export async function whoamiCommand(opts: { api?: string }): Promise<void> {
  const config = resolveConfig({ apiUrl: opts.api });
  const client = createApiClient(config, true);
  const me = await client.request<{
    user: { email: string; name: string | null };
    workspace: { name: string; slug: string; role: string };
  }>("/api/auth/whoami");
  info(`Email:     ${me.user.email}`);
  info(`Name:      ${me.user.name ?? "(unset)"}`);
  info(`Workspace: ${me.workspace.name} (${me.workspace.slug})`);
  info(`Role:      ${me.workspace.role}`);
  info(`API:       ${config.apiUrl}`);
}

export async function logoutCommand(): Promise<void> {
  const cfg = resolveConfig();
  writeConfig({ apiUrl: cfg.apiUrl, apiKey: undefined });
  success("Logged out. API key removed from local config.");
}
