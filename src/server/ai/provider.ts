import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import OpenAI from "openai";
import { z } from "zod";
import { BudgetError, meter } from "./usage";
import { hostedSpecKey, hostedSpecModel, resolveAI, type AIConfig } from "./config";
import { isHosted } from "../deployment";

type StructuredRequest<T> = {
  system: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  schema: z.ZodType<T>;
  schemaName: string;
  maxTokens?: number;
  signal?: AbortSignal;
  timeout?: number;
  ollamaNativeSchema?: boolean;
};

export class AIRequestTimeoutError extends Error {}
export class AIResponseError extends Error {}

// Never forward vendor error bodies. They can echo credentials, prompts and user data.
function providerError(error: unknown) {
  const status = error instanceof Error && "status" in error ? error.status : undefined;
  if (error instanceof OpenAI.APIConnectionTimeoutError || error instanceof Anthropic.APIConnectionTimeoutError
    || status === 408 || status === 504) {
    return new AIRequestTimeoutError("The AI request timed out. Try a shorter prompt or a smaller flow.");
  }
  if (status === 401 || status === 403) return new Error("AI authentication failed. Check the API key and model access.");
  if (status === 429) return new Error("AI usage limit reached. Check the provider quota or try again later.");
  if (status === 400 || status === 404 || status === 422) {
    return new Error("The AI provider rejected the request. Check the model ID and structured output support.");
  }
  return new Error("The AI provider did not return a valid structured response. Check connectivity and the selected model.");
}

function clientOptions({ apiKey, baseURL }: AIConfig, probe: boolean) {
  return {
    apiKey, baseURL, timeout: probe ? 25_000 : 90_000,
    maxRetries: 0, logLevel: "off" as const, fetchOptions: { redirect: "error" as const },
  };
}

// Environment-supplied auth headers must never be mixed with a workspace key.
export function safeAnthropic(config: AIConfig, probe = false) {
  return new Anthropic({ ...clientOptions(config, probe), authToken: null });
}

export function safeOpenAI(config: AIConfig, probe = false) {
  return new OpenAI({ ...clientOptions(config, probe), organization: null, project: null });
}

export async function requestStructured<T>(config: AIConfig, input: StructuredRequest<T>, probe = false) {
  const { model, provider } = config;
  const maxTokens = input.maxTokens ?? 1024;
  const hosted = isHosted();
  const hostedTask = (input.schemaName === "RequirementsToTests" && maxTokens === 4096)
    || (process.env.TESTIMPRINT_AI_SECURITY_GUIDANCE === "1" && input.schemaName === "SecurityGuidance" && maxTokens === 512);
  if (hosted && (probe || !hostedTask || provider !== "openai"
    || model !== hostedSpecModel || config.apiKey !== hostedSpecKey() || config.baseURL !== "https://api.openai.com/v1")) {
    throw new AIResponseError("This AI task is unavailable in the hosted beta.");
  }
  const options = { signal: input.signal, ...(input.timeout && { timeout: input.timeout }) };
  try {
    if (provider === "anthropic") {
      const format = zodOutputFormat(input.schema);
      const client = safeAnthropic(config, probe);
      const result = await meter(config, [input.system, input.messages, format.schema], maxTokens, () => client.messages.parse({
        model, max_tokens: maxTokens,
        system: probe ? input.system : [{ type: "text", text: input.system, cache_control: { type: "ephemeral" } }],
        messages: input.messages, output_config: { format },
      }, options));
      if (result.parsed_output == null || result.stop_reason !== "end_turn") throw new Error();
      return { parsed_output: result.parsed_output, stop_reason: result.stop_reason, model };
    }

    const client = safeOpenAI(config, probe);
    const jsonMode = provider === "deepseek";
    // The compatibility helper moves some constraints (including priority
    // enums) into descriptions. Keep reviewed remediation choices in the
    // schema itself so constrained decoders can return exact sentences.
    const native = provider === "ollama" && input.ollamaNativeSchema;
    const schema = native || input.schemaName === "SecurityGuidance"
      ? z.toJSONSchema(input.schema) : zodOutputFormat(input.schema).schema;
    const system = jsonMode
      ? input.system + "\nRespond only with a JSON object matching this schema: " + JSON.stringify(schema)
      : input.system;
    // Keep the entire input, including the fixed schema and prompt, inside
    // the conservative reservation in hosted-ai.ts even if templates change.
    if (hosted && Buffer.byteLength(JSON.stringify([system, input.messages, schema])) > 32_000) {
      throw new AIResponseError("The request exceeds the hosted AI input limit.");
    }
    const response = await meter(config, [system, input.messages, schema], maxTokens, () => client.chat.completions.create({
      model, messages: [{ role: "system", content: system }, ...input.messages],
      response_format: jsonMode
        ? { type: "json_object" }
        : { type: "json_schema", json_schema: { name: input.schemaName, schema, strict: true } },
      ...(native ? { temperature: 0.2 } : {}),
      ...(provider === "openai" ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
      ...(hosted ? { store: false, service_tier: "default" as const } : {}),
      ...(provider === "openrouter" ? { provider: { require_parameters: true } } : {}),
    }, options));
    const choice = response.choices[0];
    if (choice?.finish_reason !== "stop" || choice.message.refusal || !choice.message.content) {
      throw new AIResponseError("The AI response was incomplete. Try a shorter request.");
    }
    try {
      return { parsed_output: input.schema.parse(JSON.parse(choice.message.content)), stop_reason: choice.finish_reason, model };
    } catch {
      throw new AIResponseError("The AI response didn’t match the required format. Try again or simplify the request.");
    }
  } catch (error) {
    if (error instanceof BudgetError || error instanceof AIResponseError) throw error;
    throw providerError(error);
  }
}

export async function generateStructuredOutput<T>(options: StructuredRequest<T> & { workspaceId: string; model: string; automatic?: boolean }) {
  const config = await resolveAI(options.workspaceId, options.model, options.automatic);
  return requestStructured(config, options);
}

// Probe the proposed credentials before persistence without sending workspace content.
export async function testAI(config: AIConfig): Promise<void> {
  await requestStructured(config, {
    system: "This is a connection test. Reply in JSON only.",
    messages: [{ role: "user", content: 'Return {"status":"ok"}.' }],
    schema: z.strictObject({ status: z.enum(["ok"]) }),
    schemaName: "ConnectionTest",
    maxTokens: 512,
  }, true);
}
