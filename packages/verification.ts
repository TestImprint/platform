// SPDX-License-Identifier: MIT
// Bundled into each client. A successful HTTP response alone cannot confirm a CI result.
type RunId = { id: string };

export function validRun(run: RunId): boolean {
  return typeof run?.id === "string" && run.id.trim().length > 0;
}

function completeRuns(runs: RunId[] | undefined, count: number): boolean {
  return (
    Array.isArray(runs) &&
    runs.length === count &&
    runs.every(validRun) &&
    new Set(runs.map((run) => run.id)).size === count
  );
}

export function validLaunch(suiteId: string, launch: { suiteId: string; runs: RunId[] }): boolean {
  return (
    launch?.suiteId === suiteId && launch.runs?.length > 0 && completeRuns(launch.runs, launch.runs.length)
  );
}

export function validReceipt(
  receipt: { imported?: number; reportId?: string; duplicate?: boolean; runs?: RunId[] } | null,
  reportId: unknown,
  count: number | undefined,
  requireRuns = true,
): boolean {
  const imported = receipt?.imported;
  if (!receipt || typeof imported !== "number" || !Number.isSafeInteger(imported) || imported < 1)
    return false;
  if (count !== undefined && imported !== count) return false;
  if (reportId !== undefined && receipt.reportId !== undefined && receipt.reportId !== reportId) return false;
  if (receipt.duplicate !== undefined && typeof receipt.duplicate !== "boolean") return false;
  return (!requireRuns && receipt.runs === undefined) || completeRuns(receipt.runs, imported);
}

type Run = {
  id: string;
  status: string;
  qualityVerdict: { status: string; terminal: boolean; reasons: string[]; attempts: number };
};

export function validateDelay(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647)
    throw new Error(name + " must be a positive whole number of milliseconds up to 2147483647.");
}

// Check the deadline before and after I/O. A late passing result cannot turn a timeout into a pass.
export async function waitForVerdict<T extends Run>(
  id: string,
  timeoutMs: number,
  pollIntervalMs: number,
  read: (remainingMs: number) => Promise<T>,
  onUpdate?: (run: T) => void,
): Promise<T> {
  validateDelay(timeoutMs, "Timeout");
  validateDelay(pollIntervalMs, "Poll interval");
  const deadline = Date.now() + timeoutMs;
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error("Timed out waiting for run " + id + " after " + timeoutMs + "ms");
    return ms;
  };
  let previous = "";
  while (true) {
    const run = await read(remaining());
    remaining();
    const verdict = run?.qualityVerdict;
    if (!verdict)
      throw new Error(
        "Server did not return a quality verdict. Upgrade TestImprint before waiting on a release gate.",
      );
    if (
      !validRun(run) ||
      run.id !== id ||
      !["pending", "passed", "failed"].includes(verdict.status) ||
      verdict.terminal !== (verdict.status !== "pending") ||
      !Array.isArray(verdict.reasons) ||
      !verdict.reasons.every((reason) => typeof reason === "string") ||
      !Number.isSafeInteger(verdict.attempts) ||
      verdict.attempts < 1
    )
      throw new Error("Invalid quality verdict for run " + id + ".");
    const current = JSON.stringify([run.status, verdict]);
    if (current !== previous) onUpdate?.(run);
    previous = current;
    if (verdict.terminal) return run;
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, remaining())));
  }
}
