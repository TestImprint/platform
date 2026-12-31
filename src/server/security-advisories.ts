import { HTTPException } from "hono/http-exception";
import { prisma } from "./db";

const SOURCE = "NVD CVE API 2.0" as const;
const NVD_ENDPOINT = "https://services.nvd.nist.gov/rest/json/cves/2.0";
const MAX_CVES = 30;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 6_000;
const CACHE_TTL_MS = 15 * 60_000;
const FAILURE_TTL_MS = 60_000;
const CACHE_LIMIT = 64;
const WINDOW_MS = 30_000;
const CVE_ID = /^CVE-\d{4}-\d{4,55}$/;

type Cvss = {
  version: "4.0" | "3.1" | "3.0" | "2.0";
  baseScore: number;
  baseSeverity?: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "NONE";
  source: "NVD" | "NVD-listed source";
};
type Kev = {
  status: "listed" | "not_listed_in_nvd";
  dateAdded?: string;
  dueDate?: string;
  reference?: { source: "CISA KEV"; url: string };
};
export type SecurityAdvisory = {
  id: string;
  status: "found" | "not_found";
  reference: { source: "NVD"; url: string };
  published?: string;
  lastModified?: string;
  vulnStatus?: string;
  cvss?: Cvss;
  kev?: Kev;
};
export type SecurityAdvisoryResult = {
  status: "available" | "unavailable" | "rate_limited" | "no_cves";
  source: typeof SOURCE;
  cves: string[];
  cvesTruncated: boolean;
  advisories: SecurityAdvisory[];
  fetchedAt?: string;
  message?: string;
  retryAfterSeconds?: number;
};

type CacheEntry = { until: number; result: SecurityAdvisoryResult };
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<SecurityAdvisoryResult>>();
let recentRequests: { workspaceId: string; time: number }[] = [];

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function isoDate(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 40 ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)?$/.test(value)) return;
  const time = Date.parse(/[Z+-]\d\d:\d\d$/.test(value) || value.endsWith("Z") ? value : value + "Z");
  if (!Number.isFinite(time)) return;
  try { return new Date(time).toISOString(); } catch { return; }
}

function catalogDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return;
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : undefined;
}

function cvss(metrics: unknown): Cvss | undefined {
  const groups = object(metrics);
  if (!groups) return;
  const versions = [
    ["cvssMetricV40", "4.0"], ["cvssMetricV31", "3.1"],
    ["cvssMetricV30", "3.0"], ["cvssMetricV2", "2.0"],
  ] as const;
  for (const [key, version] of versions) {
    const entries = groups[key];
    if (!Array.isArray(entries) || entries.length > 20) continue;
    const ranked = [...entries].sort((a, b) => {
      const priority = (value: unknown) => {
        const row = object(value);
        return row?.source === "nvd@nist.gov" ? 0 : row?.type === "Primary" ? 1 : 2;
      };
      return priority(a) - priority(b);
    });
    for (const raw of ranked) {
      const entry = object(raw);
      const data = object(entry?.cvssData);
      const score = data?.baseScore;
      if (!entry || !data || typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 10) continue;
      const rawSeverity = version === "2.0" ? entry.baseSeverity : data.baseSeverity;
      const severity = typeof rawSeverity === "string" &&
        ["CRITICAL", "HIGH", "MEDIUM", "LOW", "NONE"].includes(rawSeverity)
        ? rawSeverity as Cvss["baseSeverity"] : undefined;
      return { version, baseScore: score, ...(severity ? { baseSeverity: severity } : {}),
        source: entry.source === "nvd@nist.gov" ? "NVD" : "NVD-listed source" };
    }
  }
}

function projectAdvisory(raw: unknown, requested: Set<string>): SecurityAdvisory | null {
  const row = object(raw);
  const cve = object(row?.cve);
  if (!cve || typeof cve.id !== "string" || !requested.has(cve.id)) return null;
  const id = cve.id;
  const added = catalogDate(cve.cisaExploitAdd);
  const due = catalogDate(cve.cisaActionDue);
  if (cve.cisaExploitAdd !== undefined && !added) return null;
  const status = typeof cve.vulnStatus === "string" && /^[A-Za-z][A-Za-z -]{0,39}$/.test(cve.vulnStatus)
    ? cve.vulnStatus : undefined;
  const score = cvss(cve.metrics);
  const published = isoDate(cve.published);
  const lastModified = isoDate(cve.lastModified);
  return {
    id, status: "found", reference: { source: "NVD", url: `https://nvd.nist.gov/vuln/detail/${id}` },
    ...(published ? { published } : {}),
    ...(lastModified ? { lastModified } : {}),
    ...(status ? { vulnStatus: status } : {}),
    ...(score ? { cvss: score } : {}),
    kev: added ? {
      status: "listed", dateAdded: added, ...(due ? { dueDate: due } : {}),
      reference: { source: "CISA KEV", url: "https://www.cisa.gov/known-exploited-vulnerabilities-catalog" },
    } : { status: "not_listed_in_nvd" },
  };
}

async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) throw new Error("NVD response exceeded its size limit.");
  if (!response.body) throw new Error("NVD returned an empty response.");
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error("NVD response exceeded its size limit.");
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function unavailable(cves: string[], message: string, status: SecurityAdvisoryResult["status"] = "unavailable"):
  SecurityAdvisoryResult {
  return { status, source: SOURCE, cves, cvesTruncated: false, advisories: [], message };
}

// Reserve at most half the active process budget for any one workspace.
// One bounded window avoids retaining idle workspaces in separate buckets.
function reserveRequest(workspaceId: string, globalLimit: number): number | undefined {
  const now = Date.now();
  const workspaceLimit = globalLimit / 2;
  recentRequests = recentRequests.filter(request => request.time > now - WINDOW_MS);
  const local = recentRequests.filter(request => request.workspaceId === workspaceId);
  // Count backwards in case the configured limit dropped during this window.
  const blockedAt = Math.max(recentRequests.at(-globalLimit)?.time ?? -Infinity, local.at(-workspaceLimit)?.time ?? -Infinity);
  if (blockedAt > now - WINDOW_MS) return Math.ceil((blockedAt + WINDOW_MS - now) / 1000);
  recentRequests.push({ workspaceId, time: now });
}

async function queryNvd(cves: string[], validApiKey?: string): Promise<SecurityAdvisoryResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  timer.unref();
  try {
    const url = new URL(NVD_ENDPOINT);
    url.searchParams.set("cveIds", cves.join(","));
    const headers: Record<string, string> = { Accept: "application/json" };
    if (validApiKey) headers.apiKey = validApiKey;
    const response = await fetch(url, { method: "GET", redirect: "error", headers, signal: controller.signal });
    if (response.status === 429) return unavailable(cves, "NVD is rate limiting advisory lookups. Try again later.", "rate_limited");
    if (!response.ok) return unavailable(cves, "NVD advisory data is temporarily unavailable.");
    const mediaType = response.headers.get("content-type");
    if (mediaType && !/\bjson\b/i.test(mediaType)) throw new Error("NVD returned an unexpected response format.");
    const body = object(await boundedJson(response, controller.signal));
    if (!body || body.format !== "NVD_CVE" || body.version !== "2.0" ||
      !Array.isArray(body.vulnerabilities) || body.vulnerabilities.length > MAX_CVES ||
      !Number.isInteger(body.totalResults) || body.totalResults !== body.vulnerabilities.length) {
      throw new Error("NVD returned an unexpected response shape.");
    }
    const requested = new Set(cves);
    const found = new Map<string, SecurityAdvisory>();
    for (const raw of body.vulnerabilities) {
      const advisory = projectAdvisory(raw, requested);
      if (!advisory || found.has(advisory.id)) throw new Error("NVD returned an unexpected CVE identifier.");
      found.set(advisory.id, advisory);
    }
    const advisories = cves.map(id => found.get(id) ?? {
      id, status: "not_found" as const, reference: { source: "NVD" as const,
        url: `https://nvd.nist.gov/vuln/detail/${id}` },
    });
    return { status: "available", source: SOURCE, cves, cvesTruncated: false, advisories,
      fetchedAt: new Date().toISOString() };
  } catch {
    return unavailable(cves, "NVD advisory data is temporarily unavailable.");
  } finally {
    clearTimeout(timer);
  }
}

async function cachedNvd(workspaceId: string, cves: string[]): Promise<SecurityAdvisoryResult> {
  const key = cves.join(",");
  const cached = cache.get(key);
  if (cached && cached.until > Date.now()) return cached.result;
  if (cached) cache.delete(key);
  const pending = inFlight.get(key);
  if (pending) return pending;
  // A local denial must never enter the shared cache or in-flight map.
  const apiKey = process.env.NVD_API_KEY;
  const validApiKey = apiKey && apiKey.length <= 256 && !/[\r\n]/.test(apiKey) ? apiKey : undefined;
  const retryAfterSeconds = reserveRequest(workspaceId, validApiKey ? 40 : 4);
  if (retryAfterSeconds !== undefined) return {
    ...unavailable(cves, "NVD request limit reached. Try again shortly.", "rate_limited"), retryAfterSeconds,
  };
  const request = queryNvd(cves, validApiKey);
  inFlight.set(key, request);
  try {
    const result = await request;
    const ttl = result.status === "available" ? CACHE_TTL_MS
      : result.status === "rate_limited" ? 10_000
      : FAILURE_TTL_MS;
    cache.set(key, { until: Date.now() + ttl, result });
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    return result;
  } finally {
    inFlight.delete(key);
  }
}

/** Only CVE IDs retained in a workspace's Nessus summary may leave the server. */
export async function getSecurityAdvisories(workspaceId: string, reportId: string,
  indexText: string): Promise<SecurityAdvisoryResult> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(reportId) || !/^(?:0|[1-9]\d?)$/.test(indexText)) {
    throw new HTTPException(400, { message: "Invalid finding reference." });
  }
  const row = await prisma.labRecord.findFirst({
    where: { workspaceId, id: reportId, kind: "security-report" }, select: { data: true },
  });
  if (!row) throw new HTTPException(404, { message: "Security report not found." });
  let summary: Record<string, unknown> | null = null;
  try { summary = object(JSON.parse(row.data)); } catch { /* Invalid stored summary. */ }
  if (!summary || summary.format !== "nessus" || !Array.isArray(summary.findings) ||
    summary.findings.length > 100) {
    throw new HTTPException(400, { message: "Advisory lookup requires a Nessus report." });
  }
  const finding = object(summary.findings[Number(indexText)]);
  if (!finding) throw new HTTPException(404, { message: "Finding not found." });
  const rawCves = finding.cves;
  if (rawCves === undefined) return { status: "no_cves", source: SOURCE, cves: [],
    cvesTruncated: finding.cvesTruncated === true, advisories: [],
    message: "This finding has no exact CVE IDs to look up." };
  if (!Array.isArray(rawCves) || rawCves.length > MAX_CVES ||
    rawCves.some(value => typeof value !== "string" || !CVE_ID.test(value))) {
    throw new HTTPException(400, { message: "Finding CVE references are invalid." });
  }
  const cves = [...new Set(rawCves)].sort();
  if (!cves.length) return { status: "no_cves", source: SOURCE, cves, cvesTruncated: false,
    advisories: [], message: "This finding has no exact CVE IDs to look up." };
  const result = await cachedNvd(workspaceId, cves);
  return { ...result, cvesTruncated: finding.cvesTruncated === true };
}
