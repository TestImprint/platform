import { createHash, createHmac } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { parseSecuritySbom, type SbomSummary } from "../lib/security-sbom";
import { getAuthSecret } from "./config";
import { prisma } from "./db";
import { createLabRecord } from "./lab-records";
import { decryptSecret, encryptSecret } from "./secret-crypto";

const KIND = "security-sbom";
const OSV_ENDPOINT = "https://api.osv.dev/v1/query";
const SOURCE = "OSV" as const;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 6_000;
const CACHE_SUCCESS_MS = 15 * 60_000;
const CACHE_FAILURE_MS = 60_000;
const CACHE_LIMIT = 256;
const WINDOW_MS = 30_000;
const WORKSPACE_REQUEST_LIMIT = 8;
const GLOBAL_REQUEST_LIMIT = 40;
const MAX_ADVISORIES = 30;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9._-]{2,99}$/;
const RECORD_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PURL = /^pkg:npm\/(?:%40[a-z0-9][a-z0-9._~-]{0,127}\/)?[a-z0-9][a-z0-9._~-]{0,127}@(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

type StoredCoordinate = { index: number; purl: string; name: string; version: string };
type StoredData = SbomSummary & { commitSha: string | null; encryptedCoordinates: string };
type SbomRow = { id: string; workspaceId: string; name: string; status: string; createdAt: Date; data: string };
export type SbomAdvisoryResult = {
  source: typeof SOURCE;
  status: "available" | "partial" | "unavailable" | "unsupported" | "rate_limited";
  index: number;
  advisories: Array<{ id: string; url: string }>;
  fetchedAt?: string;
  message?: string;
  retryAfterSeconds?: number;
};

type Cached = { until: number; value: Omit<SbomAdvisoryResult, "index"> };
const cache = new Map<string, Cached>();
const inFlight = new Map<string, Promise<Omit<SbomAdvisoryResult, "index">>>();
const workspaceRequests = new Map<string, number[]>();
let globalRequests: number[] = [];

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

// encryptSecret authenticates both the coordinates and this digest. Keep that
// binding independent of session key rotation. Only legacy envelopes used a MAC.
function inventoryDigest(workspaceId: string, data: SbomSummary, version: 1 | 2): string {
  const digest = version === 1 ? createHmac("sha256", getAuthSecret()) : createHash("sha256");
  return digest.update(JSON.stringify(["security-sbom-coordinates-v" + version,
    workspaceId, data.format, data.specVersion, data.total, data.npmEligible,
    data.ecosystems, data.components])).digest("hex");
}

function summary(row: SbomRow): StoredData {
  let data: Record<string, unknown> | null;
  try { data = object(JSON.parse(row.data)); } catch { data = null; }
  if (!data || row.status !== "reported" || data.format !== "cyclonedx-json" ||
      (data.specVersion !== "1.6" && data.specVersion !== "1.7") ||
      !Number.isSafeInteger(data.total) || (data.total as number) < 0 || (data.total as number) > 2_000 ||
      !Number.isSafeInteger(data.npmEligible) || (data.npmEligible as number) < 0 ||
      (data.npmEligible as number) > (data.total as number) || !Array.isArray(data.components) ||
      data.components.length !== data.total || !object(data.ecosystems) ||
      typeof data.encryptedCoordinates !== "string" ||
      (data.commitSha !== null && (typeof data.commitSha !== "string" || !/^[a-f0-9]{7,64}$/.test(data.commitSha)))) {
    throw new HTTPException(503, { message: "SBOM inventory is unavailable." });
  }
  const ecosystems = object(data.ecosystems)!;
  const components = data.components as unknown[];
  const counted = new Map<string, number>();
  let eligible = 0;
  for (const [index, raw] of components.entries()) {
    const component = object(raw);
    if (!component || component.index !== index || component.id !== `Component ${index + 1}` ||
        typeof component.ecosystem !== "string" || !/^[a-z][a-z0-9.+-]{0,31}$/.test(component.ecosystem) ||
        typeof component.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(component.fingerprint) ||
        typeof component.advisoryAvailable !== "boolean") {
      throw new HTTPException(503, { message: "SBOM inventory is unavailable." });
    }
    counted.set(component.ecosystem, (counted.get(component.ecosystem) ?? 0) + 1);
    if (component.advisoryAvailable) eligible++;
  }
  if (eligible !== data.npmEligible || Object.keys(ecosystems).length !== counted.size ||
      Object.entries(ecosystems).some(([kind, count]) => counted.get(kind) !== count)) {
    throw new HTTPException(503, { message: "SBOM inventory is unavailable." });
  }
  return data as unknown as StoredData;
}

function publicRecord(row: SbomRow, includeComponents: boolean) {
  const data = summary(row);
  const ecosystems = Object.fromEntries(Object.entries(data.ecosystems).map(([kind, count]) => [kind, count]));
  const components = data.components.map(({ index, id, ecosystem, fingerprint, advisoryAvailable }) =>
    ({ index, id, ecosystem, fingerprint, advisoryAvailable }));
  return { id: row.id, name: row.name, status: "reported" as const,
    createdAt: row.createdAt.toISOString(), commitSha: data.commitSha,
    format: data.format, specVersion: data.specVersion, total: data.total,
    npmEligible: data.npmEligible, ecosystems,
    ...(includeComponents ? { components } : {}) };
}

export async function listSecuritySboms(workspaceId: string) {
  const rows = await prisma.labRecord.findMany({ where: { workspaceId, kind: KIND },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 20,
    select: { id: true, workspaceId: true, name: true, status: true, createdAt: true, data: true } });
  return { sboms: rows.map(row => publicRecord(row, false)) };
}

export async function getSecuritySbom(workspaceId: string, id: string) {
  if (!RECORD_ID.test(id)) throw new HTTPException(400, { message: "Invalid SBOM reference." });
  const row = await prisma.labRecord.findFirst({ where: { workspaceId, id, kind: KIND },
    select: { id: true, workspaceId: true, name: true, status: true, createdAt: true, data: true } });
  if (!row) throw new HTTPException(404, { message: "SBOM inventory not found." });
  return publicRecord(row, true);
}

export async function importSecuritySbom(workspaceId: string, actorId: string, input: {
  name: string; commitSha?: string; report: unknown;
}) {
  let parsed: ReturnType<typeof parseSecuritySbom>;
  try {
    const key = createHmac("sha256", getAuthSecret()).update("security-sboms/v1/" + workspaceId).digest();
    const identify = (...parts: string[]) => createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
    parsed = parseSecuritySbom(input.report, identify);
  } catch {
    throw new HTTPException(400, { message: "Expected a complete CycloneDX 1.6 or 1.7 JSON SBOM of at most 4 MiB and 2,000 components." });
  }
  const encryptedCoordinates = encryptSecret(JSON.stringify({ workspaceId, digestVersion: 2,
    inventoryDigest: inventoryDigest(workspaceId, parsed.summary, 2), coordinates: parsed.coordinates }));
  const row = await createLabRecord({ workspaceId, createdById: actorId, kind: KIND,
    name: input.name, status: "reported", data: { ...parsed.summary,
      commitSha: input.commitSha?.toLowerCase() ?? null, encryptedCoordinates } });
  return publicRecord(row, true);
}

function unavailable(status: SbomAdvisoryResult["status"], message: string): Omit<SbomAdvisoryResult, "index"> {
  return { source: SOURCE, status, advisories: [], message };
}

async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw new Error("OSV response limit exceeded.");
  if (!response.body) throw new Error("OSV response was empty.");
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error("OSV response limit exceeded.");
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function allowRequest(workspaceId: string): number | null {
  const now = Date.now();
  const prior = (workspaceRequests.get(workspaceId) ?? []).filter(time => time > now - WINDOW_MS);
  globalRequests = globalRequests.filter(time => time > now - WINDOW_MS);
  if (prior.length >= WORKSPACE_REQUEST_LIMIT || globalRequests.length >= GLOBAL_REQUEST_LIMIT) {
    const retryAt = Math.max(
      prior.length >= WORKSPACE_REQUEST_LIMIT ? prior[0] + WINDOW_MS : now,
      globalRequests.length >= GLOBAL_REQUEST_LIMIT ? globalRequests[0] + WINDOW_MS : now,
    );
    return Math.max(1, Math.ceil((retryAt - now) / 1000));
  }
  prior.push(now);
  globalRequests.push(now);
  workspaceRequests.set(workspaceId, prior);
  if (workspaceRequests.size > 256) workspaceRequests.delete(workspaceRequests.keys().next().value!);
  return null;
}

async function queryOsv(workspaceId: string, purl: string): Promise<Omit<SbomAdvisoryResult, "index">> {
  const retry = allowRequest(workspaceId);
  if (retry !== null) return { ...unavailable("rate_limited", "OSV lookup limit reached. Try again shortly."),
    retryAfterSeconds: retry };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  timer.unref();
  try {
    const response = await fetch(OSV_ENDPOINT, { method: "POST", redirect: "error", signal: controller.signal,
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ package: { purl } }) });
    if (response.status === 429) return unavailable("rate_limited", "OSV is rate limiting lookups. Try again later.");
    if (!response.ok) return unavailable("unavailable", "OSV advisory data is temporarily unavailable.");
    const mediaType = response.headers.get("content-type");
    if (mediaType && !/\bjson\b/i.test(mediaType)) throw new Error("Unexpected OSV media type.");
    const body = object(await boundedJson(response, controller.signal));
    // OSV uses {} for no matches. Other envelopes (including HTTP 200 errors)
    // cannot establish that the package has no known advisories.
    if (!body || Object.keys(body).some(key => key !== "vulns" && key !== "next_page_token") ||
        (body.vulns !== undefined && (!Array.isArray(body.vulns) || body.vulns.length > 1_000)) ||
        (body.next_page_token !== undefined && (typeof body.next_page_token !== "string" || body.next_page_token.length > 4_096))) {
      throw new Error("Unexpected OSV response.");
    }
    const found = new Set<string>();
    for (const raw of body.vulns ?? []) {
      const item = object(raw);
      if (!item || typeof item.id !== "string" || !IDENTIFIER.test(item.id)) throw new Error("Unexpected OSV advisory.");
      found.add(item.id);
    }
    const ids = [...found].sort();
    const partial = !!body.next_page_token || ids.length > MAX_ADVISORIES;
    return { source: SOURCE, status: partial ? "partial" : "available",
      advisories: ids.slice(0, MAX_ADVISORIES).map(id => ({ id, url: "https://osv.dev/vulnerability/" + encodeURIComponent(id) })),
      fetchedAt: new Date().toISOString(),
      ...(partial ? { message: "OSV returned more advisories than this lookup displays." }
        : ids.length ? {} : { message: "OSV returned no known advisories for this exact package version at lookup time." }) };
  } catch {
    return unavailable("unavailable", "OSV advisory data is temporarily unavailable.");
  } finally { clearTimeout(timer); }
}

async function cachedOsv(workspaceId: string, purl: string): Promise<Omit<SbomAdvisoryResult, "index">> {
  const cacheKey = createHmac("sha256", getAuthSecret()).update(JSON.stringify([workspaceId, purl])).digest("hex");
  const existing = cache.get(cacheKey);
  if (existing && existing.until > Date.now()) return existing.value;
  if (existing) cache.delete(cacheKey);
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;
  const request = queryOsv(workspaceId, purl);
  inFlight.set(cacheKey, request);
  try {
    const value = await request;
    // Local throttles have no provider response to cache. Recalculate the
    // remaining delay from the live request window on every retry.
    if (value.status === "rate_limited" && value.retryAfterSeconds !== undefined) return value;
    cache.set(cacheKey, { value, until: Date.now() + (value.status === "available" ? CACHE_SUCCESS_MS : CACHE_FAILURE_MS) });
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    return value;
  } finally { inFlight.delete(cacheKey); }
}

async function componentFor(workspaceId: string, id: string, index: number) {
  if (!RECORD_ID.test(id) || !Number.isSafeInteger(index) || index < 0 || index >= 2_000) {
    throw new HTTPException(400, { message: "Invalid SBOM component reference." });
  }
  const row = await prisma.labRecord.findFirst({ where: { workspaceId, id, kind: KIND },
    select: { id: true, workspaceId: true, name: true, status: true, createdAt: true, data: true } });
  if (!row) throw new HTTPException(404, { message: "SBOM inventory not found." });
  const data = summary(row);
  const component = object(data.components[index]);
  if (!component || component.index !== index) throw new HTTPException(404, { message: "SBOM component not found." });
  if (component.advisoryAvailable !== true) return { coordinate: null, index };
  let encrypted: Record<string, unknown> | null = null;
  try { encrypted = object(JSON.parse(decryptSecret(data.encryptedCoordinates))); } catch { /* unavailable */ }
  const version = encrypted?.digestVersion === undefined ? 1 : encrypted.digestVersion;
  if (!encrypted || encrypted.workspaceId !== workspaceId ||
      (version !== 1 && version !== 2) || encrypted.inventoryDigest !== inventoryDigest(workspaceId, data, version) ||
      !Array.isArray(encrypted.coordinates) ||
      encrypted.coordinates.length !== data.npmEligible) {
    throw new HTTPException(503, { message: "SBOM advisory lookup is unavailable." });
  }
  const eligibleIndices = data.components.filter(item => item.advisoryAvailable).map(item => item.index);
  const coordinates: StoredCoordinate[] = [];
  for (const [position, raw] of encrypted.coordinates.entries()) {
    const coordinate = object(raw);
    if (!coordinate || coordinate.index !== eligibleIndices[position] ||
        typeof coordinate.purl !== "string" || coordinate.purl.length > 512 || !PURL.test(coordinate.purl) ||
        typeof coordinate.name !== "string" || typeof coordinate.version !== "string") {
      throw new HTTPException(503, { message: "SBOM advisory lookup is unavailable." });
    }
    const at = coordinate.purl.lastIndexOf("@");
    const path = coordinate.purl.slice("pkg:npm/".length, at);
    const name = path.startsWith("%40") ? "@" + path.slice(3) : path;
    if (coordinate.name !== name || coordinate.version !== coordinate.purl.slice(at + 1)) {
      throw new HTTPException(503, { message: "SBOM advisory lookup is unavailable." });
    }
    coordinates.push(coordinate as StoredCoordinate);
  }
  const coordinate = coordinates.find(value => value.index === index);
  if (!coordinate) throw new HTTPException(503, { message: "SBOM advisory lookup is unavailable." });
  return { coordinate, index };
}

export async function getSbomComponentIdentity(workspaceId: string, id: string, index: number) {
  const item = await componentFor(workspaceId, id, index);
  if (!item.coordinate) return { status: "unsupported" as const, index };
  return { status: "available" as const, index,
    name: item.coordinate.name, version: item.coordinate.version };
}

export async function getSbomAdvisories(workspaceId: string, id: string, index: number): Promise<SbomAdvisoryResult> {
  const item = await componentFor(workspaceId, id, index);
  if (!item.coordinate) return { source: SOURCE, status: "unsupported", index,
    advisories: [], message: "This component has no exact supported npm package and version for OSV lookup." };
  const result = await cachedOsv(workspaceId, item.coordinate.purl);
  return { ...result, index };
}
