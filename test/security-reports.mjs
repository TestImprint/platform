import assert from "node:assert/strict";
import { parseSecurityReport } from "../src/lib/security-reports.ts";

// Synthetic reports only. No registry, source files or external tools required.
const zero = { critical: 0, high: 0, moderate: 0, low: 0, info: 0 };
function npm(vulnerabilities, counts = {}) {
  return {
    auditReportVersion: 2, vulnerabilities,
    metadata: { vulnerabilities: { ...zero, ...counts, total: Object.keys(vulnerabilities).length } },
  };
}
function sarif(results, extra = {}, rules = []) {
  return { version: "2.1.0", runs: [{ tool: { driver: { name: "Fixture", rules } }, results, ...extra }] };
}
const parse = raw => parseSecurityReport("sarif", raw);
const audit = raw => parseSecurityReport("npm-audit", raw);
const text = "/home/private-fixture/code.ts?token=should-never-survive";
const message = { text };
const absent = /private-fixture|should-never-survive|https?:|secret-value|raw-cookie|CodeSnippet|home\//;
const rejected = (parser, raw) => assert.throws(() => parser(raw), error => error instanceof Error && !absent.test(error.message));

for (const raw of [null, false, 0, {}, [], "", "{\"broken\": \"" + text, { value: "x".repeat(4 * 1024 * 1024) }]) {
  rejected(parse, raw);
  rejected(audit, raw);
}
rejected(raw => parseSecurityReport("not-supported", raw), npm({}));

assert.deepEqual(audit(npm({})), { format: "npm-audit", total: 0, counts: zero, findings: [], truncated: false });
assert.deepEqual(parse(sarif([])), { format: "sarif", total: 0, counts: zero, findings: [], truncated: false });
const report = npm({
  "demo-lib": {
    name: "demo-lib", severity: "critical", nodes: [text],
    via: [{ source: 123, title: text, url: "https://private-fixture/" }, { source: 456, title: text }],
  },
  [text]: { name: text, severity: "low", via: [] },
  "secret-value": { name: "secret-value", severity: "moderate", via: [] },
  "npm_raw-cookie": { name: "npm_raw-cookie", severity: "info", via: [] },
}, { critical: 1, low: 1, moderate: 1, info: 1 });
const summary = audit(JSON.stringify(report));
assert.equal(summary.total, 4);
assert.deepEqual(summary.findings[0], { id: "demo-lib", severity: "critical" });
assert.doesNotMatch(JSON.stringify(summary), absent);
for (const invalid of [
  { ...report, auditReportVersion: 1 }, { ...report, error: { summary: text } }, { ...report, metadata: {} },
  { ...report, vulnerabilities: {} }, { ...report, metadata: npm({}).metadata },
  npm({ a: { name: "b", severity: "high" } }, { high: 1 }), npm({ a: { name: "a", severity: "urgent" } }),
  npm({ a: { name: "a", severity: "high" } }, { critical: 1 }),
]) rejected(audit, invalid);

const fixture = sarif([
  { ruleIndex: 0, message },
  { ruleId: "CWE-79", level: "error", message, locations: [{ physicalLocation: { artifactLocation: { uri: text } } }] },
  { rule: { index: 1 }, level: "warning", message },
  { ruleId: "CWE-22", level: "note", message },
  { ruleId: "https://private-fixture/", level: "note", message },
  { ruleId: "CodeSnippet", kind: "informational", level: "none", message },
  { ruleId: "pass", kind: "pass", level: "none", message },
], { invocations: [{ executionSuccessful: true, commandLine: text, environmentVariables: { SECRET: text } }] }, [
  { id: "CWE-79", defaultConfiguration: { level: "note" } },
  { id: text, properties: { "security-severity": "9.5" } },
]);
const sarifSummary = parse(fixture);
assert.deepEqual(sarifSummary.counts, { critical: 1, high: 1, moderate: 0, low: 2, info: 1 });
assert.equal(sarifSummary.total, 5);
assert.deepEqual(sarifSummary.findings[1], { id: "CWE-79", severity: "high" });
assert.doesNotMatch(JSON.stringify(sarifSummary), absent);
assert.equal(parse({ ...fixture, runs: [...fixture.runs, ...fixture.runs] }).total, 5);
assert.equal(parse(sarif([{ ruleId: "CWE-79", message }])).counts.moderate, 1);
assert.equal(parse(sarif([{ ruleId: "CWE-79", message }], {}, [{ id: "CWE-79", defaultConfiguration: { level: "error" } }])).counts.high, 1);
for (const ruleId of ["TEST-001", "CA2100", "java:S100", "G404", "GHSA-2345-cfgh-789x"]) {
  assert.equal(parse(sarif([{ ruleId, message }])).findings[0].id, ruleId);
}
for (const [score, expected] of [[0.1, "low"], ["4.0", "moderate"], [7, "high"], ["9.0", "critical"]]) {
  const row = { ruleId: "CWE-79", message, properties: { "security-severity": score } };
  assert.equal(parse(sarif([row])).counts[expected], 1);
}

const failedTool = { executionSuccessful: false };
const failedConfig = { executionSuccessful: true, toolConfigurationNotifications: [{ level: "error", message }] };
const failedAnalysis = { executionSuccessful: true, toolExecutionNotifications: [{ level: "error", message }] };
for (const invalid of [
  { version: "2.1.0", runs: [] }, { version: "2.1.0", runs: [{}] }, { ...fixture, version: "2.0.0" },
  sarif(undefined), sarif(null), sarif([{}]), sarif([{ ruleId: text, level: "debug" }]),
  sarif([{ ruleId: text, kind: "review" }]), sarif([{ ruleId: text, kind: "open" }]),
  sarif([{ ruleId: "foo", level: "none" }]), sarif([{ ruleIndex: 2 }]),
  sarif([{ ruleId: "foo", ruleIndex: 0 }], {}, [{ id: "bar" }]),
  sarif([{ ruleId: text, properties: { "security-severity": "high" } }]),
  sarif([{ ruleId: text, properties: { "security-severity": null } }]),
  sarif([{ ruleId: text, ruleIndex: null }]),
  sarif([{ ruleIndex: 0 }], {}, [{ id: "TEST-001", properties: { "security-severity": "7." + "0".repeat(100_000) } }]),
  sarif([], { externalPropertyFileReferences: { results: [text] } }),
  ...[failedTool, failedConfig, failedAnalysis, {}].map(invocation => sarif([], { invocations: [invocation] })),
  { ...fixture, runs: [...fixture.runs, ...sarif([], { invocations: [failedTool] }).runs] },
  sarif(Array.from({ length: 20_001 }, () => ({ ruleId: "test", message: { text: "test" } }))),
]) rejected(parse, invalid);

const many = parse(sarif(Array.from({ length: 125 }, (_, index) => ({
  ruleId: "sample-" + index, level: index === 124 ? "error" : "note", message,
}))));
assert.equal(many.total, 125);
assert.equal(many.counts.low, 124);
assert.equal(many.findings[0].severity, "high");
assert.equal(many.findings.length, 100);
assert.equal(many.truncated, true);
console.log("Security report checks passed for npm audit v2 and SARIF, tool failures, privacy, duplicate rules, totals and limits.");
