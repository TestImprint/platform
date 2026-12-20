import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { advancedChildren, validateAdvancedStep, type FrozenRunnerFixture, type RunnerLabResources } from "../lib/runner/advanced-types";
import { validateApiStep } from "../lib/runner/api-steps";
import type { ApiRequestDefinition, FlowStep } from "../lib/runner/types";

export const RUNNER_FIXTURE_KIND = "runner.fixture";
export const MAX_FIXTURE_BYTES = 5 * 1024 * 1024;
export function validateRunnerFixture(raw: unknown): Omit<FrozenRunnerFixture, "id"> {
  const input = raw as Partial<FrozenRunnerFixture>;
  if (!input || typeof input !== "object" || typeof input.name !== "string" || !input.name.trim() || input.name.length > 200 || typeof input.fileName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(input.fileName) || input.fileName.includes("..") || typeof input.mimeType !== "string" || !/^[\w.+-]+\/[\w.+-]+$/.test(input.mimeType) || typeof input.dataBase64 !== "string" || input.dataBase64.length > Math.ceil(MAX_FIXTURE_BYTES / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.dataBase64)) throw new HTTPException(400, { message: "Fixtures require a name, safe file name, MIME type and base64 bytes up to 5MB." });
  const bytes = Buffer.from(input.dataBase64, "base64");
  if (bytes.length > MAX_FIXTURE_BYTES) throw new HTTPException(400, { message: "Fixture exceeds 5MB." });
  return { name: input.name.trim(), fileName: input.fileName, mimeType: input.mimeType, dataBase64: bytes.toString("base64"), size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}
export async function freezeRunnerLabResources(client: Pick<Prisma.TransactionClient, "labRecord">, workspaceId: string, steps: FlowStep[]): Promise<RunnerLabResources> {
  const ids = new Set<string>(); let budget = 0;
  function visit(items: FlowStep[], depth = 0) {
    if (depth > 8) throw new HTTPException(400, { message: "Advanced nesting exceeds eight levels." });
    for (const step of items) { if (++budget > 2000) throw new HTTPException(400, { message: "Expanded runner plan exceeds 2000 nodes." }); validateAdvancedStep(step); if (step.advanced?.kind === "uploadFixture") ids.add(step.advanced.fixtureId); visit(advancedChildren(step), depth + 1); }
  }
  visit(steps);
  const records = ids.size ? await client.labRecord.findMany({ where: { id: { in: [...ids] }, workspaceId, kind: RUNNER_FIXTURE_KIND, status: "active" } }) : [];
  if (records.length !== ids.size) throw new HTTPException(400, { message: "A fixture was removed, archived, or is outside this workspace." });
  const fixtures = records.map((record) => ({ ...validateRunnerFixture(JSON.parse(record.data)), id: record.id }));
  if (fixtures.reduce((size, item) => size + item.size, 0) > 20 * 1024 * 1024) throw new HTTPException(400, { message: "Frozen fixtures exceed 20MB combined." });
  return { schemaVersion: 1, fixtures };
}
export type PermissionMatrixInput = {
  name: string;
  identities: Array<{ name: string; headers?: Record<string, string>; variables?: Record<string, string> }>;
  resources: Array<{ name: string; method: ApiRequestDefinition["method"]; url: string; body?: string }>;
  expectations: Array<{ identity: string; resource: string; tenant?: string; status: number | number[] }>;
};
/** Compile explicit allowed/denied expectations into ordinary executable API steps. */
export function generatePermissionMatrix(input: PermissionMatrixInput): { steps: FlowStep[]; coverage: Array<{ stepId: string; identity: string; resource: string; tenant?: string }> } {
  if (!input || typeof input.name !== "string" || !input.name.trim() || input.name.length > 200 || !Array.isArray(input.identities) || !input.identities.length || input.identities.length > 20 || !Array.isArray(input.resources) || !input.resources.length || input.resources.length > 50 || !Array.isArray(input.expectations) || !input.expectations.length || input.expectations.length > 250) throw new HTTPException(400, { message: "Provide named identities, resources, and 1–250 explicit expectations." });
  const safeName = (name: unknown) => typeof name === "string" && /^[A-Za-z][\w.-]{0,63}$/.test(name) && !["__proto__", "constructor", "prototype"].includes(name);
  if (new Set(input.identities.map((item) => item.name)).size !== input.identities.length || new Set(input.resources.map((item) => item.name)).size !== input.resources.length) throw new HTTPException(400, { message: "Matrix identities and resources must have unique names." });
  for (const identity of input.identities) {
    if (!safeName(identity.name) || identity.variables && (Object.keys(identity.variables).length > 50 || Object.entries(identity.variables).some(([key, text]) => !safeName(key) || /token|secret|password|credential|authorization|cookie|api[-_]?key/i.test(key) || typeof text !== "string" || text.length > 1000))) throw new HTTPException(400, { message: "Invalid identity name or non-secret variables." });
    for (const [key, text] of Object.entries(identity.headers || {})) if (/authorization|cookie|token|secret|key|credential/i.test(key) && !/^(?:Bearer |Basic )?\{\{\s*[A-Za-z][\w.-]{0,63}\s*\}\}$/.test(text)) throw new HTTPException(400, { message: "Credential headers must use environment/secret variable references, never literal credentials." });
  }
  for (const resource of input.resources) if (!safeName(resource.name) || typeof resource.url !== "string") throw new HTTPException(400, { message: "Resources require safe names and URLs." });
  const coverage: Array<{ stepId: string; identity: string; resource: string; tenant?: string }> = [];
  const steps = input.expectations.map((expectation) => {
    const identity = input.identities.find((item) => item.name === expectation.identity); const resource = input.resources.find((item) => item.name === expectation.resource);
    if (!identity || !resource || expectation.tenant !== undefined && (typeof expectation.tenant !== "string" || expectation.tenant.length > 200)) throw new HTTPException(400, { message: "Expectation references an unknown identity/resource or invalid tenant." });
    const variables = { ...identity.variables, ...(expectation.tenant === undefined ? {} : { TENANT: expectation.tenant }) };
    const replace = (text: string) => text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (whole, key: string) => Object.hasOwn(variables, key) ? variables[key as keyof typeof variables]! : whole);
    const api: ApiRequestDefinition = { method: resource.method, url: replace(resource.url), headers: Object.fromEntries(Object.entries(identity.headers || {}).map(([key, text]) => [key, replace(text)])), ...(resource.body === undefined ? {} : { body: replace(resource.body) }), assertions: { status: expectation.status } };
    const step: FlowStep = { id: randomUUID(), action: "api", selector: "", timestamp: Date.now(), tag_name: "", source: "permission-matrix", text_content: `${identity.name} / ${resource.name}${expectation.tenant ? ` / ${expectation.tenant}` : ""}`, url: api.url, api };
    validateApiStep(step); coverage.push({ stepId: step.id, identity: identity.name, resource: resource.name, ...(expectation.tenant === undefined ? {} : { tenant: expectation.tenant }) }); return step;
  });
  return { steps, coverage };
}
