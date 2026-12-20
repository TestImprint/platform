import { aiProviders, isAIProvider, type AIProvider, type AIStatus } from "../../lib/ai-settings";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import { decryptSecret } from "../secret-crypto";

export type AIConfig = { workspaceId?: string; provider: AIProvider; apiKey: string; model: string; baseURL: string };
const origins: Record<Exclude<AIProvider, "ollama">, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  deepseek: "https://api.deepseek.com/v1",
};
export class AIUnavailable extends Error {}
export const hostedSpecModel = "gpt-5.4-mini-2026-03-17";

// Hosted credentials are reserved exclusively for reviewed manual test drafts.
// Neither saved connections nor the appliance environment may be used instead.
export function hostedSpecKey() {
  const key = process.env.TESTIMPRINT_AI_API_KEY?.trim();
  return isHosted() && key && /^[!-~]{8,4096}$/.test(key) && !/^(?:replace|change)[_-]?me/i.test(key) ? key : null;
}
// Only the appliance operator can choose the local inference endpoint.
// Never send saved cloud credentials or accept a client-submitted origin.
export function localOrigin() {
  try {
    const url = new URL(process.env.OLLAMA_BASE_URL || "");
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url.origin + (url.pathname === "/" ? "/v1" : url.pathname.replace(/\/+$/, ""));
  } catch { return null; }
}
export function workspaceConfig(provider: AIProvider, apiKey: string, model: string): AIConfig {
  if (provider === "ollama") {
    const baseURL = localOrigin();
    if (!baseURL) throw new AIUnavailable("Ask the operator to configure OLLAMA_BASE_URL.");
    return { provider, apiKey: process.env.OLLAMA_API_KEY || "ollama", model, baseURL };
  }
  return { provider, apiKey, model, baseURL: origins[provider] };
}

// Operator overrides never apply to a workspace-supplied credential.
function serverConfig(preferredModel?: string): AIConfig | null {
  const provider = process.env.AI_PROVIDER?.toLowerCase() || "anthropic";
  if (!isAIProvider(provider)) return null;
  if (provider === "ollama") return localOrigin() ? workspaceConfig(provider, "", process.env.AI_MODEL || aiProviders.ollama.model) : null;
  const apiKey = process.env[provider.toUpperCase() + "_API_KEY"] ||
    (provider === "deepseek" ? process.env.OPENAI_API_KEY : undefined);
  if (!apiKey) return null;
  const baseURL = provider === "anthropic" ? process.env.ANTHROPIC_BASE_URL : process.env.AI_BASE_URL;
  const model = process.env.AI_MODEL || (provider === "anthropic" && preferredModel) || aiProviders[provider].model;
  return { provider, apiKey, model, baseURL: baseURL || origins[provider] };
}

export function publicStatus(active: string | null, saved: { provider: string; model: string }[]): AIStatus {
  const config = active === null ? serverConfig() : saved.find(row => row.provider === active);
  const provider = config?.provider;
  if (!config || !isAIProvider(provider) || (provider === "ollama" && !localOrigin())) {
    return { source: active === null ? "server" : "disabled", provider: null, model: null, configurableModel: false };
  }
  return {
    source: active === null ? "server" : "workspace", provider, model: config.model,
    configurableModel: active === null && provider === "anthropic" && !process.env.AI_MODEL,
  };
}

export async function workspaceAI(workspaceId: string, automatic = false): Promise<AIConfig | null> {
  if (isHosted()) throw new AIUnavailable("Workspace AI connections are unavailable in the hosted beta.");
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId }, select: { activeAiProvider: true },
  });
  if (!workspace) throw new AIUnavailable("Workspace unavailable.");
  const provider = workspace.activeAiProvider;
  if (provider === null) return null;
  if (!isAIProvider(provider)) throw new AIUnavailable("AI is disabled in this workspace.");
  const saved = await prisma.workspaceAiProvider.findUnique({ where: { workspaceId_provider: { workspaceId, provider } } });
  if (!saved) throw new AIUnavailable("Review the workspace AI connection in Settings.");
  if (automatic && !saved.automatic) throw new AIUnavailable("Automatic AI requests are off.");
  try {
    return { ...workspaceConfig(provider, decryptSecret(saved.encryptedApiKey), saved.model), workspaceId };
  } catch (err) {
    if (err instanceof AIUnavailable) throw err;
    throw new AIUnavailable("The saved AI key is unavailable. Replace it in Settings.");
  }
}

export async function resolveAI(workspaceId: string | undefined, preferredModel?: string, automatic = false): Promise<AIConfig> {
  if (isHosted()) throw new AIUnavailable("This AI task is unavailable in the hosted beta.");
  const config = workspaceId ? await workspaceAI(workspaceId, automatic) : null;
  if (config) return config;
  const server = serverConfig(preferredModel);
  if (!server) throw new AIUnavailable("AI is not configured. Ask a workspace administrator to open Settings → AI providers.");
  return { ...server, workspaceId };
}
