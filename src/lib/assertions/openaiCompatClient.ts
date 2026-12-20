// src/lib/assertions/openaiCompatClient.ts
import OpenAI from "openai";
import type { LLMClient } from "./llmClient";

export class OpenAICompatLLMClient implements LLMClient {
  private client: OpenAI;
  private model: string;

  constructor(opts?: { baseURL?: string; apiKey?: string; model?: string }) {
    const baseURL = opts?.baseURL ?? process.env.LLM_LOCAL_BASE_URL ?? "http://localhost:1234/v1";
    const apiKey = opts?.apiKey ?? process.env.LLM_LOCAL_API_KEY ?? "lm-studio";
    this.model = opts?.model ?? process.env.LLM_LOCAL_MODEL ?? "qwen2.5-7b-instruct";
    this.client = new OpenAI({ baseURL, apiKey });
  }

  async proposeAssertions(input: {
    systemPrompt: string;
    userMessage: string;
    schema: object;
  }): Promise<unknown> {
    const response = await this.client.chat.completions.create({
      model: this.model,
      messages: [
        { role: "system", content: input.systemPrompt },
        { role: "user", content: input.userMessage },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "propose_assertions",
          schema: input.schema as any,
          strict: true,
        },
      },
      temperature: 0.1,
    });

    const content = response.choices[0]?.message?.content;
    if (!content) throw new Error("OpenAI-compat response had no content");
    try {
      return JSON.parse(content);
    } catch (err) {
      throw new Error(`OpenAI-compat response was not valid JSON: ${(err as Error).message}`);
    }
  }
}
