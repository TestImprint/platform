import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { prisma } from "./db";
import { freezeFlowDefinition, freezeRunEnvironment, readExecutionDefinition, definitionHash } from "./definitions";
import { resolveDeviceProfile } from "./device-profiles";
import { decryptSecret } from "./secret-crypto";
import { generateAutomationProject, createProjectZip } from "../lib/codegen";

export const AUTOMATION_TARGETS = [
  { id: "playwright-ts", label: "Playwright TypeScript", framework: "playwright", language: "typescript", browsers: ["chromium", "firefox", "webkit"], buildTools: [] },
  { id: "playwright-java-junit", label: "Playwright Java / JUnit", framework: "playwright", language: "java", browsers: ["chromium", "firefox", "webkit"], buildTools: ["maven", "gradle"] },
  { id: "pest-browser", label: "Pest Browser", framework: "pest", language: "php", browsers: ["chromium", "firefox", "webkit"], buildTools: [] },
  { id: "pest-laravel-api", label: "Pest / Laravel HTTP API", framework: "pest", language: "php", browsers: [], buildTools: [] },
  { id: "appium-ts", label: "Appium native / TypeScript", framework: "appium", language: "typescript", browsers: [], buildTools: [] },
];
export type AutomationOptions = { target: "playwright-ts" | "playwright-java-junit" | "pest-browser" | "pest-laravel-api" | "appium-ts"; targetUrl?: string; environmentId?: string; deviceProfileId?: string; browser?: "chromium" | "firefox" | "webkit"; buildTool?: "maven" | "gradle"; includePlatformPolicies?: boolean };
async function source(workspaceId: string, userId: string, flowId: string, options: AutomationOptions) {
  return prisma.$transaction(async (tx) => {
    const flow = await tx.flow.findFirst({ where: { id: flowId, workspaceId } });
    if (!flow) throw new HTTPException(404, { message: "Flow not found." });
    if (flow.externalTestKey) throw new HTTPException(422, { message: "Imported reports contain outcomes. Record an executable flow to generate automation." });
    const frozen = await freezeFlowDefinition(tx, workspaceId, flowId, userId);
    const environment = options.environmentId ? await tx.environment.findFirst({ where: { id: options.environmentId, workspaceId }, include: { variables: true } }) : null;
    if (options.environmentId && !environment) throw new HTTPException(404, { message: "Environment not found." });
    const device = await resolveDeviceProfile(tx, workspaceId, options.deviceProfileId);
    const environmentSnapshot = await freezeRunEnvironment(tx, workspaceId, options.environmentId, options.targetUrl);
    return { ...frozen, environmentSnapshot, targetUrl: options.targetUrl || environment?.baseUrl || undefined, environment, device, fingerprint: definitionHash({ definition: frozen.executionDefinition, environment: environment && { baseUrl: environment.baseUrl, variables: environment.variables.map(({ key, value, isSecret }) => ({ key, value, isSecret })) }, device }) };
  });
}
function compile(input: Awaited<ReturnType<typeof source>>, options: AutomationOptions, generationId: string) {
  const definition = readExecutionDefinition(input.executionDefinition)!;
  const variables = input.environment?.variables.map(({ key, isSecret }) => ({ key, isSecret })) || [];
  const secretReferences = input.environment?.variables.filter((variable) => variable.isSecret).map((variable) => ({ key: variable.key, value: decryptSecret(variable.value) })).filter((variable) => variable.value) || [];
  const protect = (value: unknown, field = ""): unknown => {
    if (typeof value === "string") {
      if (["id", "stepId", "definitionHash", "revisionId", "action", "source", "kind"].includes(field)) return value;
      let safe = value;
      for (const secret of secretReferences.sort((a, b) => b.value.length - a.value.length)) safe = safe.split(secret.value).join(`{{${secret.key}}}`);
      return safe;
    }
    if (Array.isArray(value)) return value.map((child) => protect(child, field));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, protect(child, key)]));
    return value;
  };
  return generateAutomationProject({ target: options.target, options: { browser: options.browser, buildTool: options.buildTool, includePlatformPolicies: options.includePlatformPolicies, generationId }, definition: protect(definition) as typeof definition, environment: { baseUrl: input.targetUrl, variables }, ...(options.deviceProfileId ? { deviceProfile: JSON.parse(input.device.deviceConfig) as Record<string, unknown> } : {}) });
}
export async function previewAutomation(workspaceId: string, userId: string, flowId: string, options: AutomationOptions) {
  const input = await source(workspaceId, userId, flowId, options), generationId = randomUUID();
  const project = compile(input, options, generationId);
  const data = { definition: input.executionDefinition, definitionRevisionId: input.definitionRevisionId, fingerprint: input.fingerprint, options, target: options.target, includePlatformPolicies: options.includePlatformPolicies !== false, environmentSnapshot: input.environmentSnapshot, targetUrl: input.targetUrl, browser: options.target === "pest-laravel-api" ? "api" : options.target === "appium-ts" ? "native" : options.browser || "chromium", filePaths: project.files.map((file) => file.path), supported: project.capability.supported };
  if (Buffer.byteLength(JSON.stringify(data)) > 12 * 1024 * 1024) throw new HTTPException(422, { message: "The frozen project exceeds the supported generation size." });
  await prisma.labRecord.create({ data: { id: generationId, workspaceId, createdById: userId, kind: "automation-generation", name: `Automation · ${flowId}`.slice(0, 200), status: "preview", data: JSON.stringify(data) } });
  return { generationId, definitionHash: project.metadata.definitionHash, files: project.files.map((file) => ({ ...file, editable: true })), issues: project.capability.issues.map((issue) => ({ ...issue, severity: "error" as const })), platformChecks: project.capability.platformChecks, warnings: project.capability.warnings, canExport: project.capability.supported, manifest: project.metadata, commands: project.commands };
}
export async function bundleAutomation(workspaceId: string, userId: string, flowId: string, options: AutomationOptions, generationId: string, expectedHash: string, files?: Array<{ path: string; content: string }>) {
  const record = await prisma.labRecord.findFirst({ where: { id: generationId, workspaceId, kind: "automation-generation" } });
  if (!record) throw new HTTPException(404, { message: "Automation preview not found." });
  const data = JSON.parse(record.data) as { definition: string; fingerprint: string; options: AutomationOptions; supported: boolean; bundleHash?: string };
  if (readExecutionDefinition(data.definition)?.flow.id !== flowId || definitionHash(data.options) !== definitionHash(options)) throw new HTTPException(409, { message: "Export options changed. Generate a fresh preview." });
  const input = await source(workspaceId, userId, flowId, options);
  if (input.fingerprint !== data.fingerprint || readExecutionDefinition(input.executionDefinition)?.flow.definitionHash !== expectedHash) throw new HTTPException(409, { message: "The flow or environment changed. Generate a fresh preview." });
  const project = compile(input, options, generationId);
  if (!project.capability.supported || !data.supported) throw new HTTPException(422, { message: "Resolve unsupported capabilities before downloading this project." });
  const paths = new Set(project.files.map((file) => file.path));
  if (files && (new Set(files.map((file) => file.path)).size !== files.length || files.some((file) => !paths.has(file.path)) || files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0) > 5 * 1024 * 1024)) throw new HTTPException(400, { message: "Edited files must use generated paths and total at most 5 MiB." });
  const edited = new Map(files?.map((file) => [file.path, file.content]));
  const archiveFiles = project.files.map((file) => ({ ...file, content: edited.get(file.path) ?? file.content }));
  const bundleHash = definitionHash(archiveFiles);
  if (record.status === "bundled" && data.bundleHash !== bundleHash) throw new HTTPException(409, { message: "This generation already has a downloaded bundle. Generate a fresh preview to change its files." });
  const zip = createProjectZip(archiveFiles);
  if (record.status !== "bundled") {
    const changed = await prisma.labRecord.updateMany({ where: { id: record.id, workspaceId, version: record.version, status: "preview" }, data: { status: "bundled", data: JSON.stringify({ ...JSON.parse(record.data), bundleHash, edited: archiveFiles.some((file, index) => file.content !== project.files[index].content) }), version: { increment: 1 } } });
    if (!changed.count) throw new HTTPException(409, { message: "This generation changed. Generate a fresh preview." });
  }
  return zip;
}
