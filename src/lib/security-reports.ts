// Summaries contain no report text, locations, URLs, tool output, versions,
// dependency trees or raw result objects.
import { createHash } from "node:crypto";
import { SARIF_PARSER_VERSION, SARIF_SCOPE_VERSION, type SecurityReportFormat } from "./security-formats";
import type { HAR_SCOPE_VERSION, RESPONSE_SCOPE_VERSION } from "./security-policy";
import { readNessusReport } from "./nessus-report";
export type { SecurityReportFormat } from "./security-formats";
const severities = ["critical", "high", "moderate", "low", "info"] as const;
type Severity = typeof severities[number];
type Finding = {
  id: string; severity: Severity; fingerprint?: string; affectedHosts?: number; failedResponses?: number;
  cves?: string[]; cvesTruncated?: boolean;
  occurrence?: string; sourceRun?: number; sourceResult?: number;
};
type Fingerprint = (...parts: string[]) => string;
export type SecurityReportSummary = {
  format: SecurityReportFormat;
  sarifParserVersion?: typeof SARIF_PARSER_VERSION;
  sarifScopeVersion?: typeof SARIF_SCOPE_VERSION;
  runScopeVersion?: typeof RESPONSE_SCOPE_VERSION;
  harScopeVersion?: typeof HAR_SCOPE_VERSION;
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

function ruleConfiguration(value: unknown) {
  const { level, enabled } = object(value);
  if (level !== undefined && level !== "error" && level !== "warning" && level !== "note" && level !== "none") {
    invalid("Invalid SARIF rule configuration.");
  }
  if (enabled !== undefined && typeof enabled !== "boolean") invalid("Invalid SARIF rule enablement.");
  return { level, enabled };
}

type RuleOverrides = Map<string, ReturnType<typeof ruleConfiguration>>;

function readInvocations(value: unknown, rules: Row[], byId: Map<string, Row>) {
  if (value === undefined) return [];
  return array(value, 1000).map(raw => {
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
    const overrides: RuleOverrides = new Map();
    if (invocation.ruleConfigurationOverrides !== undefined) {
      for (const item of array(invocation.ruleConfigurationOverrides)) {
        const override = object(item);
        const { id } = resolveRule({ rule: override.descriptor }, rules, byId);
        if (overrides.has(id)) invalid("Duplicate SARIF rule override.");
        overrides.set(id, ruleConfiguration(override.configuration));
      }
    }
    return overrides;
  });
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

function sarifSeverity(result: Row, id: string, rule: Row | undefined,
  invocations: RuleOverrides[], overriddenLevels: Set<string>): Severity | null {
  // SARIF §§3.48.6 and 3.27.10 associate a result with the sole invocation
  // implicitly. Never guess which override produced an ambiguous severity.
  const provenance = result.provenance === undefined ? {} : object(result.provenance);
  const index = provenance.invocationIndex === undefined
    ? (invocations.length === 1 ? 0 : -1) : provenance.invocationIndex;
  if (typeof index !== "number" || !Number.isInteger(index) || index < -1 || index >= invocations.length) {
    invalid("Invalid SARIF invocation reference.");
  }
  const kind = result.kind === undefined ? "fail" : result.kind;
  if (kind !== "fail") {
    if (result.level !== undefined && result.level !== "none") invalid();
    if (kind === "pass" || kind === "notApplicable") return null;
    if (kind === "informational") return "info";
    invalid("SARIF contains a result that requires review or could not be assessed.");
  }
  const defaultLevel = rule?.defaultConfiguration === undefined ? undefined : object(rule.defaultConfiguration).level;
  const level = result.level === undefined
    ? invocations[index]?.get(id)?.level ?? defaultLevel ?? "warning" : result.level;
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
  if (index === -1 && result.level === undefined && overriddenLevels.has(id)) {
    invalid("Missing SARIF invocation for an overridden level.");
  }
  return level === "error" ? "high" : level === "warning" ? "moderate" : "low";
}

type SarifLocation = { uri: string; base: string; line?: number; column?: number };

function sarifArtifact(artifact: Row, artifacts: unknown[]) {
  let { uri, uriBaseId } = artifact;
  if (artifact.index !== undefined) {
    const index = artifact.index;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= artifacts.length) {
      invalid("Invalid SARIF artifact index.");
    }
    const entry = object(artifacts[index]);
    const location = object(entry.location);
    // Indices are local to a run. Use the referenced artifact's stable base
    // and path, and reject unsupported nested or contradictory references.
    if ((entry.parentIndex !== undefined && entry.parentIndex !== -1) ||
        (location.index !== undefined && location.index !== index) ||
        (uri !== undefined && uri !== location.uri) ||
        (uriBaseId !== undefined && uriBaseId !== location.uriBaseId)) {
      invalid("Unsupported SARIF artifact reference.");
    }
    uri = location.uri;
    uriBaseId = location.uriBaseId;
  }
  if (typeof uri !== "string" || !uri.trim() || uri.length > 2_048) invalid("Invalid SARIF location.");
  return { uri, base: uriBaseId === undefined ? "" : identifier(uriBaseId) };
}

function sarifLocation(result: Row, artifacts: unknown[]): SarifLocation | null {
  if (result.locations === undefined) return null;
  for (const raw of array(result.locations, 100)) {
    const location = object(raw);
    if (location.physicalLocation === undefined) continue;
    const physical = object(location.physicalLocation);
    if (physical.artifactLocation === undefined) continue;
    const artifact = sarifArtifact(object(physical.artifactLocation), artifacts);
    const region = physical.region === undefined ? {} : object(physical.region);
    const line = region.startLine;
    const column = region.startColumn;
    if (line !== undefined && (!Number.isSafeInteger(line) || (line as number) < 1) ||
      column !== undefined && (!Number.isSafeInteger(column) || (column as number) < 1)) invalid("Invalid SARIF location.");
    return { ...artifact, ...(line !== undefined && { line: line as number }),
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

function sarifRuleCoverage(rules: Row[], invocations: RuleOverrides[]) {
  const covered = rules.map(rule => {
    const { enabled, level } = ruleConfiguration(rule.defaultConfiguration === undefined ? {} : rule.defaultConfiguration);
    const properties = rule.properties === undefined ? {} : object(rule.properties);
    const score = properties["security-severity"];
    return [identifier(rule.id), enabled ?? true, level ?? "warning", score === undefined ? null : sarifScore(score)] as const;
  });
  // Record sparse overrides in invocation order. Expanding every rule for
  // every invocation could create millions of entries from a small report.
  const byRule = (a: readonly [string, ...unknown[]], b: readonly [string, ...unknown[]]) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  return [covered.sort(byRule), invocations.map(overrides => [...overrides].sort(byRule))];
}

// SARIF §3.17.3 identifies the category by everything before the final
// slash. A different build in that category should still be comparable.
function sarifJob(run: Row) {
  const details = run.automationDetails === undefined ? {} : object(run.automationDetails);
  const id = details.id === undefined ? "" : details.id;
  if (typeof id !== "string") invalid("Invalid SARIF automation ID.");
  const correlation = details.correlationGuid === undefined ? null : identifier(details.correlationGuid).toLowerCase();
  // A standalone ID without a correlation GUID can only match itself.
  const category = id.includes("/") ? id.slice(0, id.lastIndexOf("/") + 1) : correlation ? "" : id;
  return correlation || /[^/\s]/.test(category) ? [category, correlation] : null;
}

function sarifFindings(report: Row, identify?: Fingerprint) {
  const runs = array(report.runs, 100);
  if (report.version !== "2.1.0" || !runs.length || report.error !== undefined) invalid("Provide a complete SARIF 2.1.0 report.");
  const findings = new Map<string, Finding>();
  const jobs = new Set<string>();
  let entries = 0;
  for (const [runIndex, raw] of runs.entries()) {
    const run = object(raw);
    if (run.externalPropertyFileReferences !== undefined) invalid("External SARIF files are not supported.");
    const driver = object(object(run.tool).driver);
    const tool = identifier(driver.name);
    const rules = driver.rules === undefined ? [] : array(driver.rules).map(object);
    const lookup = new Map(rules.map(rule => [identifier(rule.id), rule]));
    if (lookup.size !== rules.length) invalid("Duplicate SARIF driver rule.");
    const invocations = readInvocations(run.invocations, rules, lookup);
    const overriddenLevels = new Set<string>();
    for (const overrides of invocations) {
      for (const [id, config] of overrides) if (config.level !== undefined) overriddenLevels.add(id);
    }
    const artifacts = run.artifacts === undefined ? [] : array(run.artifacts);
    const scope = sarifScope(run);
    const job = sarifJob(run);
    // Scope both the job set and each occurrence. Identical relative paths
    // in different jobs can refer to unrelated source trees.
    const runIdentity = createHash("sha256")
      .update(JSON.stringify([tool, sarifVersion(driver), scope, sarifRuleCoverage(rules, invocations), job]))
      .digest("hex");
    const scoped = !!(job || scope);
    if (scoped) jobs.add(runIdentity);
    const results = array(run.results);
    entries += results.length + rules.length;
    if (entries > maxEntries) invalid("Too many SARIF results or rules.");
    const hasBaseline = results.length > 0 && object(results[0]).baselineState !== undefined;
    for (const [resultIndex, entry] of results.entries()) {
      const result = object(entry);
      const state = result.baselineState;
      if ((state !== undefined) !== hasBaseline ||
          (hasBaseline && state !== "new" && state !== "unchanged" && state !== "updated" && state !== "absent")) {
        invalid("Invalid SARIF baseline state.");
      }
      const { id, descriptor } = resolveRule(result, rules, lookup);
      if (state === "absent") continue;
      const severity = sarifSeverity(result, id, descriptor, invocations, overriddenLevels);
      if (!severity) continue;
      const location = sarifLocation(result, artifacts);
      const identity = location
        ? ["sarif-result-v4", runIdentity, tool, id, location.base, location.uri, String(location.line ?? ""), String(location.column ?? "")]
        : ["sarif-result-v4", runIdentity, tool, id];
      const key = JSON.stringify(identity.slice(1));
      const existing = findings.get(key);
      if (!existing) findings.set(key, {
        id: label("sarif", id, findings.size + 1), severity,
        sourceRun: runIndex + 1, sourceResult: resultIndex + 1,
        // Without a stable job or scope, defect assignments stay report-local.
        ...(identify && scoped && { fingerprint: identify(...identity) }),
      });
      else if (severities.indexOf(severity) < severities.indexOf(existing.severity)) {
        existing.severity = severity;
        existing.sourceRun = runIndex + 1;
        existing.sourceResult = resultIndex + 1;
      }
    }
  }
  // Every run, including an empty one, must supply a distinct, stable scope.
  const coverageKey = jobs.size === runs.length ? identify?.("coverage-v5", "sarif", ...[...jobs].sort()) : undefined;
  return { rows: [...findings.values()], coverageKey };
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
  } else if (format === "sarif") {
    ({ rows, coverageKey } = sarifFindings(reportObject(raw), identify));
  } else if (format === "npm-audit") {
    rows = npmFindings(reportObject(raw), identify);
    coverageKey = identify?.("coverage-v1", format);
  } else invalid();
  const counts = emptyCounts();
  for (const { severity } of rows) counts[severity]++;
  rows.sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity));
  const findings = rows.slice(0, displayLimit);
  if (format === "sarif" && identify) {
    // Derive a separate display code. Never show a piece of the internal
    // fingerprint or rely on tool output order to identify a recurrence.
    for (const finding of findings) {
      if (finding.fingerprint) finding.occurrence = identify("sarif-occurrence-v1", finding.fingerprint).slice(0, 12);
    }
  }
  return {
    format, total: rows.length, counts, findings, truncated: rows.length > displayLimit,
    ...(format === "sarif" && { sarifParserVersion: SARIF_PARSER_VERSION }),
    ...(format === "sarif" && coverageKey && { sarifScopeVersion: SARIF_SCOPE_VERSION }),
    ...(coverageKey && { coverageKey }), ...(hostCount !== undefined && { hostCount }),
  };
}
