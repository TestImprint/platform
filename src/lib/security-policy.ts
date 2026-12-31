// Expectations on existing test responses only. Inputs never leave observe().
export const SECURITY_CHECKS = [
  { id: "https", label: "HTTPS", description: "Require HTTPS on the final response.", scope: "all" },
  { id: "nosniff", label: "Content type protection", description: "Require X-Content-Type-Options: nosniff.", scope: "all" },
  { id: "csp", label: "Content Security Policy", description: "Require a nonempty Content-Security-Policy header on documents. Report-only headers do not count.", scope: "document" },
  { id: "referrer", label: "Referrer policy", description: "Require an explicit, nonempty Referrer-Policy header on documents.", scope: "document" },
  { id: "hsts", label: "Strict transport security", description: "Require HTTPS and a Strict-Transport-Security header with a positive max-age.", scope: "all" },
  { id: "framing", label: "Frame restrictions", description: "Require CSP frame-ancestors 'none' or 'self'. If absent, require X-Frame-Options DENY or SAMEORIGIN.", scope: "document" },
  { id: "coop", label: "Opener isolation", description: "Require Cross-Origin-Opener-Policy: same-origin on documents. Report-only headers do not count.", scope: "document" },
  { id: "no-store", label: "Prevent response storage", description: "For sensitive flows, require Cache-Control: no-store without must-understand on every response.", scope: "all" },
] as const;
export type SecurityCheck = typeof SECURITY_CHECKS[number]["id"];
export type SecurityMode = "off" | "report" | "enforce";
export const DEFAULT_SECURITY_CHECKS: SecurityCheck[] = ["https", "nosniff", "csp"];
export const SECURITY_MODES = ["off", "report", "enforce"] as const;
export const VULNERABILITY_THRESHOLDS = ["report", "critical", "high", "moderate", "low"] as const;
export type VulnerabilityThreshold = typeof VULNERABILITY_THRESHOLDS[number];
// Runner v3 missed queries on redirects. Earlier HAR scopes ignored bodies.
export const RESPONSE_SCOPE_VERSION = 4;
export const HAR_SCOPE_VERSION = 4;
export type SecurityReport = {
  mode: Exclude<SecurityMode, "off">;
  status: "passed" | "failed" | "unavailable";
  documents: number;
  apiResponses: number;
  observedScope?: string;
  scopeVersion?: typeof RESPONSE_SCOPE_VERSION;
  checks: { id: SecurityCheck; passed: number; failed: number; unavailable: number }[];
};
type Policy = { securityMode?: string; securityChecks?: string | readonly string[] };
type Kind = "document" | "api";
export type SecurityCollector = {
  observe(kind: Kind, url: string, headers: Record<string, string>, request?: {
    method: string;
    stepId?: string;
    // Only true when all requests in the redirect chain were free of queries and bodies.
    comparable: boolean;
  }): void;
  unavailable(kind: Kind): void;
  report(): SecurityReport;
};

export function isSecurityCheck(id: unknown): id is SecurityCheck {
  return SECURITY_CHECKS.some(check => check.id === id);
}
export function resolveSecurityChecks(input: unknown): SecurityCheck[] {
  if (typeof input === "string") {
    try { input = JSON.parse(input); } catch { return [...DEFAULT_SECURITY_CHECKS]; }
  }
  return Array.isArray(input) && input.length && input.length <= SECURITY_CHECKS.length &&
    input.every(isSecurityCheck) && new Set(input).size === input.length ? [...input] : [...DEFAULT_SECURITY_CHECKS];
}

function documentOnly(id: SecurityCheck) {
  return SECURITY_CHECKS.find(check => check.id === id)?.scope === "document";
}

function restrictsFraming(csp: string, frameOptions: string) {
  // Each enforced policy applies independently. Within a policy the first
  // instance wins. Any enforced frame-ancestors overrides X-Frame-Options.
  let hasAncestors = false;
  for (const policy of csp.split(",")) {
    const directive = policy.split(";").map(value => value.trim())
      .find(value => /^frame-ancestors(?:\s|$)/i.test(value));
    if (!directive) continue;
    hasAncestors = true;
    if (/^frame-ancestors\s+'(?:none|self)'$/i.test(directive)) return true;
  }
  return !hasAncestors && /^(?:deny|sameorigin)$/i.test(frameOptions);
}

function forbidsStorage(cacheControl: string) {
  // Commas in quoted field lists do not introduce new cache directives.
  let start = 0, quoted = false, noStore = false;
  for (let i = 0; i <= cacheControl.length; i++) {
    const char = cacheControl[i];
    if (quoted && char === "\\") i++;
    else if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "," || i === cacheControl.length)) {
      const directive = cacheControl.slice(start, i).trim().toLowerCase();
      if (directive === "must-understand") return false; // Can override no-store.
      if (directive === "no-store") noStore = true;
      start = i + 1;
    }
  }
  return noStore && !quoted;
}

function meetsExpectation(id: SecurityCheck, https: boolean, header: (name: string) => string): boolean {
  switch (id) {
    case "https": return https;
    case "nosniff": return header("x-content-type-options").toLowerCase() === "nosniff";
    case "csp": return !!header("content-security-policy");
    case "referrer": return !!header("referrer-policy");
    case "framing": return restrictsFraming(header("content-security-policy"), header("x-frame-options"));
    case "coop": return /^same-origin(?:; *report-to="(?:[\x20-\x21\x23-\x5b\x5d-\x7e]|\\["\\])*")?$/.test(header("cross-origin-opener-policy"));
    case "no-store": return forbidsStorage(header("cache-control"));
    case "hsts": {
      const ages = header("strict-transport-security").split(";").filter(s => /^\s*max-age\s*=/i.test(s));
      return https && ages.length === 1 && /^\s*max-age\s*=\s*(?:0*[1-9]\d*|"0*[1-9]\d*")\s*$/i.test(ages[0]);
    }
  }
}

function outcome(checks: SecurityReport["checks"]): SecurityReport["status"] {
  if (checks.some(r => r.failed > 0)) return "failed";
  if (checks.some(r => r.unavailable > 0) || !checks.some(r => r.passed > 0)) return "unavailable";
  return "passed";
}

export function createSecurityCollector(policy: Policy): SecurityCollector | undefined {
  const mode = policy.securityMode;
  if (mode !== "enforce" && mode !== "report") return;
  let documents = 0, apiResponses = 0;
  const checks = resolveSecurityChecks(policy.securityChecks).map(id => ({ id, passed: 0, failed: 0, unavailable: 0 }));
  function record(kind: Kind, meets?: (id: SecurityCheck) => boolean) {
    if (kind === "document") documents++;
    else apiResponses++;
    for (const row of checks) {
      if (kind !== "document" && documentOnly(row.id)) continue;
      if (!meets) row.unavailable++;
      else if (meets(row.id)) row.passed++;
      else row.failed++;
    }
  }
  return {
    observe(kind, url, headers) {
      if (!/^https?:\/\//i.test(url)) return record(kind);
      const names = Object.keys(headers);
      const header = (key: string) => {
        const name = names.find(n => n.toLowerCase() === key);
        return name && typeof headers[name] === "string" ? headers[name].trim() : "";
      };
      record(kind, id => meetsExpectation(id, /^https:\/\//i.test(url), header));
    },
    unavailable(kind) { record(kind); },
    report() { return { mode, documents, apiResponses, checks: checks.map(r => ({ ...r })), status: outcome(checks) }; },
  };
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 10_000_000;
}

// Recompute totals and the verdict instead of trusting an uploaded status or
// copying any unsupported fields from a private connector into run evidence.
export function readSecurityReport(value: unknown): SecurityReport | null {
  if (!value || typeof value !== "object") return null;
  const { mode, documents, apiResponses, checks, observedScope, scopeVersion } = value as Partial<SecurityReport>;
  if ((mode !== "report" && mode !== "enforce") || !count(documents) || !count(apiResponses) ||
      !Array.isArray(checks) || !checks.length || checks.length > SECURITY_CHECKS.length) return null;
  const rows: SecurityReport["checks"] = [];
  for (const row of checks) {
    if (!row || !isSecurityCheck(row.id) || rows.some(item => item.id === row.id)) return null;
    const { id, passed, failed, unavailable } = row;
    if (!count(passed) || !count(failed) || !count(unavailable) ||
        passed + failed + unavailable !== documents + (documentOnly(id) ? 0 : apiResponses)) return null;
    rows.push({ id, passed, failed, unavailable });
  }
  return { mode, documents, apiResponses, checks: rows, status: outcome(rows),
    ...(scopeVersion === RESPONSE_SCOPE_VERSION && typeof observedScope === "string" &&
      /^[0-9a-f]{64}$/.test(observedScope) && { observedScope, scopeVersion }) };
}

export function securityForPolicy(policy: Policy, value: unknown): SecurityReport | undefined {
  const empty = createSecurityCollector(policy)?.report();
  if (!empty) return;
  const supplied = readSecurityReport(value);
  if (!supplied || empty.checks.length !== supplied.checks.length ||
      !empty.checks.every(row => supplied.checks.some(check => check.id === row.id))) return empty;
  return { ...supplied, mode: empty.mode };
}
