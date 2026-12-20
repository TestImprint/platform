import { redactSnapshotText } from "../snapshots";
import type { DataCheck, DataCheckResult, DataConnection } from "./types";

const credential = /password|passwd|secret|token|authorization|credential|api[_-]?key|cookie|session(?:[_-]?(?:id|key))?/i;
/** Evidence may contain credentials returned under a different field name than the request. */
export function dataEvidenceSecrets(check: DataCheck, connection?: DataConnection): string[] {
  const secrets: string[] = [];
  const collect = (value: unknown, sensitive = false) => {
    if (typeof value === "string" && sensitive && value) secrets.push(value);
    else if (Array.isArray(value)) value.forEach((item) => collect(item, sensitive));
    else if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) collect(child, sensitive || credential.test(key));
  };
  collect(check);
  if (check.kind !== "database") {
    Object.values(check.headers).forEach((value) => collect(value, true));
    collect(check.graphql?.connectionParams, true);
  }
  if (connection?.driver === "postgres") { const password = new URL(connection.url).password; if (password) { secrets.push(password); try { secrets.push(decodeURIComponent(password)); } catch { /* Also mask the original encoded value. */ } } }
  return [...new Set(secrets)];
}

export function sanitizeDataEvidence(result: DataCheckResult, secrets: readonly string[]): DataCheckResult {
  const clean = (value: unknown): unknown => {
    if (typeof value === "string") return redactSnapshotText(value, secrets);
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, credential.test(key) ? "[REDACTED]" : clean(child)]));
    return value;
  };
  return { ...result, observations: result.observations.map((item) => ({ ...item,
    ...(item.actual === undefined ? {} : { actual: credential.test(item.path || "") ? "[REDACTED]" : clean(item.actual) }),
    ...(item.expected === undefined ? {} : { expected: credential.test(item.path || "") ? "[REDACTED]" : clean(item.expected) }),
    ...(item.message ? { message: redactSnapshotText(item.message, secrets) } : {}),
  })), ...(result.events ? { events: result.events.map((item) => ({ ...item, ...(item.message ? { message: redactSnapshotText(item.message, secrets) } : {}) })) } : {}), ...(result.error ? { error: redactSnapshotText(result.error, secrets) } : {}) };
}
