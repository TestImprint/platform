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

const good = { status: "passed", terminal: true, reasons: [], attempts: 1 };
const run = { id: "run1", status: "passed", qualityVerdict: good };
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
]) {
  response = invalid;
  await assert.rejects(client.runs.waitFor("run1"), /Invalid quality verdict/);
}
response = run;
assert.deepEqual(await client.runs.waitFor("run1"), run);
const late = new TestImprintClient({ fetch: async () => {
  await new Promise(resolve => setTimeout(resolve, 20));
  return Response.json(run);
} });
await assert.rejects(late.runs.waitFor("run1", { timeoutMs: 5 }), /Timed out/);
const report = { reportId: "build1", results: [{ title: "first" }] };
for (const invalid of [{ ...receipt, reportId: "other" }, { ...receipt, imported: 2 }, { ...receipt, runs: [] }]) {
  response = invalid;
  await assert.rejects(client.imports.send(report), /did not confirm/);
}
response = receipt;
assert.deepEqual(await client.imports.send(report), receipt);

let launch = suite;
const server = createServer((request, result) => {
  request.resume();
  const body = request.url === "/api/suites/smoke/run" ? launch : request.url === "/api/runs/run1" ? run : null;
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
  launch = { ...suite, runs: [] };
  await assert.rejects(cli(args), /Suite dispatch/);
  await assert.rejects(cli([...args, "--timeout", "3x"]), /whole number/);
} finally {
  await new Promise(resolve => server.close(resolve));
}
console.log("Verified platform, API, lockfile and client versions plus CI failure handling for", version);
