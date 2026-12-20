export const aiProviderIds = ["anthropic", "openai", "openrouter", "deepseek", "ollama"] as const;
export type AIProvider = typeof aiProviderIds[number];
export const aiProviders = {
  anthropic: { name: "Anthropic", model: "claude-haiku-4-5" },
  openai: { name: "OpenAI", model: "gpt-4o-mini" },
  openrouter: { name: "OpenRouter", model: "openai/gpt-4o-mini" },
  ollama: { name: "Ollama / local", model: "llama3.2" },
  deepseek: { name: "DeepSeek", model: "deepseek-flash" },
} as const;
export function isAIProvider(value: unknown): value is AIProvider {
  return typeof value === "string" && Object.hasOwn(aiProviders, value);
}

export type HostedAIPilot = {
  workspaceId: string;
  provider: "openai";
  model: string;
  used: number;
  limit: number;
  paused: boolean;
};
export type AIStatus = {
  source: "workspace" | "server" | "disabled";
  provider: AIProvider | null;
  model: string | null;
  configurableModel: boolean;
  pilot?: HostedAIPilot | null;
};
export type AISettings = AIStatus & {
  workspaceId: string;
  localAvailable?: boolean;
  saved: { provider: AIProvider; model: string; automatic: boolean }[];
};
