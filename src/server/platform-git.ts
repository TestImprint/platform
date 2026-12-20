import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { prisma } from "./db";
import { captureDefinition, definitionHash, stableJson } from "./definitions";
import { createLabRecord, getLabRecord, updateLabRecord } from "./lab-records";
import { cleanTeamText, createFlowDraft, draftDefinitionSchema } from "./team-lab";
const exec = promisify(execFile);
export const gitConfigSchema = z.object({ name: z.string().trim().min(1).max(200), flowIds: z.array(z.string().min(1).max(200)).min(1).max(200), remoteAdapter: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/).optional(), baseBranch: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_/-]{0,100}$/).default("main") }).strict();
type GitConfig = z.infer<typeof gitConfigSchema>;
const manifestSchema = z.object({ schemaVersion: z.literal(1), definitions: z.array(z.object({ type: z.enum(["flow", "test-case", "fragment"]), id: z.string(), hash: z.string().length(64), definition: z.record(z.string(), z.unknown()) }).strict()).max(2000) }).strict();
async function repository(workspaceId: string, id: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(workspaceId + id)) throw new Error("Invalid repository scope.");
  const root = path.resolve(process.env.TESTIMPRINT_GIT_DIR || "var/git-definitions");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const location = path.join(await realpath(root), workspaceId, id);
  await mkdir(location, { recursive: true, mode: 0o700 });
  if ((await lstat(location)).isSymbolicLink() || !(await realpath(location)).startsWith((await realpath(root)) + path.sep)) throw new Error("Unsafe repository path.");
  return location;
}
async function git(cwd: string, args: string[]) {
  return (await exec(process.env.TESTIMPRINT_GIT_BIN || "git", ["-c", "core.hooksPath=/dev/null", "-c", "protocol.ext.allow=never", ...args], { cwd, timeout: 30_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "TestImprint", GIT_AUTHOR_EMAIL: "testimprint@localhost", GIT_COMMITTER_NAME: "TestImprint", GIT_COMMITTER_EMAIL: "testimprint@localhost" } })).stdout.trim();
}
function remote(config: GitConfig) {
  if (!config.remoteAdapter) return undefined;
  const value = process.env[`TESTIMPRINT_GIT_REMOTE_${config.remoteAdapter}`];
  if (!value) throw new HTTPException(503, { message: "The configured Git remote adapter is unavailable." });
  if (process.env.NODE_ENV === "test" && value.startsWith("/")) return value;
  const url = new URL(value); if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("Git adapter requires a credential-free HTTPS remote; configure credentials in the operator credential helper.");
  return value;
}
export async function createGitProject(workspaceId: string, userId: string, config: GitConfig) {
  if (await prisma.flow.count({ where: { workspaceId, id: { in: config.flowIds } } }) !== new Set(config.flowIds).size) throw new HTTPException(404, { message: "Choose flows in this workspace." });
  remote(config);
  const record = await createLabRecord({ workspaceId, createdById: userId, kind: "ops-git", name: config.name, data: config, status: "ready" });
  const cwd = await repository(workspaceId, record.id); await git(cwd, ["init", "-b", config.baseBranch]);
  return record;
}
function maskDefinition(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskDefinition);
  if (!value || typeof value !== "object") return value;
  const entry = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, maskDefinition(child)])) as Record<string, unknown>;
  const reference = (child: unknown) => typeof child === "string" && /^(?:(?:Bearer|Basic)\s+)?\{\{\s*[\w.-]+\s*\}\}$/i.test(child);
  if (entry.sensitive === true) { if (typeof entry.value === "string" && !reference(entry.value)) entry.value = "[REDACTED]"; if (entry.mobile && typeof entry.mobile === "object" && "value" in entry.mobile && !reference(entry.mobile.value)) entry.mobile.value = "[REDACTED]"; }
  if (entry.api && typeof entry.api === "object") {
    const api = entry.api as Record<string, unknown>;
    if (api.headers && typeof api.headers === "object") api.headers = Object.fromEntries(Object.entries(api.headers).map(([key, child]) => [key, /authorization|cookie|token|key|secret/i.test(key) && !reference(child) ? "[REDACTED]" : child]));
    if (typeof api.body === "string") { try { const scrub = (child: unknown): unknown => Array.isArray(child) ? child.map(scrub) : child && typeof child === "object" ? Object.fromEntries(Object.entries(child).map(([key, val]) => [key, /password|secret|token|credential|cookie|authorization|api.?key/i.test(key) && !reference(val) ? "[REDACTED]" : scrub(val)])) : child; api.body = JSON.stringify(scrub(JSON.parse(api.body))); } catch { /* Non-JSON text already passed known-secret redaction. */ } }
  }
  return entry;
}
async function currentManifest(workspaceId: string, config: GitConfig, actorId: string) {
  const flows = [];
  const pending = [...config.flowIds], seen = new Set<string>();
  while (pending.length) {
    const flowId = pending.shift()!; if (seen.has(flowId)) continue;
    if (seen.size >= 500) throw new HTTPException(413, { message: "Git dependency closure exceeds 500 flows." });
    seen.add(flowId);
    const flow = await prisma.flow.findFirst({ where: { id: flowId, workspaceId } });
    if (!flow) throw new HTTPException(404, { message: "A project flow or dependency no longer belongs to this workspace." });
    flows.push(flow); pending.push(...JSON.parse(flow.dependencies) as string[]);
  }
  const ids: Array<{ type: "flow" | "test-case" | "fragment"; id: string }> = flows.map(({ id }) => ({ type: "flow", id }));
  const fragmentIds = [...new Set(flows.flatMap((flow) => JSON.parse(flow.fragmentIds) as string[]))];
  ids.push(...fragmentIds.map((id) => ({ type: "fragment" as const, id })));
  const cases = await prisma.testCase.findMany({ where: { workspaceId, flowId: { in: [...seen] } }, select: { id: true } }); ids.push(...cases.map(({ id }) => ({ type: "test-case" as const, id })));
  const definitions = [];
  for (const item of ids) {
    const revision = await prisma.$transaction((tx) => captureDefinition(tx, workspaceId, item.type, item.id, actorId));
    const row = await prisma.definitionRevision.findFirstOrThrow({ where: { id: revision.id, workspaceId } });
    const definition = maskDefinition(JSON.parse(await cleanTeamText(workspaceId, row.definition))) as Record<string, unknown>;
    definitions.push({ ...item, hash: definitionHash(definition), definition });
  }
  return { schemaVersion: 1 as const, definitions };
}
export async function exportGitBranch(workspaceId: string, userId: string, id: string, version: number, push = false) {
  const record = await getLabRecord(workspaceId, "ops-git", id), config = gitConfigSchema.parse(JSON.parse(record.data));
  // Reserve the requested version before touching the working tree.
  if (record.status === "syncing") throw new HTTPException(409, { message: "This repository already has a sync in progress." });
  const reserved = await updateLabRecord(workspaceId, record.kind, id, version, { status: "syncing" });
  try {
    const cwd = await repository(workspaceId, id), manifest = await currentManifest(workspaceId, config, userId), branch = `testimprint/review-${randomUUID()}`;
    await git(cwd, ["checkout", "-b", branch]);
    await writeFile(path.join(cwd, "testimprint.manifest.json"), stableJson(manifest) + "\n", { mode: 0o600 });
    await git(cwd, ["add", "--", "testimprint.manifest.json"]); await git(cwd, ["commit", "--allow-empty", "-m", "Review TestImprint test definitions"]);
    const commit = await git(cwd, ["rev-parse", "HEAD"]);
    const destination = remote(config);
    if (push) { if (!destination) throw new HTTPException(503, { message: "Configure a remote adapter before pushing." }); await git(cwd, ["push", destination, `HEAD:refs/heads/${branch}`]); }
    await updateLabRecord(workspaceId, record.kind, id, reserved.version, { status: "ready" });
    await prisma.labEvent.create({ data: { workspaceId, recordId: id, kind: "git-export", authorId: userId, data: JSON.stringify({ branch, commit, pushed: push, manifestHash: definitionHash(manifest) }) } });
    return { branch, commit, pushed: push, manifest };
  } catch { await updateLabRecord(workspaceId, record.kind, id, reserved.version, { status: "error" }); throw new HTTPException(503, { message: "Git export failed. Check the configured adapter and repository." }); }
}
export async function inspectGit(workspaceId: string, userId: string, id: string, ref?: string) {
  const record = await getLabRecord(workspaceId, "ops-git", id), config = gitConfigSchema.parse(JSON.parse(record.data)), cwd = await repository(workspaceId, id);
  if (record.status === "syncing") throw new HTTPException(409, { message: "Wait for the repository sync before inspecting." });
  let raw: string;
  if (ref) { if (!/^[A-Za-z0-9][A-Za-z0-9_/-]{0,150}$/.test(ref)) throw new HTTPException(400, { message: "Invalid Git ref." }); const destination = remote(config); if (!destination) throw new HTTPException(503, { message: "No remote adapter configured." }); await git(cwd, ["fetch", "--no-tags", destination, ref]); raw = await git(cwd, ["show", "FETCH_HEAD:testimprint.manifest.json"]); }
  else raw = await readFile(path.join(cwd, "testimprint.manifest.json"), "utf8");
  if (Buffer.byteLength(raw) > 8 * 1024 * 1024) throw new HTTPException(413, { message: "Manifest exceeds 8 MiB." });
  const manifest = manifestSchema.parse(JSON.parse(raw)), current = await currentManifest(workspaceId, config, userId);
  for (const item of manifest.definitions) { if (definitionHash(item.definition) !== item.hash) throw new HTTPException(400, { message: "Manifest content hash mismatch." }); if (!current.definitions.some((entry) => entry.type === item.type && entry.id === item.id)) throw new HTTPException(403, { message: "Manifest contains definitions outside this project." }); }
  return { manifest, drift: manifest.definitions.filter((item) => current.definitions.find((entry) => entry.type === item.type && entry.id === item.id)?.hash !== item.hash).map((item) => ({ type: item.type, id: item.id, repositoryHash: item.hash, currentHash: current.definitions.find((entry) => entry.type === item.type && entry.id === item.id)?.hash })) };
}
export async function importGitDrafts(workspaceId: string, userId: string, id: string, expectedManifestHash: string, ref?: string) {
  const result = await inspectGit(workspaceId, userId, id, ref);
  if (definitionHash(result.manifest) !== expectedManifestHash) throw new HTTPException(409, { message: "Manifest changed. Inspect it again before importing." });
  const drafts = [];
  for (const change of result.drift) {
    if (change.type !== "flow") continue;
    const item = result.manifest.definitions.find((entry) => entry.type === "flow" && entry.id === change.id)!;
    const draft = await createFlowDraft(workspaceId, userId, { flowId: item.id, name: "Git review: " + String(item.definition.name).slice(0, 160), definition: draftDefinitionSchema.parse(item.definition) }); drafts.push(draft.id);
  }
  return { draftIds: drafts, requiresReview: true, nonFlowChanges: result.drift.filter((item) => item.type !== "flow") };
}
