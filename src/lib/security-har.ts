import { assessmentProfiles, type AssessmentProfile } from "./security-assessment";
import { createSecurityCollector, HAR_SCOPE_VERSION } from "./security-policy";

const maxBytes = 32 * 1024 * 1024;
const token = /^[!#$%&'*+.^_\x60|~0-9A-Za-z-]+$/;
const relevant = new Set([
  "content-type", "content-security-policy", "referrer-policy", "cache-control", "x-content-type-options",
  "strict-transport-security", "x-frame-options", "cross-origin-opener-policy",
]);
const listHeaders = new Set(["content-security-policy", "referrer-policy", "cache-control"]);

function invalid(): never {
  throw new Error("Expected a HAR 1.2 export with complete request and response metadata.");
}

function object(item: unknown): Record<string, unknown> {
  if (!item || typeof item !== "object" || Array.isArray(item)) invalid();
  return item as Record<string, unknown>;
}

function readEntries(text: string): unknown[] {
  if (typeof text !== "string") invalid();
  if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) {
    throw new Error("Choose a HAR file of 32 MiB or less.");
  }
  let data: unknown;
  try { data = JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch { invalid(); } // JSON syntax errors can contain source text.
  const { version, entries } = object(object(data).log);
  if (version !== "1.2" || !Array.isArray(entries)) invalid();
  if (entries.length > 20_000) throw new Error("Choose a HAR file with at most 20,000 entries.");
  return entries;
}

function responseHeaders(raw: unknown) {
  if (!Array.isArray(raw) || raw.length > 512) invalid();
  const fields: Record<string, string> = Object.create(null);
  for (const item of raw) {
    const { name, value } = object(item);
    if (typeof name !== "string" || name.length > 256 || (!token.test(name) && name !== ":status") ||
        typeof value !== "string" || value.length > 65536 || !/^[\t\x20-\x7e\x80-\uFFFF]*$/.test(value)) invalid();
    const key = name.toLowerCase();
    if (!relevant.has(key)) continue;
    // Preserve field order for list headers. Conflicting singletons cannot
    // produce a pass by selecting the most favorable instance.
    if (key in fields) {
      if (!listHeaders.has(key)) throw new Error("The capture contains ambiguous duplicate response headers.");
      if (fields[key].length + value.length > 65536) invalid();
      fields[key] = [fields[key], value.trim()].filter(Boolean).join(", ");
    } else fields[key] = value.trim();
  }
  return fields;
}

function kindOf(resourceType: unknown, contentType: unknown) {
  if (resourceType !== undefined && typeof resourceType !== "string") invalid();
  if (contentType !== undefined && typeof contentType !== "string") invalid();
  const mime = contentType?.split(";", 1)[0].trim().toLowerCase();
  if (mime && /^(?:image\/|audio\/|video\/|font\/|(?:text|application)\/(?:javascript|css|wasm)$)/.test(mime)) return;
  switch (resourceType?.toLowerCase()) {
    case "document": return "document";
    case "xhr": case "xmlhttprequest": case "api": case "fetch": return "api";
    case undefined: case "":
      // _resourceType is a browser extension, not a required HAR 1.2 field.
      if (mime === "text/html" || mime === "application/xhtml+xml") return "document";
      if (mime && /^(?:application|text)\/(?:[^/;\s]+\+)?json$/.test(mime)) return "api";
  }
}

function newGroup() {
  const collector = (profile: AssessmentProfile) =>
    createSecurityCollector({ securityMode: "report", securityChecks: assessmentProfiles[profile].checks })!;
  return {
    web: collector("web"), api: collector("api"), sensitive: collector("sensitive"),
    documentScope: [] as string[], apiScope: [] as string[],
    hasQuery: { document: false, api: false },
  };
}

// Reduce synchronously to counts and coverage. Nothing returned from here
// references the HAR entries, bodies, cookies, header values or query strings.
function groupResponses(entries: unknown[]) {
  const groups = new Map<string, ReturnType<typeof newGroup>>();
  for (const raw of entries) {
    const entry = object(raw);
    if (entry._error || entry._failureText) continue;
    const response = object(entry.response);
    const { status } = response;
    if (response._error || response._failureText || status === 0 || status === -1) continue;
    if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) invalid();
    if (status < 200 || status >= 300 || response.redirectURL) continue;
    const { url, method, queryString } = object(entry.request);
    if (typeof url !== "string" || typeof method !== "string" || method.length > 64 || !token.test(method)) invalid();
    if (!/^https?:\/\//i.test(url)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^https?:/i.test(url)) continue;
      invalid();
    }
    let parsed: URL;
    try { parsed = new URL(url); } catch { invalid(); }
    const headers = responseHeaders(response.headers);
    const mime = headers["content-type"] || (response.content !== undefined ? object(response.content).mimeType : undefined);
    const kind = kindOf(entry._resourceType, mime);
    if (!kind) continue;
    const { origin, pathname } = parsed;
    let group = groups.get(origin);
    if (!group) {
      group = newGroup();
      groups.set(origin, group);
    }
    const scope = kind === "document" ? group.documentScope : group.apiScope;
    // Some exporters redact the URL but keep separate query metadata.
    if (parsed.search || (queryString !== undefined && (!Array.isArray(queryString) || queryString.length))) {
      group.hasQuery[kind] = true;
    }
    // Each observation contributes to the checks, including repeats. Sort a
    // copy at digest time so order and response outcomes don't affect scope.
    scope.push(JSON.stringify([kind, method, origin, pathname]));
    group.web.observe(kind, origin, headers);
    group.sensitive.observe(kind, origin, headers);
    if (kind === "api") group.api.observe(kind, origin, headers);
  }
  if (!groups.size) throw new Error("No successful HTTP page or API responses found in this capture.");
  return groups;
}

async function scopeDigest(scope: string[]) {
  if (!globalThis.crypto?.subtle) throw new Error("Open TestImprint over HTTPS or localhost to review captures.");
  const bytes = new TextEncoder().encode(scope.sort().join("\n"));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
}

export function readHarCapture(text: string) {
  const groups = groupResponses(readEntries(text));
  const origins = Array.from(groups, ([origin, group]) => {
    const { documents, apiResponses } = group.web.report();
    return { origin, documents, apiResponses };
  });
  return {
    origins,
    async assess(origin: string, profile: AssessmentProfile) {
      const group = groups.get(origin);
      if (!group || typeof profile !== "string" || !Object.hasOwn(assessmentProfiles, profile)) {
        throw new Error("Select an origin and a review profile.");
      }
      const { documents, apiResponses, checks } = group[profile].report();
      if (assessmentProfiles[profile].requiresDocument && !documents) throw new Error("Choose an origin with a page response for this profile.");
      if (profile === "api" && !apiResponses) throw new Error("Choose an origin with an API response for this profile.");
      const scope = profile === "api" ? [...group.apiScope] : [...group.apiScope, ...group.documentScope];
      const ambiguous = group.hasQuery.api || (profile !== "api" && group.hasQuery.document);
      return { profile, scopeVersion: HAR_SCOPE_VERSION, scopeKey: ambiguous ? null : await scopeDigest(scope),
        documents, apiResponses, checks };
    },
  };
}
