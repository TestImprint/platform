import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { frozenControl, validateEvidence } from "../scripts/qualification-evidence.mjs";
import { fingerprint } from "../scripts/qualification-identity.mjs";
import { plans, qualificationSteps } from "../scripts/qualification-plan.mjs";

// Only synthetic source files and run logs. The API fixture uses a disposable database.
const start = Date.UTC(2025, 0, 1);
const iso = ms => new Date(ms).toISOString();
const now = start + 15 * 86_400_000;
const root = await mkdtemp(join(tmpdir(), "testimprint-candidate-"));
async function put(file, bytes) {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), bytes);
}
let identity;
try {
  const inputs = [
    "package.json", "package-lock.json", "prisma/schema.prisma", "prisma/migrations/init/migration.sql",
    "index.html", "tsconfig.json", "vite.config.ts", "postcss.config.mjs",
    "Dockerfile", ".dockerignore", "docker-entrypoint.sh", "docker-compose.yml", "scripts/automation-snapshot.mjs",
    "scripts/qualify-runtime.mjs", "scripts/qualification-identity.mjs", "scripts/qualification-evidence.mjs",
    "scripts/qualification-plan.mjs", "src/server/app.ts", "src/lib/flow.ts", "src/components/Projects.tsx",
    "src/workspace-theme.css", "src/routes/projects.tsx", "public/brand/logo.svg", "docs/openapi.yaml",
    "packages/sdk/src/index.ts", "examples/ci-quality-gate/package.json",
  ];
  const original = file => file === "package.json" ? JSON.stringify({ version: "0.0.0-test" }) : "candidate";
  for (const file of inputs) await put(file, original(file));
  identity = await fingerprint(root);
  for (const file of inputs) {
    await put(file, "changed");
    assert.notEqual(await fingerprint(root), identity, "Missed a change to " + file);
    await put(file, original(file));
  }
  for (const file of [
    "node_modules/lib/index.js", "packages/sdk/node_modules/lib/index.js", "packages/sdk/dist/index.js",
    "dist/index.html", "build/qualification/summary.json", "docs/superpowers/notes.md", "prisma/local.db",
  ]) await put(file, "ignored");
  assert.equal(await fingerprint(root), identity);
  const { summary, raw } = serialize(controls("benchmark"));
  await put("log/summary.json", JSON.stringify(summary));
  await put("log/samples.jsonl", raw);
  const verify = () => spawnSync(process.execPath, [
    resolve("scripts/record-qualification.mjs"), "--verify-only", "log",
  ], { cwd: root, env: {}, encoding: "utf8" });
  const result = verify();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Verified TI1-LOAD 100\/100/);
  await put("log/summary.json", " ".repeat(64 * 1024 + 1));
  assert.match(verify().stderr, /Unexpected evidence file or size/);
  await put("log/summary.json", JSON.stringify(summary));
  const run = spawnSync(process.execPath, ["--import", "tsx", "test/fixtures/qualification-cycle.mjs", root], {
    encoding: "utf8", env: { PATH: process.env.PATH, CHECKPOINT_DISABLE: "1" },
  });
  assert.equal(run.status, 0, run.stderr || run.stdout.slice(-1200));
  await put("src/components/new.tsx", "candidate");
  const stale = verify();
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /current candidate/);
} finally {
  await rm(root, { recursive: true, force: true });
}

function controls(mode) {
  const gap = mode === "soak" ? 900_000 : 1000;
  const runs = mode === "soak" ? 1345 : 100;
  const rows = Array.from({ length: runs }, (_, index) => {
    const expected = index % 2 ? "failed" : "passed";
    return {
      sequence: index + 1, at: iso(start + index * gap), runId: "run-" + index,
      expected, status: expected, verdict: expected, matched: true, dispatchAttempts: 1,
      claimReleased: true, screenshots: 3, steps: ["passed", "passed", expected],
      clustered: !!(index % 2), expectedError: !!(index % 2), memoryBytes: 1024, elapsedMs: 250,
    };
  });
  const summary = {
    mode, identity, startedAt: iso(start), updatedAt: iso(start + (runs - 1) * gap + 250),
    complete: true, passed: true, sourceUnchanged: true, falsePasses: 0, runs,
    succeeded: runs, reliability: 1, errors: 0, maxGapMs: gap,
  };
  return { rows, summary };
}

function serialize({ rows, summary }) {
  const log = createHash("sha256");
  const raw = rows.map(row => {
    const line = JSON.stringify(row) + "\n";
    log.update(line);
    return line;
  }).join("");
  return { summary: { ...summary, samplesSha256: log.digest("hex") }, raw: Buffer.from(raw) };
}

function check(fixture) {
  const { summary, raw } = serialize(fixture);
  return validateEvidence(summary, raw, identity, now);
}

const benchmark = controls("benchmark");
const soak = controls("soak");
assert.equal(check(benchmark).code, "LOAD");
assert.equal(check(soak).code, "SOAK");
const { summary, raw } = serialize(benchmark);
assert.throws(() => validateEvidence(summary, raw, "changed", now), /current candidate/);
assert.throws(() => validateEvidence(summary, raw.toString().replace("run-0", "another"), identity, now), /Sample log/);

for (const override of [
  { mode: "smoke" }, { complete: false }, { passed: "true" }, { sourceUnchanged: 1 }, { interruption: "" },
  { runs: 99 }, { errors: 1 }, { reliability: 0.99 }, { succeeded: 99 }, { falsePasses: 1 }, { maxGapMs: 999 },
  { updatedAt: iso(now + 1) }, { updatedAt: iso(start + 99_100) }, { startedAt: "invalid" },
]) assert.throws(() => check({ ...benchmark, summary: { ...benchmark.summary, ...override } }), assert.AssertionError);

// Recompute the digest to exercise independent checks even if both files are edited.
for (const override of [
  { runId: "run-0" }, { runId: "" }, { matched: 1 }, { matched: false }, { error: "contradiction" },
  { sequence: 3 }, { at: iso(start + 100) }, { elapsedMs: -1 }, { memoryBytes: undefined },
  { expected: "passed" }, { verdict: "passed" }, { status: "passed" }, { claimReleased: false },
  { dispatchAttempts: 2 }, { screenshots: 2 }, { steps: ["failed", "passed", "failed"] },
  { expectedError: false }, { clustered: "true" },
]) {
  const copy = structuredClone(benchmark);
  Object.assign(copy.rows[1], override);
  assert.throws(() => check(copy), assert.AssertionError);
}

function pollingError({ rows, summary }, index) {
  const { at, sequence, expected, runId, memoryBytes, elapsedMs } = rows[index];
  rows[index] = { at, sequence, expected, runId, memoryBytes, elapsedMs, matched: false, error: "Queue timeout" };
  summary.succeeded--;
  summary.errors++;
  summary.reliability = summary.succeeded / summary.runs;
}
const partial = structuredClone(benchmark);
pollingError(partial, 1);
assert.equal(check(partial).code, "LOAD");
partial.rows[1].status = "passed";
assert.throws(() => check(partial), /False pass/);
delete partial.rows[1].status;
partial.rows[1].runId = "run-0";
assert.throws(() => check(partial), /Duplicate run/);
delete partial.rows[1].runId;
pollingError(partial, 0);
assert.throws(() => check(partial), /below 99%/);

for (const fixture of [benchmark, soak]) {
  const copy = structuredClone(fixture);
  copy.rows.pop();
  copy.summary.runs--;
  copy.summary.succeeded--;
  assert.throws(() => check(copy), /sample count/);
}
for (const gap of [898_999, 1_350_001]) {
  const copy = structuredClone(soak);
  copy.rows[1].at = iso(start + gap);
  assert.throws(() => check(copy), /heartbeat/);
}
const short = structuredClone(soak);
short.rows.at(-1).at = iso(Date.parse(short.rows.at(-1).at) - 1);
assert.throws(() => check(short), /Incomplete soak/);
pollingError(soak, 2);
assert.throws(() => check(soak), /Incomplete soak/);

for (const code of ["LOAD", "SOAK"]) {
  const [, title, instruction, expected] = plans.flatMap(([, controls]) => controls).find(([key]) => key === code);
  const steps = qualificationSteps(instruction, expected).map((step, position) => ({ ...step, id: "step-" + position, position }));
  const entry = { definition: { title: "TI1-" + code + " · " + title, steps }, stale: false, createdAt: iso(start - 1) };
  const plan = { name: "Operations and release", status: "active", cases: [entry] };
  const read = candidate => frozenControl(candidate, code, iso(start));
  assert.equal(read(plan), entry);
  for (const position of [0, 1]) {
    for (const field of ["instruction", "expectedResult"]) {
      const copy = structuredClone(plan);
      copy.cases[0].definition.steps[position][field] = "edited";
      assert.throws(() => read(copy), /steps changed/);
    }
  }
  assert.throws(() => read({ ...plan, cases: [entry, entry] }), /one frozen control/);
  assert.throws(() => read({ ...plan, cases: [{ ...entry, stale: true }] }), assert.AssertionError);
  assert.throws(() => read({ ...plan, cases: [{ ...entry, createdAt: iso(start + 1) }] }), /freezing/);
  assert.throws(() => read({ ...plan, status: "archived" }), assert.AssertionError);
  assert.throws(() => frozenControl(plan, "QA", iso(start)), assert.AssertionError);
  steps.push({ ...steps[1], position: 2 });
  assert.throws(() => read(plan), /steps changed/);
  steps.pop();
  steps.pop();
  assert.throws(() => read(plan), /steps changed/);
}
console.log("Qualification evidence checks passed.");
