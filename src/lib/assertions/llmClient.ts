// src/lib/assertions/llmClient.ts

export interface LLMClient {
  /**
   * Calls the underlying model with a structured-output request and returns
   * the raw parsed JSON. Caller is responsible for schema validation.
   */
  proposeAssertions(input: {
    systemPrompt: string;
    userMessage: string;
    schema: object;
  }): Promise<unknown>;
}

export type LLMProvider = "anthropic" | "local";

export function getLLMProvider(): LLMProvider {
  const v = (process.env.LLM_PROVIDER ?? "anthropic").toLowerCase();
  if (v === "local") return "local";
  return "anthropic";
}

import { AnthropicLLMClient } from "./anthropicClient";
import { OpenAICompatLLMClient } from "./openaiCompatClient";

let cached: LLMClient | null = null;

export function getLLMClient(): LLMClient {
  if (cached) return cached;
  const provider = getLLMProvider();
  cached = provider === "local" ? new OpenAICompatLLMClient() : new AnthropicLLMClient();
  return cached;
}

// Test-only: reset the cached singleton.
export function __resetLLMClientForTests(): void {
  cached = null;
}
