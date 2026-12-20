import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { prisma } from "./db";
import type { RunClaim } from "./run-queue";
import { runnerEnvironment } from "./platform-runner-env";
import { z } from "zod";
export const fleetPolicySchema = z.object({ minWorkers: z.number().int().min(1).max(32).default(1), maxWorkers: z.number().int().min(1).max(32).default(4), targetQueuePerWorker: z.number().int().min(1).max(100).default(2), adapter: z.enum(["process", "container"]).default("process") }).strict().refine((value) => value.minWorkers <= value.maxWorkers, "Minimum workers must not exceed maximum.");
export async function fleetCapacity(pending: number) {
  const policies = await prisma.labRecord.findMany({ where: { kind: "ops-fleet", status: "active" }, take: 100 });
  if (!policies.length) return null;
  const configuredMax = Math.min(32, Math.max(1, Number.parseInt(process.env.RUN_FLEET_MAX_WORKERS || process.env.RUN_WORKER_CONCURRENCY || "2", 10) || 2));
  const depth = await prisma.run.groupBy({ by: ["workspaceId"], where: { executionMode: "cloud", status: "pending", qualityFinalizedAt: null }, _count: { id: true } });
  let desired = 0;
  for (const group of depth) {
    const policy = policies.find((row) => row.workspaceId === group.workspaceId);
    if (!policy) { desired += Math.min(group._count.id, configuredMax); continue; }
    const config = fleetPolicySchema.parse(JSON.parse(policy.data));
    desired += Math.min(config.maxWorkers, Math.max(config.minWorkers, Math.ceil(group._count.id / config.targetQueuePerWorker)));
  }
  return Math.min(configuredMax, Math.max(1, desired || Math.min(pending, configuredMax)));
}
export async function spawnFleetWorker(claim: RunClaim): Promise<ChildProcess> {
  const run = await prisma.run.findUniqueOrThrow({ where: { id: claim.runId }, select: { workspaceId: true } });
  const policy = await prisma.labRecord.findFirst({ where: { workspaceId: run.workspaceId, kind: "ops-fleet", status: "active" } });
  const adapter = policy ? fleetPolicySchema.parse(JSON.parse(policy.data)).adapter : "process";
  const env = runnerEnvironment(claim.token);
  const file = claim.mobile ? "src/lib/mobile/cloud-worker.ts" : "src/lib/runner/execute.ts";
  if (adapter === "container") {
    const image = process.env.TESTIMPRINT_RUNNER_IMAGE, database = process.env.TESTIMPRINT_RUNNER_DATABASE_DIR;
    if (!image || !database || !path.isAbsolute(database)) throw new Error("Container runner adapter is unavailable: configure pinned image and shared SQLite directory on this host.");
    const databaseUrl = process.env.DATABASE_URL || "";
    if (!databaseUrl.startsWith("file:/") || !path.resolve(databaseUrl.slice(5)).startsWith(path.resolve(database) + path.sep)) throw new Error("Container runners require an absolute SQLite path inside the shared database directory.");
    if (!/@sha256:[a-f0-9]{64}$/.test(image)) throw new Error("Runner image must be pinned to a SHA-256 digest.");
    const variables = Object.keys(env);
    const mounts = ["--mount", `type=bind,src=${database},dst=${database}`];
    for (const directory of [process.env.SCREENSHOT_DIR, process.env.SNAPSHOT_DIR, process.env.MOBILE_APP_DIR]) if (directory && path.isAbsolute(directory) && directory !== database) mounts.push("--mount", `type=bind,src=${directory},dst=${directory}`);
    return spawn(process.env.TESTIMPRINT_CONTAINER_BIN || "docker", ["run", "--rm", "--init", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=256", "--memory=2g", "--cpus=2", ...mounts, ...variables.flatMap((key) => env[key] ? ["--env", key] : []), "--entrypoint", "node", image, "--import", "./src/server/platform-runner-bootstrap.mjs", "--import", "tsx", file, claim.runId], { env, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
  }
  return spawn(process.execPath, ["--import", path.resolve("src/server/platform-runner-bootstrap.mjs"), "--import", "tsx", path.resolve(file), claim.runId], { cwd: process.cwd(), env, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
}
export async function durationPlan(workspaceId: string, flowIds: string[], workers: number) {
  const owned = await prisma.flow.findMany({ where: { workspaceId, id: { in: flowIds } }, select: { id: true, name: true } });
  const tasks = await Promise.all(owned.map(async (flow) => ({ ...flow, estimatedMs: (await prisma.run.aggregate({ where: { workspaceId, flowId: flow.id, duration: { not: null }, qualityFinalizedAt: { not: null } }, _avg: { duration: true } }))._avg.duration || 60_000 })));
  const bins = Array.from({ length: Math.min(32, Math.max(1, workers)) }, (_, index) => ({ worker: index + 1, estimatedMs: 0, flows: [] as typeof tasks }));
  for (const task of tasks.sort((a, b) => b.estimatedMs - a.estimatedMs)) { const bin = bins.reduce((a, b) => a.estimatedMs <= b.estimatedMs ? a : b); bin.flows.push(task); bin.estimatedMs += task.estimatedMs; }
  return { bins, estimatedMakespanMs: Math.max(...bins.map((bin) => bin.estimatedMs)), basedOn: "Historical executed duration; unknown flows use 60 seconds." };
}
