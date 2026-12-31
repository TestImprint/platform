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
  if (reportId !== undefined && (typeof reportId !== "string" || !reportId.trim() || receipt.reportId !== reportId))
    return false;
  if (receipt.duplicate !== undefined && typeof receipt.duplicate !== "boolean") return false;
  return (!requireRuns && receipt.runs === undefined) || completeRuns(receipt.runs, imported);
}

type Run = {
  id: string;
  status: string;
  attempt?: number;
  maxAttempts?: number;
  retryOfId?: unknown;
  qualityVerdict: {
    status: string;
    terminal: boolean;
    reasons: string[];
    rootRunId: string;
    effectiveRunId: string;
    attempt: number;
    attempts: number;
  };
};

function matchesAttempt(run: Run): boolean {
  const { rootRunId, effectiveRunId, attempt, attempts } = run.qualityVerdict;
  if (
    !validRun({ id: rootRunId }) || !validRun({ id: effectiveRunId }) ||
    !Number.isSafeInteger(attempts) || attempts < 1 ||
    !Number.isSafeInteger(attempt) || attempt < attempts ||
    (run.maxAttempts !== undefined && (!Number.isSafeInteger(run.maxAttempts) || attempt > run.maxAttempts)) ||
    (attempts === 1) !== (rootRunId === effectiveRunId)
  ) return false;

  // A retained chain can start after attempt 1 if an earlier run expired.
  const first = attempt - attempts + 1;
  if (run.id === rootRunId)
    return run.retryOfId == null && (run.attempt === undefined || run.attempt === first);

  // Clients can also wait on a retry, including an intermediate attempt.
  const effective = run.id === effectiveRunId;
  if (effective && run.attempt !== undefined && run.attempt !== attempt) return false;
  if (effective && run.retryOfId === undefined) return true;
  if (!effective && (run.attempt === undefined || !Number.isSafeInteger(run.attempt) ||
    run.attempt <= first || run.attempt >= attempt)) return false;
  const position = effective ? attempt : run.attempt;
  return typeof run.retryOfId === "string" && !!run.retryOfId.trim() &&
    run.retryOfId !== run.id && run.retryOfId !== effectiveRunId &&
    (position === first + 1) === (run.retryOfId === rootRunId);
}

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
      !matchesAttempt(run) ||
      !["pending", "running", "passed", "failed", "error", "skipped"].includes(run.status) ||
      !["pending", "passed", "failed"].includes(verdict.status) ||
      verdict.terminal !== (verdict.status !== "pending") ||
      !Array.isArray(verdict.reasons) ||
      !verdict.reasons.every((reason) => typeof reason === "string" && reason.trim()) ||
      (verdict.terminal && (run.status === "pending" || run.status === "running")) ||
      (verdict.status === "passed" && (verdict.reasons.length !== 0 ||
        (verdict.effectiveRunId === id && run.status !== "passed")))
    )
      throw new Error("Invalid quality verdict for run " + id + ".");
    const current = JSON.stringify([run.status, verdict]);
    if (current !== previous) onUpdate?.(run);
    previous = current;
    if (verdict.terminal) return run;
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, remaining())));
  }
}
