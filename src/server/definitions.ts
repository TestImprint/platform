import { createHash } from "node:crypto";
import type { Prisma, QualityPolicy } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { buildRunnerPlan, type NetworkMock } from "../lib/runner/runner-plan";
import type { FlowStep } from "../lib/runner/types";
import { prisma } from "./db";
import { decryptSecret, encryptSecret } from "./secret-crypto";
import { resolveSecretValue } from "./platform-secrets";
import type { EnvironmentContext } from "../lib/runner/environment-context";
import { DEFAULT_QUALITY_POLICY } from "./quality-intelligence";
import { freezeRunnerLabResources } from "./runner-lab";
import type { RunnerLabResources } from "../lib/runner/advanced-types";
import { validateBrowserContextStep } from "../lib/browser-cloud/context";
import { validateWebAuthnStep } from "../lib/browser-cloud/webauthn";
import { validateAdvancedStep } from "../lib/runner/advanced-types";
import { validateNetworkMocks } from "../lib/runner/advanced-network";

export type DefinitionClient = Pick<Prisma.TransactionClient, "flow" | "flowFragment" | "testCase" | "definitionRevision" | "environment" | "qualityPolicy" | "labRecord">;
export type DefinitionType = "flow" | "test-case" | "fragment";

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item ?? null)).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const definitionHash = (value: unknown) => createHash("sha256").update(stableJson(value)).digest("hex");

function array(raw: string): unknown[] {
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) throw new HTTPException(400, { message: "Definition must contain valid arrays." });
  return value;
}

async function record(client: DefinitionClient, workspaceId: string, entityType: DefinitionType, entityId: string, definition: unknown, actorId?: string) {
  const contentHash = definitionHash(definition);
  const latest = await client.definitionRevision.findFirst({ where: { workspaceId, entityType, entityId }, orderBy: { version: "desc" } });
  if (latest?.contentHash === contentHash) return latest;
  return client.definitionRevision.create({ data: { workspaceId, entityType, entityId, version: (latest?.version ?? 0) + 1, contentHash, definition: stableJson(definition), actorId } });
}

export async function captureFlowRevision(client: DefinitionClient, workspaceId: string, id: string, actorId?: string) {
  const flow = await client.flow.findFirst({ where: { id, workspaceId } });
  if (!flow) throw new HTTPException(404, { message: "Flow not found." });
  const definition = { name: flow.name, source: flow.source, steps: array(flow.steps), setupSteps: array(flow.setupSteps), teardownSteps: array(flow.teardownSteps), dependencies: array(flow.dependencies), fragmentIds: array(flow.fragmentIds), networkMocks: array(flow.networkMocks) };
  return record(client, workspaceId, "flow", id, definition, actorId);
}

export async function captureFragmentRevision(client: DefinitionClient, workspaceId: string, id: string, actorId?: string) {
  const fragment = await client.flowFragment.findFirst({ where: { id, workspaceId } });
  if (!fragment) throw new HTTPException(404, { message: "Fragment not found." });
  return record(client, workspaceId, "fragment", id, { name: fragment.name, description: fragment.description, steps: array(fragment.steps) }, actorId);
}

async function flowContent(client: DefinitionClient, workspaceId: string, id: string) {
  const flow = await client.flow.findFirst({ where: { id, workspaceId } });
  if (!flow) throw new HTTPException(404, { message: "Flow not found." });
  const plan = await buildRunnerPlan(client, flow);
  for (const step of plan.steps) { validateAdvancedStep(step); validateBrowserContextStep(step); validateWebAuthnStep(step); }
  validateNetworkMocks(plan.networkMocks);
  const runnerLab = await freezeRunnerLabResources(client, workspaceId, plan.steps);
  const hash = definitionHash({ name: flow.name, source: flow.source, steps: plan.steps, networkMocks: plan.networkMocks, ...(runnerLab.fixtures.length ? { runnerLab } : {}) });
  return { flow, plan, runnerLab, hash };
}

async function resolveFlow(client: DefinitionClient, workspaceId: string, id: string, actorId?: string) {
  const { flow, plan, runnerLab, hash } = await flowContent(client, workspaceId, id);
  const revision = await captureFlowRevision(client, workspaceId, id, actorId);
  const dependencyIds = array(flow.dependencies) as string[];
  const fragmentIds = array(flow.fragmentIds) as string[];
  const dependencies = [];
  const fragments = [];
  for (const dependencyId of dependencyIds) {
    const entry = await captureFlowRevision(client, workspaceId, dependencyId, actorId);
    dependencies.push({ id: dependencyId, revisionId: entry.id, revision: entry.version, definitionHash: entry.contentHash, definition: JSON.parse(entry.definition) });
  }
  for (const fragmentId of fragmentIds) {
    const entry = await captureFragmentRevision(client, workspaceId, fragmentId, actorId);
    fragments.push({ id: fragmentId, revisionId: entry.id, revision: entry.version, definitionHash: entry.contentHash, definition: JSON.parse(entry.definition) });
  }
  return { flow: { id, name: flow.name, revisionId: revision.id, revision: revision.version, definitionHash: hash }, ...plan, ...(runnerLab.fixtures.length ? { runnerLab } : {}), dependencies, fragments };
}

const caseSteps = { steps: { orderBy: [{ position: "asc" }, { id: "asc" }] } } satisfies Prisma.TestCaseInclude;
type CaseWithSteps = Prisma.TestCaseGetPayload<{ include: typeof caseSteps }>;
type LinkedFlow = { id: string; name: string; definitionHash: string; revisionId?: string; revision?: number };

export async function getCurrentTestCaseDefinition(client: DefinitionClient, workspaceId: string, id: string) {
  const testCase = await client.testCase.findFirst({ where: { id, workspaceId }, include: caseSteps });
  if (!testCase) throw new HTTPException(404, { message: "Test case not found." });
  const linkedFlow = testCase.flowId ? (await resolveFlow(client, workspaceId, testCase.flowId)).flow : null;
  return caseDefinition(testCase, linkedFlow);
}

// A template preview must use the same effective definition as a launch, without
// recording flow, dependency, fragment or case revisions on a read request.
export async function previewCaseDefinitions(client: DefinitionClient, workspaceId: string, ids: string[]) {
  const cases = await client.testCase.findMany({ where: { id: { in: ids }, workspaceId }, include: caseSteps });
  const flows = new Map<string, LinkedFlow | null>();
  for (const { flowId } of cases) {
    if (!flowId || flows.has(flowId)) continue;
    const content = await flowContent(client, workspaceId, flowId).catch(() => null);
    flows.set(flowId, content && { id: flowId, name: content.flow.name, definitionHash: content.hash });
  }
  return new Map(cases.map(item => {
    const flow = item.flowId ? flows.get(item.flowId) : null;
    const hash = item.flowId && !flow ? null : caseDefinition(item, flow ?? null).definitionHash;
    return [item.id, { title: item.title, definitionHash: hash }];
  }));
}

function caseDefinition(testCase: CaseWithSteps, linkedFlow: LinkedFlow | null) {
  const definition = {
    id: testCase.id, title: testCase.title, description: testCase.description, status: testCase.status, priority: testCase.priority,
    tags: array(testCase.tags), severity: testCase.severity, type: testCase.type, layer: testCase.layer,
    preConditions: testCase.preConditions, postConditions: testCase.postConditions, flowId: testCase.flowId,
    automationStatus: testCase.automationStatus, behavior: testCase.behavior,
    steps: testCase.steps.map(({ id: stepId, position, instruction, expectedResult }) => ({ id: stepId, position, instruction, expectedResult })),
    linkedFlow,
  };
  // Revision identifiers preserve provenance in the snapshot. Content hashes
  // describe behavior, so restoring identical flow content remains identical.
  const comparable = { ...definition, linkedFlow: linkedFlow ? { id: linkedFlow.id, name: linkedFlow.name, definitionHash: linkedFlow.definitionHash } : null };
  return { definitionHash: definitionHash(comparable), definitionSnapshot: stableJson(definition), definition };
}

export async function captureTestCaseRevision(client: DefinitionClient, workspaceId: string, id: string, actorId?: string) {
  const current = await getCurrentTestCaseDefinition(client, workspaceId, id);
  const revision = await record(client, workspaceId, "test-case", id, current.definition, actorId);
  return { id: revision.id, version: revision.version, definitionHash: current.definitionHash, definitionSnapshot: current.definitionSnapshot };
}

export type ExecutionDefinition = {
  schemaVersion: 1;
  flow: { id: string; name: string; revisionId: string; revision: number; definitionHash: string };
  steps: FlowStep[];
  networkMocks: NetworkMock[];
  runnerLab?: RunnerLabResources;
  testCases: Array<{ id: string; definitionHash: string; definitionSnapshot: string; definitionRevisionId: string }>;
  dependencies: unknown[];
  fragments: unknown[];
  qualityPolicy: Omit<QualityPolicy, "id" | "workspaceId" | "createdAt" | "updatedAt">;
};

export async function freezeFlowDefinition(client: DefinitionClient, workspaceId: string, id: string, actorId?: string, options: { allowExternalOutcome?: boolean } = {}) {
  const source = await client.flow.findFirst({ where: { id, workspaceId }, select: { externalTestKey: true } });
  if (source?.externalTestKey && !options.allowExternalOutcome) throw new HTTPException(422, { message: "External tests must run in their original framework. Upload their results in Settings → Reporters." });
  const plan = await resolveFlow(client, workspaceId, id, actorId);
  const cases = await client.testCase.findMany({ where: { workspaceId, flowId: id }, select: { id: true } });
  const testCases = [];
  for (const testCase of cases) {
    const entry = await captureTestCaseRevision(client, workspaceId, testCase.id, actorId);
    testCases.push({ id: testCase.id, definitionHash: entry.definitionHash, definitionSnapshot: entry.definitionSnapshot, definitionRevisionId: entry.id });
  }
  const qualityPolicy = await client.qualityPolicy.findUnique({ where: { workspaceId } }) ?? DEFAULT_QUALITY_POLICY;
  const definition: ExecutionDefinition = { schemaVersion: 1, ...plan, testCases, qualityPolicy };
  return { executionDefinition: stableJson(definition), definitionRevisionId: plan.flow.revisionId };
}

export async function freezeRunEnvironment(client: DefinitionClient, workspaceId: string, environmentId?: string | null, targetUrl?: string): Promise<string> {
  const context: EnvironmentContext = { baseUrl: null, variables: {}, secretValues: [] };
  if (environmentId) {
    const environment = await client.environment.findFirst({ where: { id: environmentId, workspaceId }, include: { variables: true } });
    if (!environment) throw new HTTPException(404, { message: "Environment not found." });
    context.baseUrl = targetUrl ?? environment.baseUrl;
    for (const variable of environment.variables) {
      const value = variable.isSecret ? await resolveSecretValue(decryptSecret(variable.value)) : variable.value;
      context.variables[variable.key] = value;
      if (variable.isSecret) context.secretValues.push(value);
    }
  }
  return encryptSecret(JSON.stringify(context));
}

export function readExecutionDefinition(raw: string | null | undefined): ExecutionDefinition | null {
  if (!raw) return null;
  const value = JSON.parse(raw) as ExecutionDefinition;
  if (value.schemaVersion !== 1 || !value.flow?.id || !Array.isArray(value.steps) || !Array.isArray(value.networkMocks) || !Array.isArray(value.testCases)) throw new Error("Run execution definition is invalid.");
  return value;
}

export async function captureDefinition(client: DefinitionClient, workspaceId: string, type: DefinitionType, id: string, actorId?: string): Promise<{ id: string; version: number }> {
  if (type === "test-case") return captureTestCaseRevision(client, workspaceId, id, actorId);
  return type === "flow" ? captureFlowRevision(client, workspaceId, id, actorId) : captureFragmentRevision(client, workspaceId, id, actorId);
}

export async function changeDefinition<T>(workspaceId: string, type: DefinitionType, id: string, actorId: string, write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await captureDefinition(tx, workspaceId, type, id, actorId);
    const result = await write(tx);
    await captureDefinition(tx, workspaceId, type, id, actorId);
    return result;
  }, { timeout: 15_000 });
}
