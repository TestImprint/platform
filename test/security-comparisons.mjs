import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { compareReports, evidenceCsv, evidenceSnapshot, sameSeries } from "../src/lib/security-center.ts";
import { parseSecurityReport } from "../src/lib/security-reports.ts";

// Use only synthetic imports. The callback models the server's workspace-scoped
// keys so this suite can run offline without any database or provider.
const identify = (key = "workspace-1") => (...parts) =>
  createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
const timestamp = "2026-01-02T03:04:05.000Z";
const privateNote = "fixture-do-not-export";
const report = (id, data) => ({
  id, name: "Build", commitSha: id === "before" ? "a".repeat(40) : "b".repeat(40),
  threshold: "high", createdAt: timestamp, ...data, blocking: data.counts.high + data.counts.critical,
  status: data.counts.high + data.counts.critical ? "failed" : "passed",
});
function audit(id, entries, key = identify()) {
  const totals = { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: entries.length };
  const vulnerabilities = Object.fromEntries(entries.map(([name, severity]) => {
    totals[severity]++;
    return [name, { name, severity, via: [privateNote] }];
  }));
  return report(id, parseSecurityReport("npm-audit", {
    auditReportVersion: 2, vulnerabilities, metadata: { vulnerabilities: totals },
  }, key));
}
function sarif(id, tools, key = identify()) {
  const runs = tools.map(([name, rules]) => ({
    tool: { driver: { name } },
    results: rules.map(([ruleId, level]) => ({ ruleId, level, message: { text: privateNote } })),
  }));
  return report(id, parseSecurityReport("sarif", { version: "2.1.0", runs }, key));
}
function nessus(id, hosts, key = identify()) {
  const body = hosts.map(([name, entries]) => {
    const items = entries.map(([plugin, severity]) => `<ReportItem pluginID="${plugin}" severity="${severity}"/>`);
    return `<ReportHost name="${name}">${items.join("")}</ReportHost>`;
  }).join("");
  const xml = `<NessusClientData_v2><Report name="${privateNote}">${body}</Report></NessusClientData_v2>`;
  return report(id, parseSecurityReport("nessus", xml, key));
}
function unavailable(current, baseline) {
  const result = compareReports(current, baseline);
  assert.ok(result.reason, "Incomplete evidence needs a visible reason");
  assert.equal(result.items.length, current.findings.length);
  assert(result.items.every((f, i) => f.change === "uncompared" && f.index === i && f.previous === undefined));
}

// Identical totals and display aliases can conceal a replacement. Match
// recurring items across reordering, including their earlier severity.
const before = audit("before", [["private-first", "high"], ["widget", "low"], ["shared", "high"]]);
const after = audit("after", [["private-second", "high"], ["shared", "low"], ["widget", "high"]]);
assert.deepEqual(after.counts, before.counts);
assert.equal(after.findings[0].id, "Package 1");
assert.equal(before.findings[0].id, "Package 1");
assert.notEqual(after.findings[0].fingerprint, before.findings[0].fingerprint);
assert.equal(sameSeries(after, before), true);
const unchangedInput = JSON.stringify([after, before]);
const delta = compareReports(after, before);
assert.equal(delta.reason, null);
assert.deepEqual(delta.items.map(f => [f.id, f.index, f.change, f.previous]), [
  ["Package 1", 0, "new", undefined],
  ["widget", 1, "recurring", "low"],
  ["shared", 2, "recurring", "high"],
  ["Package 1", 0, "resolved", undefined],
]);
assert.equal(JSON.stringify([after, before]), unchangedInput);
assert.doesNotMatch(unchangedInput, /private-first|private-second|fixture-do-not-export/);
const reordered = audit("reordered", [["shared", "high"], ["private-first", "high"], ["widget", "low"]]);
assert.equal(reordered.findings[1].id, "Package 2");
assert.deepEqual(compareReports(reordered, before).items.map(f => f.change), ["recurring", "recurring", "recurring"]);

// Driver identity is part of rule identity and all tools, including tools
// returning zero results, contribute to the coverage key regardless of order.
const first = ["private-driver-1", [["ABC1", "note"], ["ABC1", "error"], ["hidden/rule-a", "warning"]]];
const second = ["private-driver-2", [["ABC1", "note"]]];
const third = ["private-driver-3", []];
const oldRules = sarif("old", [first, second, third]);
const newRules = sarif("new", [third, second, ["private-driver-1", [["hidden/rule-b", "warning"], ["ABC1", "note"]]]]);
assert.equal(oldRules.total, 3);
assert.equal(oldRules.findings[0].severity, "high");
assert.notEqual(oldRules.findings[0].fingerprint, oldRules.findings[2].fingerprint);
assert.equal(newRules.coverageKey, oldRules.coverageKey);
assert.doesNotMatch(JSON.stringify([oldRules, newRules]), /private-driver|hidden|fixture-do-not-export/);
const rules = compareReports(newRules, oldRules);
assert.deepEqual(rules.items.map(f => [f.change, f.previous]), [
  ["new", undefined], ["recurring", "low"], ["recurring", "high"], ["resolved", undefined],
]);
unavailable(sarif("missing", [first, second]), oldRules);
unavailable(sarif("different", [first, second, ["private-driver-4", []]]), oldRules);
unavailable(sarif("other", [first, second, third], identify("workspace-2")), oldRules);
unavailable(audit("rotated", [["widget", "high"]], identify("rotated")), after);

// Removing a rule from the scan is not evidence of remediation. Include
// configuration even for invocations without any current findings.
function configured(id, enabled, overrides, results = []) {
  const driver = { name: "Fixture", rules: [
    { id: "X1", defaultConfiguration: { enabled, level: "error" } }, { id: "X2" },
  ] };
  const invocations = [{ executionSuccessful: true, ruleConfigurationOverrides: overrides }];
  return report(id, parseSecurityReport("sarif", {
    version: "2.1.0", runs: [{ tool: { driver }, invocations, results }],
  }, identify()));
}
const hit = { ruleId: "X1", message: { text: privateNote } };
const enabled = configured("baseline", true, [], [hit]);
const disabled = { descriptor: { index: 0 }, configuration: { enabled: false } };
const downgraded = { descriptor: { id: "X2" }, configuration: { level: "note" } };
unavailable(configured("disabled", false, []), enabled);
unavailable(configured("override", true, [disabled]), enabled);
unavailable(configured("level", true, [downgraded]), enabled);
assert.equal(configured("ordered", true, [disabled, downgraded]).coverageKey,
  configured("reversed", true, [downgraded, disabled]).coverageKey);
const absent = configured("fixed", undefined, [], [{ ...hit, baselineState: "absent" }]);
assert.deepEqual(compareReports(absent, enabled).items.map(item => item.change), ["resolved"]);

// A plugin can affect fewer hosts while the set of assessed hosts stays the same.
const hostA = ["private-host-a", [[101, 4], [102, 1]]];
const hostB = ["private-host-b", [[101, 2]]];
const oldPlugins = nessus("previous", [hostA, hostB]);
const newPlugins = nessus("current", [hostB, ["private-host-a", [[103, 3]]]]);
assert.equal(oldPlugins.coverageKey, newPlugins.coverageKey);
assert.equal(oldPlugins.findings[0].affectedHosts, 2);
assert.deepEqual(compareReports(newPlugins, oldPlugins).items.map(f => [f.id, f.change, f.previous, f.affectedHosts]), [
  ["Plugin 103", "new", undefined, 1], ["Plugin 101", "recurring", "critical", 1],
  ["Plugin 102", "resolved", undefined, 1],
]);
const substituted = nessus("changed", [hostA, ["private-host-c", hostB[1]]]);
assert.notEqual(substituted.findings[0].fingerprint, oldPlugins.findings[0].fingerprint);
unavailable(substituted, oldPlugins);
unavailable(nessus("partial", [hostA]), oldPlugins);
unavailable(nessus("other-workspace", [hostA, hostB], identify("workspace-2")), oldPlugins);
assert.doesNotMatch(JSON.stringify([oldPlugins, newPlugins]), /private-host|fixture-do-not-export/);
const pluginSnapshot = evidenceSnapshot("demo", [], newPlugins, oldPlugins);
assert.doesNotMatch(JSON.stringify(pluginSnapshot) + evidenceCsv(pluginSnapshot), /private-host|fixture-do-not-export|[a-f0-9]{64}/);

const empty = audit("empty", []);
assert.deepEqual(compareReports(empty, audit("older-empty", [])), { items: [], reason: null });
assert.deepEqual(compareReports(empty, before).items.map(f => f.change), Array(3).fill("resolved"));
assert.deepEqual(compareReports(after, empty).items.map(f => f.change), Array(3).fill("new"));
unavailable(after);
unavailable(after, after);
unavailable(after, oldRules);
// A shared malformed key must not make two incomplete reports comparable.
unavailable({ ...after, coverageKey: "invalid" }, { ...before, coverageKey: "invalid" });
unavailable(after, { ...before, name: "Other branch" });
const legacy = sarif("legacy", [first, second, third], null);
unavailable(newRules, legacy);
unavailable(legacy, oldRules);
const many = audit("large", Array.from({ length: 101 }, (_, i) => ["package-" + i, "low"]));
assert.equal(many.total, 101);
assert.equal(many.findings.length, 100);
assert.equal(many.truncated, true);
const badFingerprint = fp => before.findings.map((f, i) => i === 0 ? { ...f, fingerprint: fp } : f);
for (const broken of [
  many, { ...many, truncated: false }, { ...before, coverageKey: undefined }, { ...before, total: 1 },
  ...[undefined, "invalid", before.findings[1].fingerprint].map(fp => ({ ...before, findings: badFingerprint(fp) })),
]) {
  unavailable(broken, after);
  unavailable(after, broken);
}

// Parse fully quoted fields, including escaped quotes and embedded newlines.
// A split on commas or line endings would miss misaligned columns.
function csvRows(csv) {
  const cell = /"((?:[^"]|"")*)"(,|\r\n)/gy;
  const rows = [];
  let columns = [];
  while (cell.lastIndex < csv.length) {
    const match = cell.exec(csv);
    assert.ok(match, "Malformed CSV field");
    columns.push(match[1].replaceAll('""', '"'));
    if (match[2] === "\r\n") {
      rows.push(columns);
      columns = [];
    }
  }
  assert.equal(columns.length, 0);
  assert(rows.every(row => row.length === rows[0].length), "Each CSV row must have one cell per heading");
  return rows;
}

const run = {
  id: "fixture-run", flowName: privateNote, createdAt: timestamp, security: {
    mode: "enforce", status: "unavailable", documents: 1, apiResponses: 0, url: privateNote,
    checks: [{ id: "hsts", passed: 1, failed: 0, unavailable: 1, header: privateNote }],
  },
};
const snapshot = evidenceSnapshot("demo", [run], { ...after, raw: privateNote, guidance: privateNote }, before);
assert.equal(snapshot.schema, "testimprint.security-evidence.v1");
assert.equal(snapshot.comparison, "Compared");
assert.equal(snapshot.findings.length, 4);
assert.equal(snapshot.recentWorkspaceRuns[0].checks[0].unavailable, 1);
assert.match(snapshot.scope, /does not certify compliance/);
const csv = evidenceCsv(snapshot);
assert.doesNotMatch(JSON.stringify(snapshot) + csv, /fixture-do-not-export|private-first|private-second|fingerprint|coverageKey|[a-f0-9]{64}/);
const rows = csvRows(csv);
assert.equal(rows.filter(row => row[0] === "Severity").length, 10);
const changes = rows.filter(row => row[0] === "Finding");
assert.deepEqual(changes.map(row => row[1]), ["after", "after", "after", "before"]);
assert.equal(changes[3][3], before.commitSha);
assert.deepEqual(changes[1].slice(6, 10), ["widget", "high", "recurring", "low"]);
assert.deepEqual(rows.find(row => row[0] === "Check").slice(10, 13), ["1", "0", "1"]);
assert.equal(csvRows(evidenceCsv(evidenceSnapshot("demo", []))).length, 1);
assert.equal(evidenceSnapshot("demo", [run]).findings.length, 0);
assert.ok(evidenceSnapshot("demo", [], after, many).findings.every(f => f.change === "uncompared"));
for (const id of ["=1+1", " +2", "-3", "@org/demo", "\t=2", "\r\n+4", 'a,"b"\r\nc']) {
  const crafted = { ...snapshot, findings: [{ id, severity: "low", change: "new" }] };
  const rows = csvRows(evidenceCsv(crafted)).filter(row => row[0] === "Finding");
  assert.equal(rows.length, 1);
  assert.equal(rows[0][6], id.startsWith("a") ? id : "'" + id);
}
console.log("Security comparisons passed for tool coverage, redaction, stable findings, incomplete evidence and exports.");
