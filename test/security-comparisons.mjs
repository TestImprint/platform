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
    automationDetails: { id: "build/" },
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
    version: "2.1.0", runs: [{ tool: { driver }, automationDetails: { id: "build/" }, invocations, results }],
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

// Identical tools and rules can belong to different CI jobs. A missing job
// must never turn the findings from its last run into resolved items.
const job = (id, files, correlationGuid) => ({
  tool: { driver: { name: "Example", rules: [{ id: "A123" }] } },
  automationDetails: { id, correlationGuid },
  results: files.map(uri => ({ ruleId: "A123", level: "error", message: { text: privateNote },
    locations: [{ physicalLocation: { artifactLocation: { uri } } }] })),
});
const jobs = (id, runs, key = identify()) => report(id, parseSecurityReport("sarif", { version: "2.1.0", runs }, key));
const files = ["private-first.ts", "private-second.ts"];
const frontend = job("private-frontend/", files);
const backend = job("private-backend/", []);
const both = jobs("both", [frontend, backend]);
const removed = jobs("removed", [backend]);
assert.notEqual(removed.coverageKey, both.coverageKey);
unavailable(removed, both);
assert.deepEqual(evidenceSnapshot("demo", [], removed, both).findings, []);
unavailable(jobs("replacement", [job("private-other/", []), backend]), both);
unavailable(jobs("same-category", [frontend, job("private-frontend/2", [])]), both);
unavailable(jobs("unnamed", [job(undefined, files), job(undefined, [])]), jobs("single", [job(undefined, [])]));
for (const sarifScopeVersion of [undefined, 1]) {
  const legacy = { ...both, id: "legacy", sarifScopeVersion };
  unavailable(legacy, both);
  unavailable(both, legacy);
}
// The same path in separate jobs can point to different source trees.
const samePath = category => {
  const run = job(category, ["src/handler.ts"]);
  const location = run.results[0].locations[0].physicalLocation;
  location.artifactLocation.uriBaseId = "SRCROOT";
  location.region = { startLine: 5 };
  return run;
};
const collision = jobs("collision", [samePath("private-frontend/"), samePath("private-backend/")]);
assert.equal(collision.total, 2);
assert.notEqual(collision.findings[0].fingerprint, collision.findings[1].fingerprint);
assert.notEqual(collision.findings[0].occurrence, collision.findings[1].occurrence);
const moved = compareReports(
  jobs("new-job", [job("private-frontend/", []), samePath("private-backend/")]),
  jobs("old-job", [samePath("private-frontend/"), backend]),
);
assert.deepEqual(moved.items.map(f => f.change), ["new", "resolved"]);
assert.doesNotMatch(JSON.stringify(collision), /SRCROOT|handler|private-/);
const correlationGuid = "11111111-2222-3333-8888-aaaaaaaaaaaa";
const firstBuild = jobs("first-build", [job("nightly/1", files, correlationGuid)]);
const secondBuild = jobs("second-build", [job("nightly/2", files, correlationGuid.toUpperCase())]);
assert.equal(secondBuild.coverageKey, firstBuild.coverageKey);
assert.equal(jobs("correlated", [job(undefined, [], correlationGuid)]).coverageKey?.length, 64);
assert.deepEqual(compareReports(secondBuild, firstBuild).items.map(f => f.change), ["recurring", "recurring"]);
unavailable(jobs("changed", [job("nightly/2", files, correlationGuid.replace("1111", "2222"))]), firstBuild);

// The flat summary index drives assignment. A reordering must preserve each
// occurrence's display reference and defect identity, and update the source
// positions to point to that occurrence in the newly submitted document.
const swapped = jobs("swapped", [backend, job("private-frontend/next", [...files].reverse())]);
const matches = compareReports(swapped, both);
assert.equal(matches.reason, null);
assert.equal(matches.items.length, 2);
assert.notEqual(matches.items[0].occurrence, matches.items[1].occurrence);
for (const item of matches.items) {
  const prior = both.findings[1 - item.index];
  assert.equal(item.change, "recurring");
  assert.match(item.occurrence, /^[a-f0-9]{12}$/);
  assert.equal(item.occurrence, prior.occurrence);
  assert.equal(item.fingerprint, prior.fingerprint);
  assert.equal(item.sourceRun, 2);
  assert.equal(item.sourceResult, item.index + 1);
  assert(!item.fingerprint.includes(item.occurrence));
}
const elsewhere = jobs("foreign", [frontend, backend], identify("workspace-2"));
assert.notEqual(elsewhere.findings[0].occurrence, both.findings[0].occurrence);
const oneLeft = jobs("one-left", [job("private-frontend/", [files[1]]), backend]);
const evidence = evidenceSnapshot("demo", [], oneLeft, both);
assert.deepEqual(evidence.findings.map(f => [f.id, f.change, f.occurrence, f.sourceRun, f.sourceResult]), [
  ["A123", "recurring", both.findings[1].occurrence, 1, 1],
  ["A123", "resolved", both.findings[0].occurrence, 1, 1],
]);
const evidenceRows = csvRows(evidenceCsv(evidence)).filter(r => r[0] === "Finding");
assert.deepEqual(evidenceRows.map(r => [r[1], ...r.slice(-4)]), [
  ["one-left", both.findings[1].occurrence, "1", "1", ""], ["both", both.findings[0].occurrence, "1", "1", ""],
]);
const untouched = evidenceSnapshot("demo", [], both);
assert.equal(new Set(untouched.findings.map(f => f.occurrence)).size, 2);
assert.doesNotMatch(JSON.stringify([both, firstBuild, untouched]) + evidenceCsv(evidence), /private-|11111111-2222|fixture-do-not-export/);
assert.doesNotMatch(JSON.stringify(untouched) + evidenceCsv(untouched), /fingerprint|coverageKey|[a-f0-9]{64}/);
const priorExport = evidenceSnapshot("demo", [], { ...both, sarifScopeVersion: undefined,
  findings: both.findings.map(({ id, severity, fingerprint }) => ({ id, severity, fingerprint })) });
assert.deepEqual(priorExport.findings.map(f => f.reportItem), [1, 2]);
assert.deepEqual(csvRows(evidenceCsv(priorExport)).filter(r => r[0] === "Finding").map(r => r.slice(-4)),
  [["", "", "", "1"], ["", "", "", "2"]]);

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
