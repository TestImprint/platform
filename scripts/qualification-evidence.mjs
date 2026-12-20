import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { plans, qualificationSteps } from "./qualification-plan.mjs";

export const benchmarkSize = 100;
export const period = 15 * 60_000;
export const duration = 14 * 86_400_000;
const minGap = period - 1000;
const minSamples = duration / period + 1;
const maxSamples = Math.ceil(duration / minGap) + 1;

function timestamp(value) {
  const ms = Date.parse(value);
  assert(Number.isFinite(ms) && new Date(ms).toISOString() === value, "Invalid evidence timestamp.");
  return ms;
}

// Check the raw controls before opening an authenticated session.
export function validateEvidence(summary, raw, identity, now = Date.now()) {
  const soak = summary.mode === "soak";
  assert(soak || summary.mode === "benchmark", "Smoke runs do not certify a candidate.");
  assert(summary.complete === true && summary.passed === true && summary.sourceUnchanged === true &&
    !("interruption" in summary), "Unfinished or rejected evidence.");
  assert.equal(summary.identity, identity, "Rerun against the current candidate.");
  assert.equal(summary.falsePasses, 0);
  const hash = createHash("sha256").update(raw).digest("hex");
  assert.equal(summary.samplesSha256, hash, "Sample log differs from the completed run.");
  const lines = raw.toString("utf8").trimEnd().split("\n", maxSamples + 1);
  assert(soak ? lines.length >= minSamples && lines.length <= maxSamples : lines.length === benchmarkSize, "Unexpected sample count.");
  assert.equal(summary.runs, lines.length);
  const start = timestamp(summary.startedAt);
  const end = timestamp(summary.updatedAt);
  assert(start <= end && end <= now, "Invalid qualification window.");
  const ids = new Set();
  let matches = 0, last = start, finished = start, maxGap = 0;
  for (const [index, line] of lines.entries()) {
    const row = JSON.parse(line);
    const expected = index % 2 === 0 ? "passed" : "failed";
    assert.equal(row.sequence, index + 1);
    assert.equal(row.expected, expected);
    assert.equal(typeof row.matched, "boolean");
    assert(Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= 0);
    assert(Number.isSafeInteger(row.memoryBytes) && row.memoryBytes > 0);
    const at = timestamp(row.at);
    const gap = at - last;
    assert(at >= finished && at + row.elapsedMs <= end, "Overlapping or out-of-window sample.");
    if (soak) {
      assert(gap <= 1.5 * period && (!index || gap >= minGap), "Invalid soak heartbeat.");
      assert(index < minSamples || last - start < duration, "Samples after soak completion.");
    }
    maxGap = Math.max(maxGap, gap);
    last = at;
    finished = at + row.elapsedMs;
    if (expected === "failed") assert(row.status !== "passed" && row.verdict !== "passed", "False pass.");
    if ("runId" in row) {
      assert(typeof row.runId === "string" && row.runId.length && row.runId.trim() === row.runId);
      assert(!ids.has(row.runId), "Duplicate run ID.");
      ids.add(row.runId);
    }
    // A queue or polling error can occur before the run or verdict exists.
    if ("error" in row) {
      assert(!row.matched && typeof row.error === "string" && row.error.trim(), "Invalid control error.");
      continue;
    }
    assert(row.runId && typeof row.status === "string" && row.status && typeof row.verdict === "string" && row.verdict);
    assert(Array.isArray(row.steps) && Number.isSafeInteger(row.dispatchAttempts) && row.dispatchAttempts >= 0);
    assert(Number.isSafeInteger(row.screenshots) && row.screenshots >= 0 && row.screenshots <= row.steps.length);
    assert(typeof row.claimReleased === "boolean" && typeof row.clustered === "boolean" && typeof row.expectedError === "boolean");
    const matched = row.status === expected && row.verdict === expected && row.dispatchAttempts === 1 &&
      row.claimReleased && row.screenshots === 3 && row.steps.length === 3 &&
      row.steps.every((status, i) => status === (i === 2 ? expected : "passed")) &&
      (expected === "passed" || (row.clustered && row.expectedError));
    assert.equal(row.matched, matched, "Control details contradict the recorded outcome.");
    if (matched) matches++;
  }
  assert.equal(summary.succeeded, matches);
  assert.equal(summary.errors, lines.length - matches);
  assert.equal(summary.reliability, matches / lines.length);
  assert.equal(summary.maxGapMs, maxGap);
  if (soak) assert(last - start >= duration && matches === lines.length, "Incomplete soak.");
  else assert(matches >= 99, "Benchmark reliability below 99%.");
  return { code: soak ? "SOAK" : "LOAD", hash };
}

export function frozenControl(plan, code, startedAt) {
  assert(code === "LOAD" || code === "SOAK");
  assert.equal(plan.name, "Operations and release");
  assert.equal(plan.status, "active");
  const [, controls] = plans.find(([name]) => name === plan.name);
  const [, title, instruction, expectedResult] = controls.find(([key]) => key === code);
  const entries = plan.cases.filter(item => item.definition.title === "TI1-" + code + " · " + title);
  assert.equal(entries.length, 1, "Expected one frozen control.");
  const [entry] = entries;
  assert.equal(entry.stale, false);
  assert(timestamp(entry.createdAt) <= timestamp(startedAt), "Run controls after freezing the plan.");
  const steps = entry.definition.steps.map(({ position, instruction, expectedResult }, index) => {
    assert.equal(position, index);
    return { instruction, expectedResult };
  });
  assert.deepEqual(steps, qualificationSteps(instruction, expectedResult), "Frozen control steps changed.");
  return entry;
}
