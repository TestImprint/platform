import { canonicalReportIssueType, canonicalReportProperty } from "../product-namespace";
import { createHash } from "node:crypto";
import { SaxesParser } from "saxes";
import type { JUnitParseOptions, NormalizedReport, NormalizedReportTest, ReportAttempt, ReportIssue, ReportProperty, ReportStatus, ReportSuite, ReportSummary } from "./types";

export const MAX_JUNIT_BYTES = 10 * 1024 * 1024;
export const MAX_JUNIT_TESTS = 1000;
const MAX_TEXT = 32 * 1024, MAX_LOG = 32 * 1024, MAX_DEPTH = 16, MAX_NODES = 100000;
export function validateReportPropertyBounds(properties: ReportProperty[]): void { const platform = properties.filter((property) => canonicalReportProperty(property.name).startsWith("testimprint.")).length; if (platform > 16 || properties.length - platform > 100) throw new Error("JUnit properties exceed 100 user entries or 16 provenance entries."); }
export const MAX_NORMALIZED_REPORT_BYTES = 20 * 1024 * 1024;
const knownFrameworks = new Set(["junit", "pest", "phpunit", "playwright", "cypress", "jest", "mocha", "vitest", "custom", "appium"]);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
function seconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(Number(value)) || Number(value) > 7 * 86400) throw new Error("JUnit time must be finite, nonnegative seconds up to seven days.");
  return Math.round(Number(value) * 1000);
}
function mergeProperties(...groups: ReportProperty[][]): ReportProperty[] {
  const result: ReportProperty[] = [], keys = new Set<string>();
  for (const property of groups.flat()) { const key = JSON.stringify(property); if (!keys.has(key)) { keys.add(key); result.push(property); } }
  validateReportPropertyBounds(result); return result;
}
function safeId(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[A-Za-z0-9._:/-]{1,200}$/.test(value)) throw new Error(`${label} must be a safe identifier up to 200 characters.`); return value;
}
export function summarizeReport(report: Pick<NormalizedReport, "results">): ReportSummary {
  const tests = report.results;
  return { tests: tests.length, passed: tests.filter((test) => test.status === "passed").length, failures: tests.filter((test) => ["failed", "timedOut"].includes(test.status)).length, errors: tests.filter((test) => test.status === "error").length, skipped: tests.filter((test) => test.status === "skipped").length, duration: tests.reduce((total, test) => total + (test.duration ?? 0), 0) };
}

type TestDraft = { attrs: Record<string, string>; suitePath: string[]; suiteRefs: SuiteDraft[]; properties: ReportProperty[]; issues: ReportIssue[]; retry: Array<ReportAttempt & { extension: string }>; skipped: boolean; stdout?: string; stderr?: string };
type SuiteDraft = ReportSuite & { properties: ReportProperty[] };
type Frame = { name: string; attrs: Record<string, string>; text: string; limit: number; truncated: boolean; test?: TestDraft; suite?: SuiteDraft };

/** Strict bounded XML parsing. No DTD, entity definitions, external reads, or executable steps. */
export function parseJUnitXml(xml: string, options: JUnitParseOptions = {}): NormalizedReport {
  if (typeof xml !== "string" || !xml.trim() || Buffer.byteLength(xml) > MAX_JUNIT_BYTES) throw new Error("JUnit XML must be nonempty UTF-8 text up to 10MB.");
  const framework = options.framework || "junit"; if (!knownFrameworks.has(framework)) throw new Error("Unknown report framework.");
  const report: NormalizedReport = { schemaVersion: 1, format: "junit", framework, reportId: safeId(options.reportId, "Report ID") || `junit:${hash(xml)}`, results: [] };
  for (const [key, maximum] of [["suiteName", 2000], ["environment", 200], ["browser", 100], ["targetUrl", 8192], ["generationId", 200]] as const) { const option = options[key]; if (option !== undefined) { if (typeof option !== "string" || Buffer.byteLength(option) > maximum) throw new Error(`Invalid report ${key}.`); report[key] = option; } }
  const stack: Frame[] = [], drafts: TestDraft[] = [], suites: SuiteDraft[] = [], rootProperties: ReportProperty[] = [], warnings: string[] = [];
  let nodes = 0, rootName = "", decodedText = 0;
  const warn = (text: string) => { if (!warnings.includes(text) && warnings.length < 100) warnings.push(text); };
  const parser = new SaxesParser({ xmlns: true, defaultXMLVersion: "1.0", forceXMLVersion: true });
  parser.on("error", (error) => { throw new Error(`Invalid JUnit XML: ${error.message.slice(0, 300)}`); });
  parser.on("doctype", () => { throw new Error("JUnit XML DTD and entity declarations are forbidden."); });
  parser.on("processinginstruction", () => { throw new Error("JUnit XML processing instructions are forbidden."); });
  parser.on("xmldecl", (declaration) => { if (declaration.version && declaration.version !== "1.0" || declaration.encoding && !/^(UTF-?8|US-ASCII)$/i.test(declaration.encoding)) throw new Error("JUnit reports must use XML 1.0 UTF-8/ASCII."); });
  parser.on("opentagstart", () => { if (++nodes > MAX_NODES || stack.length >= MAX_DEPTH) throw new Error("JUnit XML exceeds the element or nesting limit."); });
  parser.on("opentag", (tag) => {
    const name = tag.local;
    const attrs: Record<string, string> = {};
    if (Object.keys(tag.attributes).length > 100) throw new Error("JUnit elements support at most 100 attributes.");
    for (const attribute of Object.values(tag.attributes)) if (!attribute.uri) { if (Buffer.byteLength(attribute.value) > MAX_TEXT || attribute.local.length > 200) throw new Error("JUnit attribute exceeds the size limit."); Object.defineProperty(attrs, attribute.local, { value: attribute.value, enumerable: true }); }
    if (!stack.length) { if (rootName || !["testsuites", "testsuite"].includes(name)) throw new Error("JUnit root must be testsuite or testsuites."); rootName = name; report.metadata = { ...(attrs.name ? { name: attrs.name } : {}), ...(attrs.timestamp ? { timestamp: attrs.timestamp } : {}) }; }
    const parent = stack.at(-1);
    if ((name === "testsuite" || name === "testsuites") && parent && !["testsuite", "testsuites"].includes(parent.name)) throw new Error("JUnit suites cannot be nested inside test cases or metadata.");
    const frame: Frame = { name, attrs, text: "", limit: ["system-out", "system-err"].includes(name) ? MAX_LOG : MAX_TEXT, truncated: false };
    if (name === "testsuite") {
      if (suites.length >= 2000) throw new Error("JUnit report exceeds 2000 suites.");
      const parents = stack.flatMap((item) => item.suite ? [item.suite] : []); const suite: SuiteDraft = { name: attrs.name || "Unnamed suite", path: [...parents.map((item) => item.name), attrs.name || "Unnamed suite"], properties: [], ...(attrs.timestamp ? { timestamp: attrs.timestamp } : {}), ...(attrs.time === undefined ? {} : { duration: seconds(attrs.time) }) }; frame.suite = suite; suites.push(suite);
    }
    if (name === "testcase") {
      if (stack.some((item) => item.test) || !parent || !["testsuite", "testsuites"].includes(parent.name)) throw new Error("JUnit testcase must belong directly to a suite.");
      if (drafts.length >= MAX_JUNIT_TESTS || !attrs.name?.trim() || attrs.name.length > 2000) throw new Error("JUnit report needs named test cases and supports at most 1000 tests.");
      const refs = stack.flatMap((item) => item.suite ? [item.suite] : []); const test: TestDraft = { attrs, suitePath: refs.map((suite) => suite.name), suiteRefs: refs, properties: [], issues: [], retry: [], skipped: false }; frame.test = test; drafts.push(test);
    }
    if (["failure", "error", "skipped", "flakyFailure", "flakyError", "rerunFailure", "rerunError"].includes(name) && parent?.name !== "testcase") throw new Error("JUnit outcomes must be children of testcase.");
    stack.push(frame);
  });
  const text = (value: string) => {
    decodedText += Buffer.byteLength(value); if (decodedText > MAX_JUNIT_BYTES) throw new Error("JUnit decoded text exceeds 10MB.");
    const frame = [...stack].reverse().find((item) => ["failure", "error", "skipped", "flakyFailure", "flakyError", "rerunFailure", "rerunError", "system-out", "system-err", "property"].includes(item.name));
    if (!frame) return;
    if (frame.truncated) return;
    if (Buffer.byteLength(frame.text) + Buffer.byteLength(value) > frame.limit) { frame.truncated = true; frame.text = Buffer.from(frame.text + value).subarray(0, frame.limit - 16).toString("utf8").replace(/\uFFFD$/, "") + "\n[truncated]"; } else frame.text += value;
  };
  parser.on("text", text); parser.on("cdata", text);
  parser.on("closetag", () => {
    const frame = stack.pop()!; const test = [...stack].reverse().find((item) => item.test)?.test; const suite = [...stack].reverse().find((item) => item.suite)?.suite;
    if (frame.truncated) warn(`${frame.name} content was truncated at${frame.limit} characters.`);
    if (frame.name === "property") {
      if (stack.at(-1)?.name !== "properties" || !frame.attrs.name || frame.attrs.name.length > 500) throw new Error("JUnit properties require a name inside properties.");
      const property = { name: frame.attrs.name, value: (frame.attrs.value ?? frame.text).slice(0, MAX_TEXT) }; const target = test?.properties || suite?.properties || rootProperties; target.push(property); validateReportPropertyBounds(target);
    } else if (["system-out", "system-err"].includes(frame.name)) {
      const key = frame.name === "system-out" ? "stdout" : "stderr";
      if (test) test[key] = frame.text; else if (suite) suite[key] = frame.text; else (report.metadata ??= {})[key] = frame.text;
    } else if (frame.name === "skipped" && test) { test.skipped = true; if (frame.attrs.message || frame.text) test.properties.push({ name: "junit.skipReason", value: frame.attrs.message || frame.text }); }
    else if (["failure", "error"].includes(frame.name) && test) { if (test.issues.length >= 100) throw new Error("JUnit supports at most 100 issues per test."); test.issues.push({ kind: frame.name as "failure" | "error", ...(frame.attrs.message ? { message: frame.attrs.message } : {}), ...(frame.attrs.type ? { type: frame.attrs.type } : {}), ...(frame.text ? { text: frame.text } : {}) }); }
    else if (["flakyFailure", "flakyError", "rerunFailure", "rerunError"].includes(frame.name) && test) { if (test.retry.length >= 99) throw new Error("JUnit supports at most 100 attempts per test."); test.retry.push({ extension: frame.name, status: frame.name.endsWith("Error") ? "error" : "failed", ...(frame.attrs.message ? { message: frame.attrs.message } : {}), ...(frame.attrs.type ? { type: frame.attrs.type } : {}), ...(frame.text ? { text: frame.text } : {}), ...(frame.attrs.time === undefined ? {} : { duration: seconds(frame.attrs.time) }) }); }
  });
  // Feed bounded chunks; saxes never resolves an external entity or reads a URL.
  for (let offset = 0; offset < xml.length; offset += 16384) parser.write(xml.slice(offset, offset + 16384)); parser.close();
  const identities = new Map<string, number>(); let normalizedBytes = 0;
  for (const draft of drafts) {
    const attrs = draft.attrs, properties = mergeProperties(rootProperties, ...draft.suiteRefs.map((suite) => suite.properties), draft.properties);
    const property = (name: string) => (properties.findLast((entry) => entry.name === name) ?? properties.findLast((entry) => canonicalReportProperty(entry.name) === name))?.value;
    const dataset = attrs.dataset || attrs["data-set"] || property("dataset") || property("dataSet");
    const explicit = property("testimprint.testId");
    const identity = JSON.stringify([draft.suitePath, attrs.classname || "", attrs.file || "", attrs.name, dataset || "", property("junit.uniqueId") || property("junit-platform-unique-id") || attrs.id || ""]);
    const occurrence = (identities.get(identity) || 0) + 1; identities.set(identity, occurrence);
    const testId = explicit && /^[A-Za-z0-9._:/-]{1,200}$/.test(explicit) ? explicit : `test:${hash(occurrence === 1 ? identity : `${identity}:${occurrence}`)}`;
    const lastRerun = draft.retry.findLast((attempt) => attempt.extension.startsWith("rerun"));
    const qualityGateIssue = draft.issues.some((issue) => canonicalReportIssueType(issue.type) === "TestImprintQualityGate");
    let status: ReportStatus = qualityGateIssue ? "error" : lastRerun ? lastRerun.status : draft.issues.some((issue) => issue.kind === "error") ? "error" : draft.issues.length ? "failed" : draft.skipped || /^(skipped|disabled|notrun)$/i.test(attrs.status || "") ? "skipped" : /^(failed|failure)$/i.test(attrs.status || "") ? "failed" : attrs.status === "error" ? "error" : /^(timedOut|timeout)$/i.test(attrs.status || "") ? "timedOut" : "passed";
    if (status === "failed" && (property("testimprint.outcome") === "timedOut" || /^(timedOut|timeout)$/i.test(attrs.status || ""))) status = "timedOut";
    const assertions = attrs.assertions === undefined ? undefined : Number(attrs.assertions); if (assertions !== undefined && (!Number.isSafeInteger(assertions) || assertions < 0 || assertions > 1000000000)) throw new Error("Invalid JUnit assertion count.");
    const duration = seconds(attrs.time); const primary = draft.issues.findLast((issue) => canonicalReportIssueType(issue.type) !== "TestImprintQualityGate");
    const retries = draft.retry.map(({ extension: _extension, ...attempt }) => attempt);
    const attempts: ReportAttempt[] = draft.retry.length ? [...(primary ? [{ status: primary.kind === "error" ? "error" as const : "failed" as const, message: primary.message, type: primary.type, text: primary.text }] : []), ...retries, ...(status === "passed" || property("testimprint.executionStatus") === "passed" ? [{ status: "passed" as const, ...(duration === undefined ? {} : { duration }) }] : [])] : [];
    if (attempts.length > 100) throw new Error("JUnit supports at most 100 attempts per test.");
    const lastIssue = attempts.at(-1)?.status !== "passed" ? attempts.at(-1) || primary : primary;
    const line = attrs.line === undefined ? undefined : Number(attrs.line); if (line !== undefined && (!Number.isSafeInteger(line) || line < 0 || line > 10000000)) throw new Error("Invalid JUnit file line number.");
    report.results.push({ testId, title: attrs.name, status, suitePath: draft.suitePath, ...(attrs.classname ? { classname: attrs.classname } : {}), ...(attrs.file ? { file: attrs.file } : {}), ...(line === undefined ? {} : { line }), ...(assertions === undefined ? {} : { assertions }), ...(dataset ? { dataset } : {}), ...(duration === undefined ? {} : { duration }), ...(attrs.timestamp ? { timestamp: attrs.timestamp } : {}), ...(properties.length ? { properties } : {}), ...(draft.issues.length ? { issues: draft.issues } : {}), ...(draft.stdout === undefined ? {} : { stdout: draft.stdout }), ...(draft.stderr === undefined ? {} : { stderr: draft.stderr }), ...(attempts.length ? { attempts, retries: attempts.length - 1 } : {}), ...(lastIssue?.message ? { errorMessage: lastIssue.message } : {}), ...(lastIssue?.text ? { errorStack: lastIssue.text } : {}) });
    normalizedBytes += Buffer.byteLength(JSON.stringify(report.results.at(-1))); if (normalizedBytes > MAX_NORMALIZED_REPORT_BYTES) throw new Error("Inherited JUnit metadata exceeds the 20MB normalized report budget.");
  }
  if (report.results.length === 0) warn("JUnit report contains no test cases.");
  report.metadata = { ...report.metadata, ...(rootProperties.length ? { properties: rootProperties } : {}), ...(suites.length ? { suites } : {}) };
  if (!report.suiteName) report.suiteName = report.metadata.name || suites[0]?.name;
  if (warnings.length) report.warnings = warnings;
  if (Buffer.byteLength(JSON.stringify(report)) > MAX_NORMALIZED_REPORT_BYTES) throw new Error("Normalized JUnit metadata exceeds 20MB.");
  return report;
}

function xmlText(value: unknown): string {
  let clean = "";
  for (const character of String(value ?? "")) { const code = character.codePointAt(0)!; clean += code === 9 || code === 10 || code === 13 || code >= 32 && code <= 0xd7ff || code >= 0xe000 && code <= 0xfffd || code >= 0x10000 && code <= 0x10ffff ? character : "\uFFFD"; }
  return clean.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}
const attribute = (value: unknown) => xmlText(value).replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;");
const attrs = (values: Record<string, unknown>) => Object.entries(values).filter(([, value]) => value !== undefined).map(([name, value]) => ` ${name}="${attribute(value)}"`).join("");
const propertiesXml = (properties: ReportProperty[] | undefined, indent: string) => !properties?.length ? [] : [`${indent}<properties>`, ...properties.map((entry) => `${indent}  <property${attrs({ ...entry, name: canonicalReportProperty(entry.name) })} />`), `${indent}</properties>`];
function validExport(report: NormalizedReport) {
  if (!report || !Array.isArray(report.results) || report.results.length > MAX_JUNIT_TESTS) throw new Error("JUnit export supports at most 1000 results.");
  validateReportPropertyBounds(report.metadata?.properties || []);
  for (const suite of report.metadata?.suites || []) validateReportPropertyBounds(suite.properties || []);
  for (const test of report.results) validateReportPropertyBounds(test.properties || []);
  for (const test of report.results) if (!test || !["passed", "failed", "error", "skipped", "timedOut"].includes(test.status) || typeof test.title !== "string" || test.title.length > MAX_TEXT || !Array.isArray(test.suitePath) || test.suitePath.length > 14 || test.duration !== undefined && (!Number.isFinite(test.duration) || test.duration < 0 || test.duration > 7 * 86400000)) throw new Error("Invalid or unfinished JUnit export result.");
}
export function exportJUnitXml(report: NormalizedReport): string {
  validExport(report);
  type Node = { path: string[]; tests: NormalizedReportTest[]; children: Map<string, Node> };
  const tree: Node = { path: [], tests: [], children: new Map() };
  for (const test of report.results) { let current = tree; for (const name of test.suitePath.length ? test.suitePath : [report.suiteName || "TestImprint"]) { let child = current.children.get(name); if (!child) { child = { path: [...current.path, name], tests: [], children: new Map() }; current.children.set(name, child); } current = child; } current.tests.push(test); }
  const summary = summarizeReport(report); const lines = ['<?xml version="1.0" encoding="UTF-8"?>', `<testsuites${attrs({ name: report.metadata?.name || report.suiteName || "TestImprint", tests: summary.tests, failures: summary.failures, errors: summary.errors, skipped: summary.skipped, time: summary.duration / 1000, timestamp: report.metadata?.timestamp })}>`];
  lines.push(...propertiesXml(report.metadata?.properties, "  "));
  function emit(node: Node, indent: string) {
    const all = (value: Node): NormalizedReportTest[] => [...value.tests, ...[...value.children.values()].flatMap(all)]; const total = summarizeReport({ results: all(node) }); const stored = report.metadata?.suites?.find((suite) => JSON.stringify(suite.path) === JSON.stringify(node.path));
    lines.push(`${indent}<testsuite${attrs({ name: node.path.at(-1), tests: total.tests, failures: total.failures, errors: total.errors, skipped: total.skipped, time: total.duration / 1000, timestamp: stored?.timestamp })}>`);
    lines.push(...propertiesXml(stored?.properties, `${indent}  `));
    for (const test of node.tests) {
      lines.push(`${indent}  <testcase${attrs({ name: test.title, classname: test.classname, file: test.file, line: test.line, assertions: test.assertions, dataset: test.dataset, time: test.duration === undefined ? undefined : test.duration / 1000, timestamp: test.timestamp })}>`);
      const properties = [...(test.properties || []).filter((entry) => !["testimprint.testId", "testimprint.outcome"].includes(canonicalReportProperty(entry.name))), { name: "testimprint.testId", value: test.testId }, ...(test.status === "timedOut" ? [{ name: "testimprint.outcome", value: "timedOut" }] : [])]; lines.push(...propertiesXml(properties, `${indent}    `));
      if (test.status === "skipped") lines.push(`${indent}    <skipped${attrs({ message: test.properties?.find((entry) => entry.name === "junit.skipReason")?.value })} />`);
      if (["failed", "error", "timedOut"].includes(test.status)) {
        const issues = test.issues?.length ? test.issues : [{ kind: test.status === "error" ? "error" as const : "failure" as const, message: test.errorMessage || (test.status === "timedOut" ? "Test timed out" : "Test failed"), text: test.errorStack }];
        for (const issue of issues) lines.push(`${indent}    <${issue.kind}${attrs({ message: issue.message, type: canonicalReportIssueType(issue.type) })}>${xmlText(issue.text)}</${issue.kind}>`);
      }
      const firstIssue = test.issues?.at(-1); const attempts = test.attempts || [];
      for (const [index, attempt] of attempts.entries()) { if (attempt.status === "passed" || index === 0 && firstIssue && firstIssue.message === attempt.message && firstIssue.text === attempt.text && firstIssue.type === attempt.type) continue; const successfulExecution = test.properties?.findLast((property) => canonicalReportProperty(property.name) === "testimprint.executionStatus")?.value === "passed" || attempts.at(-1)?.status === "passed" || test.status === "passed"; const tag = `${successfulExecution ? "flaky" : "rerun"}${attempt.status === "error" ? "Error" : "Failure"}`; lines.push(`${indent}    <${tag}${attrs({ message: attempt.message, type: canonicalReportIssueType(attempt.type), time: attempt.duration === undefined ? undefined : attempt.duration / 1000 })}>${xmlText(attempt.text)}</${tag}>`); }
      if (test.stdout !== undefined) lines.push(`${indent}    <system-out>${xmlText(test.stdout)}</system-out>`); if (test.stderr !== undefined) lines.push(`${indent}    <system-err>${xmlText(test.stderr)}</system-err>`);
      lines.push(`${indent}  </testcase>`);
    }
    for (const child of node.children.values()) emit(child, `${indent}  `);
    if (stored?.stdout !== undefined) lines.push(`${indent}  <system-out>${xmlText(stored.stdout)}</system-out>`); if (stored?.stderr !== undefined) lines.push(`${indent}  <system-err>${xmlText(stored.stderr)}</system-err>`);
    lines.push(`${indent}</testsuite>`);
  }
  for (const child of tree.children.values()) emit(child, "  ");
  if (report.metadata?.stdout !== undefined) lines.push(`  <system-out>${xmlText(report.metadata.stdout)}</system-out>`); if (report.metadata?.stderr !== undefined) lines.push(`  <system-err>${xmlText(report.metadata.stderr)}</system-err>`);
  lines.push("</testsuites>"); const result = lines.join("\n") + "\n"; if (Buffer.byteLength(result) > MAX_JUNIT_BYTES) throw new Error("JUnit export exceeds 10MB."); return result;
}
