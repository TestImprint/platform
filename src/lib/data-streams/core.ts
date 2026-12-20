import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { isPublicAddress } from "../../server/outbound-http";
import { jsonPathValue } from "../runner/api-steps";
import type { Observation, ValueAssertion } from "./types";

export async function pinnedTarget(raw: string, protocols: string[]) {
  const url = new URL(raw);
  if (!protocols.includes(url.protocol) || url.username || url.password || url.hash) throw new Error("Use an allowed protocol without URL credentials or fragments.");
  if ([...url.searchParams.keys()].some((key) => /token|password|secret|credential|api.?key|signature/i.test(key))) throw new Error("Store authentication in encrypted headers rather than a URL.");
  const hostname = url.hostname.replace(/^\[|\]$/g, ""), family = isIP(hostname);
  const addresses = await Promise.race([family ? Promise.resolve([{ address: hostname, family }]) : lookup(hostname, { all: true, verbatim: true }), new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error("Target DNS timed out.")), 5000); timer.unref(); })]);
  if (!addresses.length || process.env.ALLOW_PRIVATE_DATA_TARGETS !== "1" && addresses.some((item) => !isPublicAddress(item.address) || /^(?:::ffff:|64:ff9b:|2002:|2001:(?:0:|:))/i.test(item.address))) throw new Error("Private or reserved targets require ALLOW_PRIVATE_DATA_TARGETS=1 on a trusted deployment.");
  return { url, hostname, address: addresses[0].address, family: addresses[0].family as 4 | 6 };
}
export function checkedHeaders(headers: Record<string, string>) {
  const names = new Set<string>();
  for (const [key, value] of Object.entries(headers)) {
    if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(key) || /^(host|connection|proxy-.+|transfer-encoding|content-length|upgrade|accept-encoding)$/i.test(key) || /[\r\n]/.test(value) || names.has(key.toLowerCase())) throw new Error("Unsupported, duplicate or reserved protocol header.");
    names.add(key.toLowerCase());
  }
  return headers;
}
export function evaluateValues(assertions: ValueAssertion[], values: { rows?: Record<string, unknown>[]; messages?: unknown[] }): Observation[] {
  return assertions.map((check) => {
    let actual: unknown;
    if (check.source === "rowCount") actual = values.rows?.length;
    else if (check.source === "column") actual = values.rows?.[0]?.[check.column || ""];
    else if (check.source === "messageCount") actual = values.messages?.length;
    else actual = jsonPathValue(values.messages?.[check.messageIndex ?? 0], check.path || "$");
    return compareValue(actual, check.operator, check.expected, check.source, check.path || check.column);
  });
}
export function compareValue(actual: unknown, operator: string, expected: unknown, source: string, path?: string): Observation {
  const passed = operator === "exists" ? actual !== undefined : operator === "equals" ? isDeepStrictEqual(actual, expected) : operator === "contains" ? typeof actual === "string" && actual.includes(String(expected)) : operator === "gte" ? typeof actual === "number" && typeof expected === "number" && actual >= expected : operator === "lte" ? typeof actual === "number" && typeof expected === "number" && actual <= expected : false;
  return { source, path, operator, passed, ...(actual === undefined ? { message: "The observed field was missing." } : { actual }), ...(expected === undefined ? {} : { expected }) };
}
export async function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => { const timer = setTimeout(done, ms); function done() { signal.removeEventListener("abort", abort); resolve(); } function abort() { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(signal.reason || new Error("Cancelled.")); } signal.addEventListener("abort", abort, { once: true }); });
}
