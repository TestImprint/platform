import { prisma } from "./db";
import { acknowledgeRunDataAction, claimRunDataCleanup, completeRunDataCleanup, recoverRunDataLeases } from "./managed-data";
import { runManagedDataPhase } from "../lib/runner/managed-data";

let draining = false;
/** Public targets only. Private cleanup is claimed by the original location's connector. */
export async function drainManagedDataCleanup(execute: typeof runManagedDataPhase = runManagedDataPhase): Promise<void> {
  if (draining) return; draining = true;
  try {
    await recoverRunDataLeases();
    for (let index = 0; index < 5; index++) {
      const task = await claimRunDataCleanup(prisma); if (!task) break;
      let ok = false, error: string | undefined;
      try {
        await execute({ phase: "cleanup", data: task.data, context: { vars: { ...task.data.variables }, secretValues: [...task.data.secretValues], apiResults: {}, targetUrl: task.targetUrl, allowPrivateApi: false, signal: AbortSignal.timeout(120_000) }, onAction: (actionIndex, result) => prisma.$transaction((tx) => acknowledgeRunDataAction(tx, task.runId, task.claimToken, "cleanup", actionIndex, result)) });
        ok = true;
      } catch (cause) { error = cause instanceof Error ? cause.message : "Managed cleanup failed."; }
      await prisma.$transaction((tx) => completeRunDataCleanup(tx, task.id, task.claimToken, { ok, error }));
    }
  } finally { draining = false; }
}
