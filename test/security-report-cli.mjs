import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "testimprint-ci-gate-"));
const json = join(dir, "fixture.json");
const original = { args: process.argv, fetch: globalThis.fetch, log: console.log, error: console.error, exit: process.exitCode };
let calls = 0;
let status = "passed";
const logs = [];
try {
  console.log = console.error = value => logs.push(value);
  await writeFile(json, JSON.stringify({ marker: "private-report-text" }));
  process.env.TESTIMPRINT_API_URL = "https://appliance.test";
  process.env.TESTIMPRINT_API_KEY = "secret-test-key";
  process.argv = ["node", "cli", "sarif", json, "Test CI", "123ABCD"];
  globalThis.fetch = async (url, options) => {
    calls++;
    assert.equal(url.href, "https://appliance.test/api/quality/security-reports");
    assert.equal(options.headers.Authorization, "Bearer secret-test-key");
    assert.equal(options.redirect, "error");
    assert.equal(JSON.parse(options.body).report.marker, "private-report-text");
    return Response.json({
      status, threshold: status === "reported" ? "report" : "high", format: "sarif",
      total: 3, blocking: status === "failed" ? 1 : 0, commitSha: "123abcd",
    }, { status: 201 });
  };
  for (const [s, code] of [["passed", 0], ["failed", 1], ["reported", 0], ["malformed", 2]]) {
    status = s;
    await import("../public/testimprint-security-report.mjs?" + s);
    assert.equal(process.exitCode, code);
  }
  process.env.TESTIMPRINT_API_URL = "http://appliance.test";
  await import("../public/testimprint-security-report.mjs?http");
  assert.equal(process.exitCode, 2);
  assert.equal(calls, 4);
  assert.doesNotMatch(logs.join(" "), /private-report-text|secret-test-key/);
} finally {
  process.argv = original.args;
  process.exitCode = original.exit;
  globalThis.fetch = original.fetch;
  console.log = original.log;
  console.error = original.error;
  await rm(dir, { recursive: true, force: true });
}
console.log("CI security report upload, privacy and exit codes passed.");
