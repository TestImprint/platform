import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "testimprint-ci-gate-"));
const json = join(dir, "fixture.json");
const xml = join(dir, "fixture.nessus");
const nessus = `<?xml version="1.0" encoding="UTF-8"?>
<NessusClientData_v2><Report><ReportHost name="private-host">
  <ReportItem pluginID="101" severity="4"><plugin_output>private-report-text</plugin_output></ReportItem>
</ReportHost></Report></NessusClientData_v2>`;
const original = { args: process.argv, fetch: globalThis.fetch, log: console.log, error: console.error, exit: process.exitCode };
let calls = 0;
let status = "passed";
const logs = [];
try {
  console.log = console.error = value => logs.push(value);
  await writeFile(json, JSON.stringify({ marker: "private-report-text" }));
  await writeFile(xml, nessus);
  process.env.TESTIMPRINT_API_URL = "https://appliance.test";
  process.env.TESTIMPRINT_API_KEY = "secret-test-key";
  process.argv = ["node", "cli", "sarif", json, "Test CI", "123ABCD"];
  globalThis.fetch = async (url, options) => {
    calls++;
    assert.equal(url.href, "https://appliance.test/api/quality/security-reports");
    assert.equal(options.headers.Authorization, "Bearer secret-test-key");
    assert.equal(options.redirect, "error");
    const { format, report } = JSON.parse(options.body);
    assert.equal(format, process.argv[2]);
    if (format === "nessus") assert.equal(report, nessus);
    else assert.equal(report.marker, "private-report-text");
    return Response.json({
      status, threshold: status === "reported" ? "report" : "high", format,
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
  process.env.TESTIMPRINT_API_URL = "https://appliance.test";
  process.argv = ["node", "cli", "nessus", xml, "Test CI", "123ABCD"];
  status = "failed";
  await import("../public/testimprint-security-report.mjs?nessus");
  assert.equal(process.exitCode, 1);
  assert.equal(calls, 5);
  // The second file fits on disk but grows beyond the request cap when escaped.
  for (const [kind, source] of [
    ["large", nessus + " ".repeat(4 * 1024 * 1024)],
    ["escaped", nessus + "\n".repeat(2 * 1024 * 1024 + 4096)],
    ["non-xml", "private-report-text"],
  ]) {
    await writeFile(xml, source);
    await import("../public/testimprint-security-report.mjs?nessus-" + kind);
    assert.equal(process.exitCode, 2);
    assert.equal(calls, 5);
  }
  assert.doesNotMatch(logs.join(" "), /private-report-text|private-host|secret-test-key/);
} finally {
  process.argv = original.args;
  process.exitCode = original.exit;
  globalThis.fetch = original.fetch;
  console.log = original.log;
  console.error = original.error;
  await rm(dir, { recursive: true, force: true });
}
console.log("CI security report upload, privacy and exit codes passed.");
