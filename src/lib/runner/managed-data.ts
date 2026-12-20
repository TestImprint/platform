import type { BrowserContextOptions } from "playwright";
import { executeApiStep, redactApiEvidence, type ApiExecutionContext } from "./api-steps";
import type { ApiRequestDefinition, FlowStep } from "./types";
export type ManagedRunData = { runId: string; token: string; expiresAt: string; variables: Record<string, string>; secretValues: string[]; storageState?: Exclude<BrowserContextOptions["storageState"], string | undefined>; setupActions: ApiRequestDefinition[]; cleanupActions: ApiRequestDefinition[]; completedActions?: { setup: number[]; cleanup: number[] } };
export type ManagedDataActionResult = { ok: boolean; started?: boolean; variables: Record<string, string>; secretValues: string[]; error?: string };
/** Execute durable frozen actions using the same DNS/SSRF and secret rules as API steps. */
export async function runManagedDataPhase(options: { phase: "setup" | "cleanup"; data: ManagedRunData; context: ApiExecutionContext; onAction?: (index: number, result: ManagedDataActionResult) => Promise<void> }): Promise<void> {
  const { data, phase, onAction } = options;
  // Fixture lifecycle traffic is not an explicit test step. Keep shared
  // variables and captures, but exclude setup and cleanup from the policy.
  const context = { ...options.context, security: undefined };
  for (const [name, value] of Object.entries(data.variables)) if (phase === "setup" || !Object.hasOwn(context.vars, name)) context.vars[name] = value;
  for (const secret of data.secretValues) if (!context.secretValues.includes(secret)) context.secretValues.push(secret);
  const actions = phase === "setup" ? data.setupActions : data.cleanupActions;
  let firstError: Error | undefined;
  for (const [index, api] of actions.entries()) {
    if (data.completedActions?.[phase].includes(index)) continue;
    const result = (ok: boolean, error?: string, started?: boolean): ManagedDataActionResult => ({ ok, ...(started ? { started } : {}), variables: { ...context.vars }, secretValues: [...new Set(context.secretValues)], ...(error ? { error } : {}) });
    await onAction?.(index, result(true, undefined, true));
    const step: FlowStep = { id: `managed-${phase}-${index}`, action: "api", api, selector: "", tag_name: "", timestamp: 0, url: context.targetUrl || "", source: "managed-data" };
    try { await executeApiStep(step, context); await onAction?.(index, result(true)); }
    catch (cause) {
      const message = redactApiEvidence(cause instanceof Error ? cause.message : "Managed data action failed.", context.secretValues).slice(0, 2000);
      const error = new Error(message); firstError ??= error;
      await onAction?.(index, result(false, message));
      if (phase === "setup") throw error;
    }
  }
  if (firstError) throw firstError;
}
