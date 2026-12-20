// src/lib/assertions/anthropicClient.ts
import Anthropic from "@anthropic-ai/sdk";
import type { LLMClient } from "./llmClient";

const MODEL = "claude-haiku-4-5";

export class AnthropicLLMClient implements LLMClient {
  private client: Anthropic;

  constructor(apiKey?: string) {
    const key = apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error("ANTHROPIC_API_KEY is required for AnthropicLLMClient");
    this.client = new Anthropic({ apiKey: key });
  }

  async proposeAssertions(input: {
    systemPrompt: string;
    userMessage: string;
    schema: object;
  }): Promise<unknown> {
    const response = await this.client.messages.create({
      model: MODEL,
      max_tokens: 4096,
      system: [
        {
          type: "text",
          text: input.systemPrompt,
          cache_control: { type: "ephemeral" },
        },
      ],
      tools: [
        {
          name: "propose_assertions",
          description: "Return the proposed assertions for the recorded flow.",
          input_schema: input.schema as any,
        },
      ],
      tool_choice: { type: "tool", name: "propose_assertions" },
      messages: [{ role: "user", content: input.userMessage }],
    });

    for (const block of response.content) {
      if (block.type === "tool_use" && block.name === "propose_assertions") {
        return block.input;
      }
    }
    throw new Error("Anthropic response missing propose_assertions tool_use block");
  }
}
