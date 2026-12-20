// Bind execution evidence only to the exact control it measures.
// This command never approves a release or enters human pilot decisions.
import { lstat, readFile } from "node:fs/promises";
import { join, basename } from "node:path";
import assert from "node:assert/strict";
import { fingerprint } from "./qualification-identity.mjs";
import { cycle } from "./qualification-cycle.mjs";
import { frozenControl, validateEvidence } from "./qualification-evidence.mjs";

const args = process.argv.slice(2);
const verifyOnly = args[0] === "--verify-only";
if (verifyOnly) args.shift();
const [folder] = args;
if (args.length !== 1 || !folder || folder.startsWith("-")) {
  throw new Error("Usage: node scripts/record-qualification.mjs [--verify-only] <completed-directory>");
}
async function evidenceFile(name, limit) {
  const path = join(folder, name);
  const file = await lstat(path);
  assert(file.isFile() && file.size <= limit, "Unexpected evidence file or size for " + name);
  return readFile(path);
}
const summary = JSON.parse(await evidenceFile("summary.json", 64 * 1024));
const raw = await evidenceFile("samples.jsonl", 4 * 1024 * 1024);
const { code, hash } = validateEvidence(summary, raw, await fingerprint());
if (verifyOnly) {
  console.log("Verified TI1-" + code, summary.succeeded + "/" + summary.runs, "samples SHA-256", hash);
  console.log("Offline check only. The release and plan were not accessed.");
  process.exit(0);
}

const candidate = cycle(summary.identity);
const tracker = JSON.parse(await readFile(candidate.tracker, "utf8"));
assert.equal(tracker.identity, summary.identity, "The tracker belongs to a different candidate.");
const { api, origin, workspace } = await import("./local-qualification.mjs");
assert.equal(tracker.workspaceId, workspace, "Select the original qualification workspace.");
const id = basename(tracker.url);
const release = await api("releases/" + id);
assert.equal(release.id, id);
candidate.check(release);
assert.equal(release.projectId, tracker.projectId);
const operations = release.plans.filter(item => item.name === "Operations and release");
assert.equal(operations.length, 1, "Expected one operations plan.");
const plan = await api("test-plans/" + operations[0].id);
assert.equal(plan.id, operations[0].id);
assert.equal(plan.releaseId, id);
const entry = frozenControl(plan, code, summary.startedAt);
const stepResults = [
  { index: 0, status: "passed", notes: summary.succeeded + "/" + summary.runs },
  { index: 1, status: "passed", notes: hash },
];
if (entry.effectiveStatus === "passed" && entry.notes?.includes(hash) && entry.notes.includes(summary.identity)) {
  assert.deepEqual(entry.stepResults, stepResults, "Recorded step evidence differs.");
  console.log("Evidence already recorded.");
} else {
  assert(entry.effectiveStatus === "untested" && !entry.notes && !entry.runId &&
    entry.stepResults.length === 0 && entry.evidence.length === 0, "Preserve reviewed results. Start a new verification cycle.");
  assert(typeof entry.updatedAt === "string" && Number.isFinite(Date.parse(entry.updatedAt)), "Missing case revision time.");
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  const notes = [
    "Local automated " + summary.mode + " on TestImprint " + pkg.version + ". Chromium, queue concurrency 1, isolated checkout fixture.",
    summary.startedAt + " to " + summary.updatedAt + ".",
    summary.succeeded + " of " + summary.runs + " controls matched. No false passes.",
    "Candidate SHA-256 " + summary.identity,
    basename(folder) + "/samples.jsonl SHA-256 " + hash,
    "Repeat on any changed candidate.",
  ].join("\n");
  assert.equal(summary.identity, await fingerprint(), "Candidate changed during review.");
  const result = await api("test-plans/" + plan.id + "/cases/" + entry.id, {
    expectedUpdatedAt: entry.updatedAt, status: "passed", notes, stepResults,
  }, "PATCH");
  assert.equal(result.cases.find(item => item.id === entry.id).effectiveStatus, "passed");
  console.log("Recorded TI1-" + code, origin + "/dashboard/test-plans/" + plan.id);
}
