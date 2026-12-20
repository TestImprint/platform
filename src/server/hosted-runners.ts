import { normalizeAssertion } from "../lib/runner/assertions";
import { HTTPException } from "hono/http-exception";
import type { FlowStep } from "../lib/runner/types";
import { normalizeExecutionParameters } from "../lib/product-namespace";
import { isHosted } from "./deployment";

// Operator configuration only. Location ownership, active state, and availability
// are still checked against the workspace before dispatching any jobs.
function assignments(): Map<string, string> {
  const raw = process.env.TESTIMPRINT_HOSTED_RUNNERS_JSON?.trim();
  if (!isHosted() || !raw) return new Map();
  const invalid = new Error("TESTIMPRINT_HOSTED_RUNNERS_JSON must map workspace IDs to distinct location IDs.");
  let entries: unknown;
  try { entries = JSON.parse(raw); } catch { throw invalid; }
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw invalid;
  const result = new Map<string, string>();
  const locations = new Set<string>();
  const validId = /^[a-zA-Z0-9_-]{1,128}$/;
  for (const [workspaceId, locationId] of Object.entries(entries)) {
    if (!validId.test(workspaceId) || typeof locationId !== "string" || !validId.test(locationId) || locations.has(locationId)) {
      throw invalid;
    }
    locations.add(locationId);
    result.set(workspaceId, locationId);
  }
  return result;
}

export function validateHostedRunners(): void {
  assignments();
}

export function hostedRunnerLocationId(workspaceId: string): string | null {
  return assignments().get(workspaceId) ?? null;
}

export function isManagedRunner(workspaceId: string, locationId?: string | null): boolean {
  return Boolean(locationId && hostedRunnerLocationId(workspaceId) === locationId);
}

export function resolveRunnerLocation(workspaceId: string, requested?: string | null): string {
  if (!isHosted() || requested) return requested || "";
  const locationId = hostedRunnerLocationId(workspaceId);
  if (!locationId) {
    throw new HTTPException(409, { message: "Choose a private runner. This workspace has no assigned managed runner." });
  }
  return locationId;
}

// Validate raw requests before the self-hosted browser and matrix defaults
// silently coerce unsupported values to Chromium.
export function assertHostedTarget(options: Record<string, unknown>): void {
  if (!isHosted()) return;
  const { browser, browsers, locationId, mobileDeviceIds, browserCloudTargetIds } = options;
  if ((browser !== undefined && browser !== "chromium") ||
      (browsers !== undefined && (!Array.isArray(browsers) || browsers.some(item => item !== "chromium"))) ||
      (mobileDeviceIds !== undefined && (!Array.isArray(mobileDeviceIds) || mobileDeviceIds.length)) ||
      (browserCloudTargetIds !== undefined && (!Array.isArray(browserCloudTargetIds) || browserCloudTargetIds.length)) ||
      options.mobileDeviceId || options.mobileMode === "native" || options.appBuildId ||
      options.browserCloudTargetId || (options.executionMode !== undefined && options.executionMode !== "private")) {
    throw new HTTPException(400, { message: "Hosted execution supports Chromium on a managed or private runner. Remove mobile and browser cloud targets." });
  }
  if ((options.executionMode === "private" && !locationId) ||
      (locationId != null && (typeof locationId !== "string" || !locationId.trim()))) {
    throw new HTTPException(400, { message: "Provide a valid runner location ID or omit it for the assigned managed runner." });
  }
  if (options.webhookUrl || options.alertWebhookUrl) {
    throw new HTTPException(400, { message: "Run webhooks are unavailable in hosted mode." });
  }
  assertHostedParameters(options.parameters);
}

// This check only rejects visibly invalid destinations. Dedicated managed
// runners also require network enforcement for DNS, redirects and subresources.
export function assertManagedUrl(target: string): void {
  const invalid = new HTTPException(400, { message: "Managed runs require a public HTTP(S) hostname without credentials or URL variables. Use a private runner for internal targets." });
  if (typeof target !== "string" || target.includes("{{")) throw invalid;
  let url: URL;
  try { url = new URL(target); } catch { throw invalid; }
  const hostname = url.hostname.replace(/\.$/, "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      !hostname.includes(".") || /^\d+(\.\d+){3}$/.test(hostname) ||
      /\.(localhost|local|internal|lan|home\.arpa)$/.test(hostname)) throw invalid;
}

const managedActions = new Set(["navigate", "launch", "click", "input", "select", "keypress", "wait", "assert", "capture"]);

export function assertManagedSteps(steps: FlowStep[]): void {
  if (!steps.length || steps.some(step => !managedActions.has(normalizeAssertion(step).action))) {
    throw new HTTPException(400, { message: "Managed runs support basic Chromium browser steps only. Choose a private runner for other tests." });
  }
  for (const step of steps) {
    if (step.action === "navigate" || step.action === "launch") assertManagedUrl(step.value || step.url);
  }
}

export function assertHostedParameters(parameters: unknown): void {
  if (!isHosted()) return;
  const overrides = normalizeExecutionParameters(parameters).__testimprint;
  if (overrides && typeof overrides === "object" && Object.hasOwn(overrides, "managedData")) {
    throw new HTTPException(400, { message: "Managed test data is unavailable in hosted mode." });
  }
}
