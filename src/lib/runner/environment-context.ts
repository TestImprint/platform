import type { PrismaClient } from "@prisma/client";
import { decryptSecret, maskSecrets } from "../../server/secret-crypto";
import { normalizeAssertion } from "./assertions";
import type { FlowStep } from "./types";
import { interpolateXmlBody, isXmlBody } from "../soap";
import { resolveSecretValue } from "../../server/platform-secrets";

/**
 * Resolved environment context loaded once at run start. Variables are
 * pre-decrypted into a flat map and the secret values are kept separately
 * so we can mask them in run output.
 */
export type EnvironmentContext = {
  baseUrl: string | null; // null when running ad-hoc against a free-form URL
  variables: Record<string, string>;
  secretValues: string[];
};

const VAR_RE = /\{\{\s*([A-Z][A-Z0-9_]*)\s*\}\}/g;

export const EMPTY_ENV_CONTEXT: EnvironmentContext = {
  baseUrl: null,
  variables: {},
  secretValues: [],
};

export async function loadEnvironmentContext(
  prisma: Pick<PrismaClient, "environment">,
  environmentId: string | null,
  frozenSnapshot?: string | null,
): Promise<EnvironmentContext> {
  if (frozenSnapshot) {
    const context = JSON.parse(decryptSecret(frozenSnapshot)) as EnvironmentContext;
    if (!context || typeof context.variables !== "object" || !Array.isArray(context.secretValues)) throw new Error("Frozen run environment is invalid.");
    return context;
  }
  if (!environmentId) return EMPTY_ENV_CONTEXT;

  const env = await prisma.environment.findUnique({
    where: { id: environmentId },
    include: { variables: true },
  });
  if (!env) return EMPTY_ENV_CONTEXT;

  const variables: Record<string, string> = {};
  const secretValues: string[] = [];
  for (const v of env.variables) {
    try {
      const value = v.isSecret ? await resolveSecretValue(decryptSecret(v.value)) : v.value;
      variables[v.key] = value;
      if (v.isSecret) secretValues.push(value);
    } catch (err) {
      throw new Error(`Secret variable ${v.key} could not be resolved.`, { cause: err });
    }
  }

  return { baseUrl: env.baseUrl, variables, secretValues };
}

/** Replace `{{VAR}}` tokens, leaving unknown tokens untouched. */
export function interpolate(
  input: string | null | undefined,
  ctx: EnvironmentContext,
): string {
  if (!input) return input ?? "";
  return input.replace(VAR_RE, (whole, key: string) => {
    const v = ctx.variables[key];
    return v !== undefined ? v : whole;
  });
}

/**
 * Swap the origin of `recordedUrl` with `ctx.baseUrl`, preserving the path,
 * query, and hash. If we don't have a baseUrl (ad-hoc run) or the recorded
 * URL isn't parseable, return the original.
 */
export function rebaseUrl(
  recordedUrl: string | null | undefined,
  ctx: EnvironmentContext,
): string {
  if (!recordedUrl) return recordedUrl ?? "";
  if (!ctx.baseUrl) return recordedUrl;
  try {
    const recorded = new URL(recordedUrl);
    const base = new URL(ctx.baseUrl);
    recorded.protocol = base.protocol;
    recorded.host = base.host;
    return recorded.toString();
  } catch {
    return recordedUrl;
  }
}

/**
 * Apply env context to a single step: rebase the URL, interpolate the value.
 * Selectors and DOM-derived fields are left alone - variable substitution
 * inside selectors is too footgun-prone for v1.
 */
export function applyEnvToStep(step: FlowStep, ctx: EnvironmentContext): FlowStep {
  step = normalizeAssertion(step);
  return {
    ...step,
    url: rebaseUrl(step.url, ctx),
    value: step.value !== undefined ? interpolate(step.value, ctx) : step.value,
    ...(step.advanced?.kind === "branch" ? { advanced: { ...step.advanced, thenSteps: step.advanced.thenSteps.map((child) => applyEnvToStep(child, ctx)), elseSteps: step.advanced.elseSteps?.map((child) => applyEnvToStep(child, ctx)) } } : step.advanced?.kind === "loop" ? { advanced: { ...step.advanced, body: step.advanced.body.map((child) => applyEnvToStep(child, ctx)) } } : step.advanced?.kind === "actors" ? { advanced: { ...step.advanced, actors: step.advanced.actors.map((actor) => ({ ...actor, steps: actor.steps.map((child) => applyEnvToStep(child, ctx)) })) } } : {}),
    ...(step.mobile ? { mobile: { ...step.mobile, ...(step.mobile.value !== undefined ? { value: interpolate(step.mobile.value, ctx) } : {}), ...(step.mobile.assertion ? { assertion: { ...step.mobile.assertion, ...(step.mobile.assertion.expected !== undefined ? { expected: interpolate(step.mobile.assertion.expected, ctx) } : {}) } } : {}) } } : {}),
    ...(step.api ? { api: {
      ...step.api,
      url: interpolate(step.api.url, ctx),
      headers: Object.fromEntries(Object.entries(step.api.headers ?? {}).map(([key, value]) => [key, interpolate(value, ctx)])),
      body: step.api.body === undefined ? undefined : isXmlBody(step.api)
        ? interpolateXmlBody(step.api.body, ctx.variables) : interpolate(step.api.body, ctx),
    } } : {}),
  };
}

/** Mask any secret values that leaked into a string about to be persisted. */
export function maskRunOutput(
  input: string | null | undefined,
  ctx: EnvironmentContext,
): string | null {
  if (input == null) return null;
  return maskSecrets(input, ctx.secretValues);
}
