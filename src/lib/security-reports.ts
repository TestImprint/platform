// Summaries contain no report text, locations, URLs, tool output, versions,
// dependency trees or raw result objects.
import { createHash } from "node:crypto";
import type { SecurityReportFormat } from "./security-formats";
import { readNessusReport } from "./nessus-report";
export type { SecurityReportFormat } from "./security-formats";
const severities = ["critical", "high", "moderate", "low", "info"] as const;
type Severity = typeof severities[number];
type Finding = {
  id: string; severity: Severity; fingerprint?: string; affectedHosts?: number; failedResponses?: number;
  cves?: string[]; cvesTruncated?: boolean;
};
type Fingerprint = (...parts: string[]) => string;
export type SecurityReportSummary = {
  format: SecurityReportFormat;
  total: number;
  counts: Record<Severity, number>;
  findings: Finding[];
  truncated: boolean;
  hostCount?: number;
  coverageComplete?: boolean;
  assessment?: {
    profile: string;
    documents: number;
    apiResponses: number;
    checkedRules: number;
    passedRules: number;
  };
  // Workspace-specific identity of the producing tools or Nessus host set.
  coverageKey?: string;
};

type Row = Record<string, unknown>;
const maxEntries = 20_000;
const displayLimit = 100;
const emptyCounts = () => ({ critical: 0, high: 0, moderate: 0, low: 0, info: 0 });

function invalid(message = "Incomplete or unsupported security report."): never {
  throw new Error(message);
}

function object(value: unknown): Row {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Row;
}

function array(value: unknown, maximum = maxEntries): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) invalid();
  return value;
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 512) invalid();
  return value;
}

function reportObject(raw: unknown) {
  let text: string;
  try {
    text = typeof raw === "string" ? raw : JSON.stringify(raw);
  } catch { invalid(); }
  if (!text || !text.trim()) invalid();
  if (Buffer.byteLength(text) > 4 * 1024 * 1024) invalid("Security reports must be at most 4 MiB.");
  try {
    return object(typeof raw === "string" ? JSON.parse(text) : raw);
  } catch { invalid("Provide a JSON security report."); }
}

// Only conventional public advisory IDs and short package slugs are eligible
// for display. Unknown or sensitive identifiers become numbered aliases.
function label(format: SecurityReportFormat, raw: string, ordinal: number) {
  if (/^(?:CVE-\d{4}-\d{4,12}|CWE-\d{1,6}|GHSA-[23456789cfghjmpqrvwx]{4}(?:-[23456789cfghjmpqrvwx]{4}){2})$/i.test(raw)) return raw;
  if (format === "npm-audit") {
    if (/^(?:@[a-z][a-z0-9-]{0,23}\/)?[a-z][a-z0-9-]{0,31}$/.test(raw) &&
        !/secret|token|passwd|password|private|credential|api-?key|bearer|[a-z0-9]{20}/i.test(raw)) return raw;
    return "Package " + ordinal;
  }
  // Compact numeric rule codes used by several CI linters. Never display
  // arbitrary slash-delimited IDs, even if a tool uses them for rules.
  if (/^(?:[A-Z]{1,5}-?\d{1,6}|[a-z]{1,5}:S\d{1,6})$/.test(raw)) return raw;
  return "Rule " + ordinal;
}

function npmFindings(report: Row, identify?: Fingerprint): Finding[] {
  if (report.auditReportVersion !== 2 || report.error !== undefined) invalid("Provide a complete npm audit v2 JSON report.");
  const totals = object(object(report.metadata).vulnerabilities);
  const entries = Object.entries(object(report.vulnerabilities));
  if (entries.length > maxEntries || totals.total !== entries.length) invalid("npm audit totals do not match the package list.");
  const counts = emptyCounts();
  const findings = entries.map(([name, raw], index) => {
    const item = object(raw);
    if (identifier(name) !== item.name || !severities.some(level => level === item.severity)) invalid();
    const severity = item.severity as Severity;
    counts[severity]++;
    return { id: label("npm-audit", name, index + 1), severity, ...(identify && { fingerprint: identify("npm-audit", name) }) };
  });
  if (severities.some(level => totals[level] !== counts[level])) invalid("npm audit severity totals do not match the package list.");
  return findings;
}

function checkInvocations(value: unknown) {
  if (value === undefined) return;
  for (const raw of array(value, 1000)) {
    const invocation = object(raw);
    if (invocation.executionSuccessful !== true) invalid("SARIF tool execution did not complete successfully.");
    for (const key of ["toolExecutionNotifications", "toolConfigurationNotifications"]) {
      if (invocation[key] === undefined) continue;
      for (const notification of array(invocation[key])) {
        const level = object(notification).level;
        if (level !== undefined && level !== "warning" && level !== "note" && level !== "none") {
          invalid("SARIF reported a tool execution or configuration error.");
        }
      }
    }
  }
}

function resolveRule(result: Row, rules: Row[], byId: Map<string, Row>) {
  const reference = result.rule === undefined ? {} : object(result.rule);
  if (reference.toolComponent !== undefined) invalid("Only inline SARIF driver rules are supported.");
  if (result.ruleIndex === null || reference.index === null || result.ruleId === null || reference.id === null) invalid();
  const index = result.ruleIndex ?? reference.index;
  if (result.ruleIndex !== undefined && reference.index !== undefined && result.ruleIndex !== reference.index) invalid();
  if (result.ruleId !== undefined && reference.id !== undefined && result.ruleId !== reference.id) invalid();
  const indexed = index !== undefined && index !== -1;
  if (indexed && (typeof index !== "number" || !Number.isInteger(index) || !rules[index])) invalid();
  const rule = indexed ? rules[index as number] : undefined;
  const id = identifier(result.ruleId ?? reference.id ?? rule?.id);
  if (rule && id !== rule.id) invalid("SARIF rule identifiers disagree.");
  return { id, descriptor: rule ?? byId.get(id) };
}

function sarifScore(score: unknown): number {
  if (typeof score !== "number" && (typeof score !== "string" || score.length > 12 || !/^\d{1,2}(?:\.\d+)?$/.test(score))) invalid();
  const n = Number(score);
  if (!(n > 0 && n <= 10)) invalid("Invalid SARIF security severity.");
  return n;
}

function sarifSeverity(result: Row, rule?: Row): Severity | null {
  const kind = result.kind === undefined ? "fail" : result.kind;
  if (kind !== "fail") {
    if (result.level !== undefined && result.level !== "none") invalid();
    if (kind === "pass" || kind === "notApplicable") return null;
    if (kind === "informational") return "info";
    invalid("SARIF contains a result that requires review or could not be assessed.");
  }
  const defaultLevel = rule?.defaultConfiguration === undefined ? undefined : object(rule.defaultConfiguration).level;
  const level = result.level === undefined ? (defaultLevel === undefined ? "warning" : defaultLevel) : result.level;
  if (level !== "error" && level !== "warning" && level !== "note") invalid("Invalid SARIF finding level.");
  const properties = (item?: Row) => item?.properties === undefined ? {} : object(item.properties);
  const override = properties(result)["security-severity"];
  const score = override === undefined ? properties(rule)["security-severity"] : override;
  if (score !== undefined) {
    // A single driver rule can be referenced by every result in the report.
    // Bound conversion cost before examining its score on each occurrence.
    const n = sarifScore(score);
    return n >= 9 ? "critical" : n >= 7 ? "high" : n >= 4 ? "moderate" : "low";
  }
  return level === "error" ? "high" : level === "warning" ? "moderate" : "low";
}

type SarifLocation = { uri: string; line?: number; column?: number };

function sarifLocation(result: Row): SarifLocation | null {
  if (result.locations === undefined) return null;
  for (const raw of array(result.locations, 100)) {
    const location = object(raw);
    if (location.physicalLocation === undefined) continue;
    const physical = object(location.physicalLocation);
    if (physical.artifactLocation === undefined) continue;
    const artifact = object(physical.artifactLocation);
    if (artifact.uri === undefined) continue;
    if (typeof artifact.uri !== "string" || !artifact.uri || artifact.uri.length > 2_048) invalid("Invalid SARIF location.");
    const region = physical.region === undefined ? {} : object(physical.region);
    const line = region.startLine;
    const column = region.startColumn;
    if (line !== undefined && (!Number.isSafeInteger(line) || (line as number) < 1) ||
      column !== undefined && (!Number.isSafeInteger(column) || (column as number) < 1)) invalid("Invalid SARIF location.");
    return { uri: artifact.uri, ...(line !== undefined && { line: line as number }),
      ...(column !== undefined && { column: column as number }) };
  }
  return null;
}

function sarifScope(run: Row): string | null {
  if (run.properties === undefined) return null;
  const value = object(run.properties).securityScanScope;
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) invalid("Invalid SARIF scan scope.");
  return value;
}

function sarifVersion(driver: Row): string | null {
  const value = driver.semanticVersion;
  if (value === undefined) return null;
  if (typeof value !== "string" || value.length > 100 ||
    !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(value)) {
    invalid("Invalid SARIF tool version.");
  }
  return value;
}

function sarifRuleCoverage(rules: Row[]): string {
  const covered = rules.map(rule => {
    const configuration = rule.defaultConfiguration === undefined ? {} : object(rule.defaultConfiguration);
    const properties = rule.properties === undefined ? {} : object(rule.properties);
    const level = configuration.level;
    const score = properties["security-severity"];
    if (level !== undefined && level !== "error" && level !== "warning" && level !== "note" && level !== "none") {
      invalid("Invalid SARIF rule configuration.");
    }
    return [identifier(rule.id), level ?? null, score === undefined ? null : sarifScore(score)] as const;
  });
  covered.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return JSON.stringify(covered);
}

function sarifFindings(report: Row, coverage: Set<string>, identify?: Fingerprint): Finding[] {
  const runs = array(report.runs, 100);
  if (report.version !== "2.1.0" || !runs.length || report.error !== undefined) invalid("Provide a complete SARIF 2.1.0 report.");
  const findings = new Map<string, Finding>();
  let entries = 0;
  for (const raw of runs) {
    const run = object(raw);
    if (run.externalPropertyFileReferences !== undefined) invalid("External SARIF files are not supported.");
    checkInvocations(run.invocations);
    const driver = object(object(run.tool).driver);
    const tool = identifier(driver.name);
    const rules = driver.rules === undefined ? [] : array(driver.rules).map(object);
    const lookup = new Map(rules.map(rule => [identifier(rule.id), rule]));
    if (lookup.size !== rules.length) invalid("Duplicate SARIF driver rule.");
    const runIdentity = createHash("sha256")
      .update(JSON.stringify([tool, sarifVersion(driver), sarifScope(run), sarifRuleCoverage(rules)]))
      .digest("hex");
    coverage.add(runIdentity);
    const results = array(run.results);
    entries += results.length + rules.length;
    if (entries > maxEntries) invalid("Too many SARIF results or rules.");
    for (const entry of results) {
      const result = object(entry);
      const { id, descriptor } = resolveRule(result, rules, lookup);
      const severity = sarifSeverity(result, descriptor);
      if (!severity) continue;
      const location = sarifLocation(result);
      const identity = location
        ? ["sarif-result-v2", runIdentity, tool, id, location.uri, String(location.line ?? ""), String(location.column ?? "")]
        : ["sarif-result-v2", runIdentity, tool, id];
      const key = JSON.stringify(identity.slice(1));
      const existing = findings.get(key);
      if (!existing) findings.set(key, {
        id: label("sarif", id, findings.size + 1), severity,
        ...(identify && { fingerprint: identify(...identity) }),
      });
      else if (severities.indexOf(severity) < severities.indexOf(existing.severity)) existing.severity = severity;
    }
  }
  return [...findings.values()];
}

export function parseSecurityReport(format: SecurityReportFormat, raw: unknown, identify?: Fingerprint): SecurityReportSummary {
  let rows: Finding[];
  let coverageKey: string | undefined;
  let hostCount: number | undefined;
  if (format === "nessus") {
    const { hosts, plugins } = readNessusReport(raw, maxEntries);
    hostCount = hosts.size;
    coverageKey = identify?.("coverage-v1", format, ...[...hosts].sort());
    // Keep assignments separate if the scope of a named assessment changes.
    rows = plugins.map(({ pluginId, severity, affectedHosts, cves, cvesTruncated }) => ({
      id: "Plugin " + pluginId, severity, affectedHosts,
      ...(cves && { cves }), ...(cvesTruncated && { cvesTruncated }),
      ...(identify && coverageKey && { fingerprint: identify(format, coverageKey, pluginId) }),
    }));
  } else {
  const report = reportObject(raw);
    const sarifCoverage = new Set<string>();
    rows = format === "npm-audit" ? npmFindings(report, identify)
      : format === "sarif" ? sarifFindings(report, sarifCoverage, identify) : invalid();
    coverageKey = format === "sarif"
      ? identify?.("coverage-v2", format, ...[...sarifCoverage].sort())
      : identify?.("coverage-v1", format);
  }
  const counts = emptyCounts();
  for (const { severity } of rows) counts[severity]++;
  rows.sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity));
  return {
    format, total: rows.length, counts, findings: rows.slice(0, displayLimit), truncated: rows.length > displayLimit,
    ...(coverageKey && { coverageKey }), ...(hostCount !== undefined && { hostCount }),
  };
}
