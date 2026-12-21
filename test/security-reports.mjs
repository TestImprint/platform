import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseSecurityReport } from "../src/lib/security-reports.ts";
import { readNessusReport } from "../src/lib/nessus-report.ts";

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
assert.deepEqual(parse(sarif([])), { format: "sarif", sarifParserVersion: 2, total: 0, counts: zero, findings: [], truncated: false });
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
assert.deepEqual(sarifSummary.counts, { critical: 1, high: 1, moderate: 0, low: 3, info: 1 });
assert.equal(sarifSummary.total, 6);
assert.deepEqual(sarifSummary.findings[1], { id: "CWE-79", severity: "high", sourceRun: 1, sourceResult: 2 });
assert.doesNotMatch(JSON.stringify(sarifSummary), absent);
assert.equal(parse({ ...fixture, runs: [...fixture.runs, ...fixture.runs] }).total, 6);
assert.equal(parse(sarif([{ ruleId: "CWE-79", message }])).counts.moderate, 1);
assert.equal(parse(sarif([{ ruleId: "CWE-79", message }], {}, [{ id: "CWE-79", defaultConfiguration: { level: "error" } }])).counts.high, 1);
const rule = { id: "CWE-79", defaultConfiguration: { level: "warning" } };
const result = { ruleId: rule.id, message };
const invocation = (configuration, descriptor = { id: rule.id }) => ({
  executionSuccessful: true, ruleConfigurationOverrides: [{ descriptor, configuration }],
});
const high = invocation({ level: "error" }, { index: 0 });
const low = invocation({ level: "note" });
const withOverrides = (invocations, fields = {}, driverRule = rule) =>
  sarif([{ ...result, ...fields }], { invocations }, [driverRule]);
assert.equal(parse(withOverrides([low, high], { provenance: { invocationIndex: 1 } })).counts.high, 1);
assert.equal(parse(withOverrides([high])).counts.high, 1, "a single invocation is implicit");
assert.equal(parse(withOverrides([low], {}, { ...rule, defaultConfiguration: { level: "error" } })).counts.low, 1);
assert.equal(parse(withOverrides([high], { level: "note" })).counts.low, 1);
assert.equal(parse(withOverrides([low], { level: "error" })).counts.high, 1);
assert.equal(parse(withOverrides([high], { properties: { "security-severity": 9 } })).counts.critical, 1);
assert.equal(parse(withOverrides([invocation({ enabled: true })])).counts.moderate, 1);
for (const raw of [
  withOverrides([high, low]), withOverrides([high], { provenance: { invocationIndex: -1 } }),
  ...[null, "0", -2, 0.5, 1].map(invocationIndex => withOverrides([high], { provenance: { invocationIndex } })),
  withOverrides([{ ...high, ruleConfigurationOverrides: [...high.ruleConfigurationOverrides, ...low.ruleConfigurationOverrides] }]),
  withOverrides([invocation({ level: "error" }, { index: 1 })]),
  withOverrides([invocation({ level: "error" }, { index: 0, id: "other" })]),
  withOverrides([invocation({ level: "error" }, { id: rule.id, toolComponent: { index: 1 } })]),
  withOverrides([invocation({ level: "urgent" })]), withOverrides([invocation({ enabled: 1 })]),
  withOverrides([invocation(null)]), withOverrides([], {}, { ...rule, defaultConfiguration: { enabled: "false" } }),
]) rejected(parse, raw);

// Baseline-only findings must not outrank a current result at the same location.
const old = { ...result, level: "error", baselineState: "absent" };
assert.equal(parse(sarif([old])).total, 0);
for (const baselineState of ["new", "updated", "unchanged"]) {
  const current = { ...result, baselineState, level: "note" };
  assert.deepEqual(parse(sarif([old, current])).counts, { ...zero, low: 1 });
}
for (const baselineState of ["missing", "", null, false, []]) rejected(parse, sarif([{ ...result, baselineState }]));
rejected(parse, sarif([{ baselineState: "absent" }]));
rejected(parse, sarif([old, result]));
rejected(parse, sarif([result, old]));

const identify = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const location = (uri, line, column = 1) => ({ physicalLocation: {
  artifactLocation: { uri }, region: { startLine: line, startColumn: column },
} });
const scopedSarif = (scope, results, version = "1.0.0", rules = []) => ({
  version: "2.1.0", runs: [{ tool: { driver: { name: "Source fixture", semanticVersion: version, rules } },
    properties: { securityScanScope: scope }, invocations: [{ executionSuccessful: true }], results }],
});
const sourcePath = "src/private-fixture/token=should-never-survive.ts";
const sourceResults = [
  { ruleId: "CWE-79", level: "error", message, locations: [location(sourcePath, 5)] },
  { ruleId: "CWE-79", level: "warning", message, locations: [location(sourcePath, 5)] },
  { ruleId: "CWE-79", level: "warning", message, locations: [location(sourcePath, 8)] },
  { ruleId: "CWE-79", level: "note", message },
  { ruleId: "CWE-79", level: "error", message },
];
const scopeA = "a".repeat(64);
const scoped = parseSecurityReport("sarif", scopedSarif(scopeA, sourceResults), identify);
assert.equal(scoped.total, 3, "distinct code locations and the rule-level fallback are separate findings");
assert.deepEqual(scoped.counts, { critical: 0, high: 2, moderate: 1, low: 0, info: 0 });
assert.equal(new Set(scoped.findings.map(row => row.fingerprint)).size, 3);
assert.doesNotMatch(JSON.stringify(scoped), absent);
assert.notEqual(scoped.coverageKey,
  parseSecurityReport("sarif", scopedSarif("b".repeat(64), sourceResults), identify).coverageKey);
assert.notEqual(scoped.coverageKey,
  parseSecurityReport("sarif", scopedSarif(scopeA, sourceResults, "1.0.1"), identify).coverageKey);
assert.equal(scoped.coverageKey,
  parseSecurityReport("sarif", scopedSarif(scopeA, [...sourceResults].reverse()), identify).coverageKey);
assert.notEqual(scoped.coverageKey, identify("coverage-v1", "sarif", "Source fixture"));
const configuredRule = score => [{ id: "CWE-79", properties: { "security-severity": score } }];
assert.notEqual(
  parseSecurityReport("sarif", scopedSarif(scopeA, [], "1.0.0", configuredRule(8)), identify).coverageKey,
  parseSecurityReport("sarif", scopedSarif(scopeA, [], "1.0.0", configuredRule(7)), identify).coverageKey,
);
const sameLocation = sourceResults[0];
const runA = scopedSarif(scopeA, [sameLocation]).runs[0];
const runB = scopedSarif("b".repeat(64), [sameLocation]).runs[0];
const runNewVersion = scopedSarif(scopeA, [sameLocation], "1.0.1").runs[0];
const combined = runs => parseSecurityReport("sarif", { version: "2.1.0", runs }, identify);
for (const automationDetails of [undefined, {}, { id: "" }, { id: " " }, { id: "/1" }]) {
  const unscoped = { ...runA, properties: undefined, automationDetails };
  for (const runs of [[unscoped], [runB, unscoped]]) {
    const summary = combined(runs);
    assert.equal(summary.coverageKey, undefined, "each job needs explicit scope evidence");
    assert.equal(summary.sarifScopeVersion, undefined);
    assert.equal(summary.counts.high, runs.length, "unscoped results still count toward the threshold");
  }
}
const artifacts = ["private-fixture-a.ts", "private-fixture-b.ts"].map((uri, index) =>
  ({ location: { index, uri, uriBaseId: "private-fixture-src" } }));
const at = (artifactLocation, startLine = 5) => ({ ...result,
  locations: [{ physicalLocation: { artifactLocation, region: { startLine } } }] });
const located = results => combined([{ ...runA, artifacts, results }]);
const indexed = located([at({ index: 0 }), at({ index: 1 }), at({ index: 1 }, 8)]);
assert.equal(indexed.total, 3);
assert.equal(indexed.sarifScopeVersion, 2);
assert.equal(new Set(indexed.findings.map(f => f.occurrence)).size, 3);
assert.doesNotMatch(JSON.stringify(indexed), absent);
const inline = artifacts.map(({ location: { uri, uriBaseId } }) => ({ uri, uriBaseId }));
assert.deepEqual(indexed, combined([{ ...runA, results: [at(inline[0]), at(inline[1]), at(inline[1], 8)] }]));
assert.equal(located([at({ index: 0 }), at(inline[0]), at(artifacts[0].location)]).total, 1);
assert.equal(located([at({ index: 0 }), at({ ...inline[0], uriBaseId: "other" })]).total, 2);
for (const ref of [
  {}, { index: 2 }, { index: -1 }, { index: "0" }, { index: 0.5 }, { index: null },
  { index: 0, uri: "other" }, { index: 0, uriBaseId: "other" }, { uri: "a.ts", uriBaseId: 0 },
]) rejected(located, [at(ref)]);
for (const entry of [{}, { location: {} }, { location: { index: 1, uri: "a.ts" } },
  { location: { uri: "file.ts" }, parentIndex: 1 }]) {
  rejected(parse, sarif([at({ index: 0 })], { artifacts: [entry] }));
}
assert.equal(combined([runA, runA]).total, 1, "duplicate runs with identical coverage merge");
const repeated = combined([runA, runA]);
assert.equal(repeated.coverageKey, undefined, "repeated indistinguishable jobs cannot establish comparison scope");
assert.equal(repeated.sarifScopeVersion, undefined);
assert.equal(repeated.sarifParserVersion, 2, "comparison eligibility must not change release eligibility");
const higher = combined([
  { ...runA, results: [{ ...sameLocation, level: "note" }] },
  { ...runA, results: [{ ...result, kind: "pass", level: "none" }, sameLocation, sameLocation] },
]);
assert.equal(higher.total, 1);
assert.equal(higher.findings[0].severity, "high");
assert.equal(higher.findings[0].sourceRun, 2);
assert.equal(higher.findings[0].sourceResult, 2, "link to the first result at the highest severity");
for (const automationDetails of [null, "job", { id: [] }, { id: null }, { correlationGuid: false }]) {
  rejected(parse, sarif([], { automationDetails }));
}
for (const other of [runB, runNewVersion]) {
  const rows = combined([runA, other]);
  assert.equal(rows.total, 2, "distinct run coverage retains both occurrences");
  assert.notEqual(rows.findings[0].fingerprint, rows.findings[1].fingerprint);
  assert.doesNotMatch(JSON.stringify(rows), absent);
}
assert.equal(parseSecurityReport("sarif", sarif([{ ruleId: "CWE-79", locations: [location(sourcePath, 5)] }]), identify).total, 1);
for (const invalidLocation of [
  [location(sourcePath, 0)], [location(sourcePath, 5, -1)],
  [{ physicalLocation: { artifactLocation: { uri: 22 } } }],
  [{ physicalLocation: { artifactLocation: { uri: "x".repeat(2_049) } } }],
]) rejected(parse, sarif([{ ruleId: "CWE-79", locations: invalidLocation }]));
for (const invalidScope of ["ABC".padEnd(64, "0"), "x".repeat(64), 42, null]) {
  rejected(parse, scopedSarif(invalidScope, []));
}
for (const invalidVersion of ["", "v1.0.0", "1.0", "1.0.0".repeat(30), 100, null]) {
  rejected(parse, scopedSarif(scopeA, [], invalidVersion));
}
for (const level of ["debug", "", null, 10]) {
  rejected(parse, scopedSarif(scopeA, [], "1.0.0", [{ id: "CWE-79", defaultConfiguration: { level } }]));
}
for (const score of ["high", "0", 0, 11, null, {}, "7." + "0".repeat(100)]) {
  rejected(parse, scopedSarif(scopeA, [], "1.0.0", [{ id: "CWE-79", properties: { "security-severity": score } }]));
}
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

const nessus = raw => parseSecurityReport("nessus", raw);
const xml = hosts => `<NessusClientData_v2><Report name="secret-value">${hosts}</Report></NessusClientData_v2>`;
const host = (items, name = "private-fixture") => `<ReportHost name="${name}">${items}</ReportHost>`;
const item = (id, severity) => `<ReportItem pluginID="${id}" severity="${severity}"/>`;
const exported = `<?xml version="1.0" encoding="UTF-8"?>
<NessusClientData_v2>
  <Policy><policyName>secret-value</policyName></Policy>
  <Report name="private-fixture">
    <ReportHost name="private-fixture-a">
      <HostProperties><tag name="host-ip">private-fixture-ip</tag></HostProperties>
      <ReportItem pluginID="101" severity="1" port="0" pluginName="secret-value">
        <plugin_output><![CDATA[${text}]]></plugin_output>
      </ReportItem>
      ${item(101, 3)}${item(102, 0)}${item(103, 1)}
    </ReportHost>
    ${host(item(101, 4) + item(101, 2) + item(104, 2) + item(105, 3), "private-fixture-b")}
  </Report>
</NessusClientData_v2>`;
const imported = nessus(exported);
assert.equal(imported.format, "nessus");
assert.equal(imported.total, 5);
assert.equal(imported.hostCount, 2);
assert.deepEqual(imported.counts, { critical: 1, high: 1, moderate: 1, low: 1, info: 1 });
assert.deepEqual(imported.findings[0], { id: "Plugin 101", severity: "critical", affectedHosts: 2 });
assert.ok(imported.findings.slice(1).every(row => row.affectedHosts === 1));
assert.doesNotMatch(JSON.stringify(imported), absent);

const referenced = xml(host([
  '<ReportItem pluginID="101" severity="3"><cve> CVE-2024-1234 </cve><cve>cve-2025-12345</cve>',
  '<cve>CVE-2025-1234567890123</cve>',
  '<cve>private-fixture</cve><cve>CVE-2020-1111<x/></cve>',
  '<plugin_output>CVE-2020-9999</plugin_output></ReportItem>',
  '<ReportItem pluginID="101" severity="4"><cve>CVE-2024-1234</cve></ReportItem>',
].join("")));
const references = readNessusReport(referenced, 20_000).plugins[0];
assert.deepEqual(references.cves, ["CVE-2024-1234", "CVE-2025-12345", "CVE-2025-1234567890123"]);
assert.equal(references.cvesTruncated, undefined);
assert.doesNotMatch(JSON.stringify(references), absent);
const referencedSummary = nessus(referenced);
assert.deepEqual(referencedSummary.findings[0].cves, references.cves);
assert.doesNotMatch(JSON.stringify(referencedSummary), absent);
const abundant = xml(host('<ReportItem pluginID="101" severity="2">' +
  Array.from({ length: 21 }, (_, index) => '<cve>CVE-2024-' + (1020 - index) + '</cve>').join("") +
  '</ReportItem>'));
const capped = readNessusReport(abundant, 20_000).plugins[0];
assert.equal(capped.cves.length, 20);
assert.equal(capped.cvesTruncated, true);
assert.equal(capped.cves[0], "CVE-2024-1000");
assert.equal(capped.cves.at(-1), "CVE-2024-1019");
assert.equal(nessus(abundant).findings[0].cvesTruncated, true);

const validItem = item(100, 1);
const validXml = xml(host(validItem));
for (const invalid of [
  null, {}, "", JSON.stringify(fixture), "<NessusClientData_v2><Policy/></NessusClientData_v2>",
  xml(""), xml(validItem), xml(host(validItem) + host("", "other")), xml(host(validItem, " ")),
  xml(host(item(text, 2))), xml(host(item(0, 3))), xml(host('<ReportItem severity="1"/>')),
  xml(host(validItem + item(101, 5))), xml(host('<ReportItem pluginID="101"/>')),
  xml(host("<HostProperties>" + validItem + "</HostProperties>")),
  validXml.replace("</Report>", "</Report><Report/>"), validXml.slice(0, -1),
  '<!DOCTYPE NessusClientData_v2>' + validXml, '<?private-fixture secret-value?>' + validXml,
  '<?xml version="1.0" encoding="UTF-16"?>' + validXml,
  xml(host(validItem.repeat(20_001))),
  validXml + " ".repeat(4 * 1024 * 1024),
]) rejected(nessus, invalid);

const plugins = nessus(xml(host(Array.from({ length: 101 }, (_, i) => item(i + 1, i === 100 ? 4 : 0)).join(""))));
assert.equal(plugins.total, 101);
assert.equal(plugins.truncated, true);
assert.equal(plugins.findings.length, 100);
assert.equal(plugins.counts.info, 100);
assert.equal(plugins.findings[0].id, "Plugin 101");
console.log("Security report checks passed for npm audit v2, SARIF and Nessus v2, privacy, duplicates, totals and limits.");
