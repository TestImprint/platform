// Exercise the built workspace clients with a loopback API, never a real workspace.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { TestImprintClient } from "../packages/sdk/dist/index.js";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const json = async path => JSON.parse(await read(path));
const { version } = await json("package.json");
const lock = await json("package-lock.json");
assert.equal(lock.version, version);
assert.equal(lock.packages[""].version, version);
assert.equal((await read("docs/openapi.yaml")).match(/^  version: (.+)$/m)?.[1], version);
for (const name of ["cli", "sdk", "testimprint-playwright"]) {
  const folder = "packages/" + name;
  assert.equal((await json(folder + "/package.json")).version, version, folder);
  assert.equal(lock.packages[folder].version, version, folder);
}

const good = { status: "passed", terminal: true, reasons: [], rootRunId: "run1", effectiveRunId: "run1",
  attempt: 1, attempts: 1, quarantined: false };
const run = { id: "run1", status: "passed", attempt: 1, retryOfId: null, qualityVerdict: good };
const retried = { ...good, attempt: 2, attempts: 2, effectiveRunId: "run2" };
const retryRoot = { ...run, status: "failed", maxAttempts: 2, qualityVerdict: retried };
const contradictory = { ...run, qualityVerdict: { ...good, reasons: ["security_policy_failed"] } };
const suite = { suiteId: "smoke", runs: [{ id: "run1", flowId: "flow1" }] };
const receipt = { reportId: "build1", imported: 1, runs: [{ id: "run1" }] };
let response;
const client = new TestImprintClient({ fetch: async () => Response.json(response) });
for (const runs of [[], [{ id: "" }], [null], [{ id: "same" }, { id: "same" }]]) {
  response = { ...suite, runs };
  await assert.rejects(client.suites.dispatch("smoke", {}), /Suite dispatch/);
}
response = suite;
await assert.rejects(client.suites.dispatch("other", {}), /Suite dispatch/);
assert.deepEqual(await client.suites.dispatch("smoke", {}), suite);
response = {};
await assert.rejects(client.flows.dispatch("flow1", {}), /run ID/);
for (const invalid of [
  { ...run, id: "another" },
  { ...run, qualityVerdict: { ...good, terminal: "yes" } },
  { ...run, qualityVerdict: { ...good, status: "pending" } },
  { ...run, qualityVerdict: { ...good, attempts: 0 } },
  { ...run, qualityVerdict: { ...good, rootRunId: "other", effectiveRunId: "other" } },
  { ...run, qualityVerdict: { ...good, effectiveRunId: "other" } },
  { ...run, qualityVerdict: { ...good, rootRunId: undefined } },
  { ...run, qualityVerdict: { ...good, effectiveRunId: "" } },
  { ...run, qualityVerdict: { ...retried, rootRunId: "other" } },
  { ...run, qualityVerdict: { ...retried, effectiveRunId: "run1" } },
  { ...run, qualityVerdict: { ...retried, attempt: 1 } },
  { ...retryRoot, maxAttempts: 1 },
  { ...retryRoot, maxAttempts: "2" },
  { ...retryRoot, maxAttempts: 2.5 },
  { ...run, maxAttempts: 0 },
  { ...run, attempt: 3, maxAttempts: 2, qualityVerdict: { ...good, attempt: 3 } },
  { ...run, attempt: 2, retryOfId: "wrong", qualityVerdict: { ...retried, rootRunId: "original",
    attempt: 3, attempts: 3 } },
  { ...run, status: "failed" },
  { ...run, status: "running" },
  contradictory,
]) {
  response = invalid;
  await assert.rejects(client.runs.waitFor("run1"), /Invalid quality verdict/);
}
for (const valid of [
  run,
  { ...run, qualityVerdict: { ...good, status: "failed", reasons: ["security_policy_failed"] } },
  retryRoot,
  { ...run, maxAttempts: 1 },
  { ...run, attempt: 3, maxAttempts: 3, qualityVerdict: { ...good, attempt: 3 } },
  { ...run, id: "run2", retryOfId: "run1", attempt: 2, qualityVerdict: retried },
  { id: "run2", status: "passed", attempt: 2, qualityVerdict: retried },
  { ...run, id: "run2", retryOfId: "run1", attempt: 2, status: "failed",
    qualityVerdict: { ...retried, effectiveRunId: "run3", attempt: 3, attempts: 3 } },
]) {
  response = valid;
  assert.deepEqual(await client.runs.waitFor(valid.id), valid);
}
const late = new TestImprintClient({ fetch: async () => {
  await new Promise(resolve => setTimeout(resolve, 20));
  return Response.json(run);
} });
await assert.rejects(late.runs.waitFor("run1", { timeoutMs: 5 }), /Timed out/);
const report = { reportId: "build1", results: [{ title: "first" }] };
for (const invalid of [{ ...receipt, reportId: undefined }, { ...receipt, reportId: "other" },
  { ...receipt, imported: 2 }, { ...receipt, runs: [] }]) {
  response = invalid;
  await assert.rejects(client.imports.send(report), /did not confirm/);
}
response = receipt;
assert.deepEqual(await client.imports.send(report), receipt);
response = { imported: 1, runs: receipt.runs };
await assert.rejects(client.imports.junit("<testsuite/>", { reportId: "build1" }), /did not confirm/);
assert.deepEqual(await client.imports.send({ results: report.results }), response);

let launch = suite;
let currentRun = run;
const server = createServer((request, result) => {
  request.resume();
  const body = request.url === "/api/suites/smoke/run" ? launch : request.url === "/api/runs/run1" ? currentRun : null;
  result.writeHead(body ? 200 : 404, { "Content-Type": "application/json" });
  result.end(JSON.stringify(body));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  const exec = promisify(execFile);
  const cli = args => exec(process.execPath, ["packages/cli/dist/index.js", ...args], {
    env: { ...process.env, TESTIMPRINT_API_KEY: "synthetic", TESTIMPRINT_API_URL: "http://127.0.0.1:" + server.address().port },
    timeout: 15_000,
  });
  assert.equal((await cli(["--version"])).stdout.trim(), version);
  const args = ["suites", "run", "smoke", "--url", "https://example.test", "--wait"];
  await cli(args);
  currentRun = contradictory;
  await assert.rejects(cli(args), /Invalid quality verdict/);
  currentRun = { ...retryRoot, maxAttempts: 1 };
  await assert.rejects(cli(["runs", "watch", "run1"]), /Invalid quality verdict/);
  currentRun = retryRoot;
  await cli(args);
  launch = { ...suite, runs: [] };
  await assert.rejects(cli(args), /Suite dispatch/);
  await assert.rejects(cli([...args, "--timeout", "3x"]), /whole number/);
} finally {
  await new Promise(resolve => server.close(resolve));
}
console.log("Verified platform, API, lockfile and client versions plus CI failure handling for", version);
