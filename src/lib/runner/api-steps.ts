import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import Ajv from "ajv";
import { isPublicAddress } from "../../server/outbound-http";
import type { ApiRequestDefinition, ApiStepResult, FlowStep } from "./types";
import type { SecurityCollector } from "../security-policy";
import { interpolateXmlBody, isXmlBody } from "../soap";
import { checkXmlResponse, parseApiXml, validateXmlChecks } from "./xml-checks";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const SENSITIVE_KEY = /password|passwd|secret|token|authorization|cookie|api[-_]?key|credential|signature|session|jwt|csrf|^(sig|key)$/i;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_EVIDENCE_CHARS = 32_768;
const FORBIDDEN_HEADERS = /^(host|connection|proxy-authorization|proxy-connection|trailer|upgrade|transfer-encoding|content-length|accept-encoding|expect)$/i;

export type ApiExecutionContext = {
  security?: SecurityCollector;
  vars: Record<string, string>;
  secretValues: string[];
  apiResults: Record<string, ApiStepResult>;
  targetUrl?: string;
  allowPrivateApi?: boolean;
  signal?: AbortSignal;
  requestDelayMs?: number;
};

export function interpolateRuntime(input: string, vars: Record<string, string>): string {
  return input.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (whole, key: string) => Object.hasOwn(vars, key) ? vars[key] : whole);
}

export function jsonPathValue(value: unknown, path: string): unknown {
  if (!path || path === "$") return value;
  const parts = path.startsWith("/")
    ? path.slice(1).split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    : path.replace(/^\$\.?/, "").replace(/\[(\d+)\]/g, ".$1").split(".");
  if (parts.length > 30) throw new Error("JSON path is too deep.");
  return parts.reduce<unknown>((current, key) => {
    if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error("Unsafe JSON path.");
    return current !== null && typeof current === "object" && Object.hasOwn(current, key)
      ? (current as Record<string, unknown>)[key] : undefined;
  }, value);
}

function validateSchemaBounds(schema: unknown, depth = 0, count = { value: 0 }, root: unknown = schema, references: string[] = []): void {
  if (depth > 14 || ++count.value > 1500) throw new Error("Response schema is too complex.");
  if (!schema || typeof schema !== "object") return;
  for (const [key, value] of Object.entries(schema)) {
    if (["pattern", "patternProperties", "$async", "$dynamicRef", "unevaluatedProperties"].includes(key)) throw new Error(`Schema keyword ${key} is not supported.`);
    if (key === "$ref") {
      if (typeof value !== "string" || !value.startsWith("#/")) throw new Error("Only local schema references are supported.");
      if (references.includes(value)) throw new Error("Recursive response schemas are not supported.");
      const referenced = jsonPathValue(root, value.slice(1));
      if (referenced === undefined) throw new Error("Response schema contains a missing local reference.");
      validateSchemaBounds(referenced, depth + 1, count, root, [...references, value]);
    } else validateSchemaBounds(value, depth + 1, count, root, references);
  }
}

export function validateApiStep(step: Pick<FlowStep, "action" | "api">): void {
  if (step.action !== "api") return;
  const api = step.api;
  if (!api || !METHODS.has(api.method) || typeof api.url !== "string" || !api.url || api.url.length > 8192) throw new Error("API steps need a supported method and URL.");
  if (api.timeoutMs !== undefined && (!Number.isInteger(api.timeoutMs) || api.timeoutMs < 100 || api.timeoutMs > 30_000)) throw new Error("API timeout must be between 100 and 30000ms.");
  if (api.body !== undefined && (typeof api.body !== "string" || Buffer.byteLength(api.body) > MAX_RESPONSE_BYTES)) throw new Error("API body must be text up to 1MB.");
  if ((api.method === "GET" || api.method === "HEAD") && api.body) throw new Error("GET and HEAD requests cannot have a body.");
  if (api.headers && (Array.isArray(api.headers) || typeof api.headers !== "object" || Object.keys(api.headers).length > 50)) throw new Error("API headers must be an object with at most 50 entries.");
  for (const [name, value] of Object.entries(api.headers ?? {})) {
    if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(name) || FORBIDDEN_HEADERS.test(name) || typeof value !== "string" || /[\r\n]/.test(value) || value.length > 8192) throw new Error("Invalid or reserved API request header.");
  }
  const status = api.assertions?.status;
  if (api.assertions !== undefined && (!api.assertions || typeof api.assertions !== "object" || Array.isArray(api.assertions))) throw new Error("API assertions must be an object.");
  if (api.assertions) validateXmlChecks(api.assertions);
  if (status !== undefined && (![status].flat().length || ![status].flat().every((item) => Number.isInteger(item) && item >= 100 && item <= 599))) throw new Error("Expected status must contain HTTP status codes.");
  if (api.assertions?.json && (!Array.isArray(api.assertions.json) || api.assertions.json.length > 50)) throw new Error("At most 50 JSON assertions are supported.");
  for (const assertion of api.assertions?.json ?? []) {
    if (!assertion || typeof assertion !== "object" || typeof assertion.path !== "string" || assertion.path.length > 512 || !["equals", "contains", "exists", "type"].includes(assertion.operator)) throw new Error("Invalid JSON assertion.");
    jsonPathValue({}, assertion.path);
  }
  if (api.assertions?.schema) {
    if (typeof api.assertions.schema !== "object" || Array.isArray(api.assertions.schema)) throw new Error("Response schema must be a JSON object.");
    if (JSON.stringify(api.assertions.schema).length > 32768) throw new Error("Response schema exceeds 32KB.");
    validateSchemaBounds(api.assertions.schema);
  }
  if (api.captures && (!Array.isArray(api.captures) || api.captures.length > 30)) throw new Error("At most 30 response captures are supported.");
  for (const capture of api.captures ?? []) {
    if (!/^[A-Za-z][\w.-]{0,63}$/.test(capture.name) || typeof capture.path !== "string" || capture.path.length > 512 || (capture.source && !["json", "header", "status"].includes(capture.source))) throw new Error("Invalid response capture.");
    if (!capture.source || capture.source === "json") jsonPathValue({}, capture.path);
  }
}

function maskText(value: string, secrets: string[]): string {
  let result = value;
  for (const secret of secrets.filter(Boolean).sort((a, b) => b.length - a.length)) result = result.split(secret).join("[REDACTED]");
  return result;
}

function redactObject(value: unknown, secrets: string[], depth = 0): unknown {
  if (depth > 20) return "[Depth limit]";
  if (typeof value === "string") return maskText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactObject(item, secrets, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SENSITIVE_KEY.test(key) ? "[REDACTED]" : redactObject(item, secrets, depth + 1)]));
  return value;
}

function collectBodySecrets(value: unknown, secrets: string[], depth = 0): void {
  if (!value || typeof value !== "object" || depth > 20) return;
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key) && typeof child === "string" && child) secrets.push(child);
    else collectBodySecrets(child, secrets, depth + 1);
  }
}

export function redactApiEvidence(value: string, secrets: string[]): string {
  try { return JSON.stringify(redactObject(JSON.parse(value), secrets)); }
  catch { return maskText(value, secrets); }
}

function safeUrl(value: URL, secrets: string[]): string {
  const copy = new URL(value);
  for (const key of [...copy.searchParams.keys()]) if (SENSITIVE_KEY.test(key)) copy.searchParams.set(key, "[REDACTED]");
  return maskText(copy.toString(), secrets);
}

async function resolveApiUrl(value: string, allowPrivate: boolean): Promise<{ url: URL; address: string; family: 4 | 6 }> {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash) throw new Error("API URL must use HTTP(S), without credentials or a fragment.");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(hostname);
  const addresses = family ? [{ address: hostname, family }] : await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || (!allowPrivate && addresses.some((item) => !isPublicAddress(item.address)))) throw new Error("API target resolves to a private or reserved network; use a private location for this target.");
  return { url, address: addresses[0].address, family: addresses[0].family as 4 | 6 };
}

async function requestApi(api: ApiRequestDefinition, allowPrivate: boolean, signal?: AbortSignal) {
  const deadline = Date.now() + (api.timeoutMs ?? 15_000);
  let target = api.url;
  let method = api.method;
  let body = api.body;
  // Redirects can discard the original body or query. Carry only the decision
  // through the chain, so an unambiguous final hop cannot reset it.
  let comparable = body === undefined;
  for (let redirects = 0; redirects <= 3; redirects++) {
    signal?.throwIfAborted();
    let dnsTimer: ReturnType<typeof setTimeout> | undefined;
    const resolved = await Promise.race([
      resolveApiUrl(target, allowPrivate),
      new Promise<never>((_, reject) => { dnsTimer = setTimeout(() => reject(new Error("API DNS resolution timed out.")), Math.max(1, deadline - Date.now())); }),
    ]).finally(() => { if (dnsTimer) clearTimeout(dnsTimer); });
    signal?.throwIfAborted();
    if (resolved.url.search) comparable = false;
    const result = await new Promise<{ status: number; headers: Record<string, string>; text: string }>((resolve, reject) => {
      const transport = resolved.url.protocol === "https:" ? https : http;
      const headers = { ...api.headers, Host: resolved.url.host, "Accept-Encoding": "identity", ...(body === undefined ? {} : { "Content-Length": String(Buffer.byteLength(body)) }) };
      const request = transport.request({ hostname: resolved.address, family: resolved.family, port: resolved.url.port || undefined, servername: resolved.url.hostname, path: resolved.url.pathname + resolved.url.search, method, headers, signal }, (response) => {
        const buffers: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) { const error = new Error("API response exceeds 1MB."); reject(error); response.destroy(); request.destroy(); return; }
          buffers.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: Object.fromEntries(Object.entries(response.headers).filter((entry) => entry[1] !== undefined).map(([key, value]) => [key, Array.isArray(value) ? value.join(", ") : String(value)])), text: Buffer.concat(buffers).toString("utf8") }));
      });
      const deadlineTimer = setTimeout(() => request.destroy(new Error("API request timed out.")), Math.max(1, deadline - Date.now()));
      request.once("close", () => clearTimeout(deadlineTimer));
      request.setTimeout(Math.max(1, deadline - Date.now()), () => request.destroy(new Error("API request timed out.")));
      request.on("error", reject);
      request.end(body);
    });
    if (![301, 302, 303, 307, 308].includes(result.status) || !result.headers.location) {
      return { ...result, url: resolved.url, method, comparable };
    }
    const next = new URL(result.headers.location, resolved.url);
    if (next.origin !== resolved.url.origin) throw new Error("Cross-origin API redirects are blocked.");
    if (redirects === 3) throw new Error("Too many API redirects.");
    if (result.status === 303) { method = "GET"; body = undefined; }
    target = next.toString();
    if (Date.now() >= deadline) throw new Error("API request timed out.");
  }
  throw new Error("Too many API redirects.");
}

export async function executeApiStep(step: FlowStep, context: ApiExecutionContext): Promise<void> {
  validateApiStep(step);
  const definition = step.api!;
  const requestUrl = interpolateRuntime(definition.url, context.vars);
  if (/\{\{/.test(requestUrl)) throw new Error("API request contains unresolved variables.");
  const api: ApiRequestDefinition = {
    ...definition,
    url: new URL(requestUrl, context.targetUrl).toString(),
    headers: Object.fromEntries(Object.entries(definition.headers ?? {}).map(([key, value]) => [key, interpolateRuntime(value, context.vars)])),
    body: definition.body === undefined ? undefined : isXmlBody(definition)
      ? interpolateXmlBody(definition.body, context.vars) : interpolateRuntime(definition.body, context.vars),
  };
  validateApiStep({ action: "api", api });
  if (/\{\{/.test(api.url) || Object.values(api.headers ?? {}).some((value) => /\{\{/.test(value)) || (api.body && /\{\{/.test(api.body))) throw new Error("API request contains unresolved variables.");
  for (const [name, value] of Object.entries(api.headers ?? {})) if (SENSITIVE_KEY.test(name)) {
    context.secretValues.push(value);
    if (/^bearer\s+/i.test(value)) context.secretValues.push(value.replace(/^bearer\s+/i, ""));
  }
  if (api.body !== undefined && !Object.keys(api.headers ?? {}).some((name) => name.toLowerCase() === "content-type")) {
    let contentType = "text/plain; charset=utf-8";
    try { JSON.parse(api.body); contentType = "application/json"; } catch { /* Plain-text request body. */ }
    api.headers = { ...api.headers, "Content-Type": contentType };
  }
  const hideRequest = !!api.body && isXmlBody(api) && parseApiXml(api.body, context.secretValues, SENSITIVE_KEY).hidden;
  if (api.body && !isXmlBody(api)) { try { collectBodySecrets(JSON.parse(api.body), context.secretValues); } catch { /* Non-JSON request bodies are masked using known environment secrets. */ } }
  const started = Date.now();
  context.apiResults[step.id] = { method: api.method, url: safeUrl(new URL(api.url), context.secretValues), status: 0, durationMs: 0, request: { headers: {} }, response: { headers: {}, body: "", bodyTruncated: false }, assertions: [] };
  let response: Awaited<ReturnType<typeof requestApi>>;
  try {
    const delay = Math.min(2000, Math.max(0, context.requestDelayMs || 0));
    context.signal?.throwIfAborted();
    if (delay) await new Promise<void>((resolve, reject) => {
      const finish = () => { context.signal?.removeEventListener("abort", abort); resolve(); };
      const timer = setTimeout(finish, delay);
      const abort = () => { clearTimeout(timer); context.signal?.removeEventListener("abort", abort); reject(context.signal?.reason || new Error("API delay aborted.")); };
      context.signal?.addEventListener("abort", abort, { once: true });
    });
    response = await requestApi(api, context.allowPrivateApi === true || process.env.ALLOW_PRIVATE_API_TARGETS === "1", context.signal); }
  catch (error) {
    context.security?.unavailable("api");
    context.apiResults[step.id].durationMs = Date.now() - started;
    context.apiResults[step.id].assertions.push({ label: "HTTP request", passed: false, message: maskText(error instanceof Error ? error.message : "Request could not complete.", context.secretValues) });
    throw new Error(context.apiResults[step.id].assertions[0].message);
  }
  context.security?.observe("api", response.url.href, response.headers, {
    method: response.method, stepId: step.id, comparable: response.comparable,
  });
  let json: unknown;
  try { json = JSON.parse(response.text); } catch { json = undefined; }
  const assertions: ApiStepResult["assertions"] = [];
  for (const capture of definition.captures ?? []) {
    delete context.vars[capture.name];
    const value = capture.source === "status" ? response.status : capture.source === "header" ? response.headers[capture.path.toLowerCase()] : jsonPathValue(json, capture.path);
    if (value === undefined) continue;
    const captured = typeof value === "string" ? value : JSON.stringify(value);
    if (captured.length > 65536) {
      if (capture.secret !== false) context.secretValues.push(captured);
      assertions.push({ label: `Capture ${capture.name}`, passed: false, message: "Response value exceeds 64KB." });
      continue;
    }
    context.vars[capture.name] = captured;
    if (capture.secret !== false && capture.source !== "status") context.secretValues.push(captured);
  }
  const statuses = definition.assertions?.status;
  assertions.push({ label: "HTTP status", passed: statuses === undefined ? response.status >= 200 && response.status < 300 : [statuses].flat().includes(response.status) });
  const hideResponse = checkXmlResponse(api, response.text, response.headers["content-type"], context.secretValues,
    SENSITIVE_KEY, input => interpolateRuntime(input, context.vars), assertions);
  for (const assertion of definition.assertions?.json ?? []) {
    const actual = jsonPathValue(json, assertion.path);
    const expected = typeof assertion.value === "string" ? interpolateRuntime(assertion.value, context.vars) : assertion.value;
    const actualType = actual === null ? "null" : Array.isArray(actual) ? "array" : typeof actual;
    const passed = assertion.operator === "exists" ? actual !== undefined
      : assertion.operator === "equals" ? isDeepStrictEqual(actual, expected)
      : assertion.operator === "contains" ? typeof actual === "string" && actual.includes(String(expected))
      : actualType === expected;
    assertions.push({ label: `JSON ${assertion.path || "$"}: ${assertion.operator}`, passed });
  }
  if (definition.assertions?.schema) {
    try {
      const ajv = new Ajv({ strict: true, allErrors: false, validateFormats: false, loopRequired: 50, loopEnum: 50 });
      const validate = ajv.compile(definition.assertions.schema);
      assertions.push({ label: "JSON Schema (Draft 7)", passed: json !== undefined && validate(json) === true });
    } catch { assertions.push({ label: "JSON Schema (Draft 7)", passed: false, message: "Schema is invalid or unsupported." }); }
  }
  for (const capture of definition.captures ?? []) if (context.vars[capture.name] === undefined) assertions.push({ label: `Capture ${capture.name}`, passed: false, message: "Response field is missing." });
  const responseHeaders = Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [name, SENSITIVE_KEY.test(name) ? "[REDACTED]" : maskText(value, context.secretValues)]));
  const bodyEvidence = hideResponse ? "[REDACTED XML]" : redactApiEvidence(response.text, context.secretValues);
  context.apiResults[step.id] = {
    method: api.method, url: safeUrl(response.url, context.secretValues), status: response.status, durationMs: Date.now() - started,
    request: { headers: Object.fromEntries(Object.entries(api.headers ?? {}).map(([key, value]) => [key, SENSITIVE_KEY.test(key) ? "[REDACTED]" : maskText(value, context.secretValues)])), ...(api.body === undefined ? {} : { body: hideRequest ? "[REDACTED XML]" : redactApiEvidence(api.body, context.secretValues).slice(0, MAX_EVIDENCE_CHARS) }) },
    response: { headers: responseHeaders, body: bodyEvidence.slice(0, MAX_EVIDENCE_CHARS), bodyTruncated: bodyEvidence.length > MAX_EVIDENCE_CHARS }, assertions,
  };
  if (assertions.some((assertion) => !assertion.passed)) throw new Error(`API checks failed: ${assertions.filter((assertion) => !assertion.passed).map((assertion) => assertion.label).join(", ")}`);
}
