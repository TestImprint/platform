import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { decryptSecret, encryptSecret, encryptionStatus, secretKeyId } from "./secret-crypto";
import { getSafely } from "./outbound-http";

/** Vault access is operator-configured, not a user-supplied server URL. */
export async function resolveSecretValue(value: string): Promise<string> {
  if (!value.startsWith("vault://")) return value;
  const match = /^vault:\/\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_/-]+)#([A-Za-z0-9_-]+)(?:\?version=(\d+))?$/.exec(value);
  if (!match || match[2].split("/").some((part) => !part || part === "." || part === "..")) throw new Error("Invalid Vault secret reference.");
  const address = process.env.TESTIMPRINT_VAULT_ADDR, token = process.env.TESTIMPRINT_VAULT_TOKEN;
  if (!address || !token) throw new Error("Vault is not configured on this server.");
  const origin = new URL(address); if (origin.protocol !== "https:" && process.env.NODE_ENV !== "test") throw new Error("Vault requires HTTPS.");
  if (origin.username || origin.password || origin.search || origin.hash || origin.pathname !== "/") throw new Error("Vault address must be an origin.");
  const path = `/v1/${encodeURIComponent(match[1])}/data/${match[2].split("/").map(encodeURIComponent).join("/")}${match[4] ? `?version=${match[4]}` : ""}`;
  const response = await getSafely(new URL(path, origin).href, { headers: { "X-Vault-Token": token, ...(process.env.TESTIMPRINT_VAULT_NAMESPACE ? { "X-Vault-Namespace": process.env.TESTIMPRINT_VAULT_NAMESPACE } : {}) }, responseLimit: 256 * 1024 });
  if (!response.ok) throw new Error("Vault could not resolve the configured secret.");
  const data = JSON.parse(response.body) as { data?: { data?: Record<string, unknown> } };
  const result = data.data?.data?.[match[3]];
  if (typeof result !== "string" || result.length > 65536) throw new Error("Vault secret field must be a bounded string.");
  return result;
}
const fields = [
  ["WorkspaceAiProvider", "encryptedApiKey"],
  ["EnvironmentVariable", "value", '"isSecret"=1 AND "environmentId" IN (SELECT "id" FROM "Environment" WHERE "workspaceId"=?)'],
  ["DefectConnection", "encryptedToken"], ["MobileProvider", "encryptedCredentials"],
  ["DataFactory", "definition"], ["AccountPool", "resetActions"], ["TestAccount", "encryptedVariables"], ["SessionProfile", "encryptedStorageState"],
  ["RunDataLease", "encryptedContext"], ["RunDataLease", "setupActions"], ["RunDataLease", "cleanupActions"],
  ["Run", "environmentSnapshot"], ["Run", "browserCloudTarget"], ["IntegrationOutbox", "payload"],
] as const;
export async function rotateWorkspaceSecrets(workspaceId: string, limit = 100) {
  const current = encryptionStatus().currentKeyId;
  let rotated = 0, remaining = 0;
  const failures: string[] = [];
  for (const [table, column, customWhere] of fields) {
    const where = customWhere || '"workspaceId"=?';
    const rows = await prisma.$queryRawUnsafe<Array<{ id: string; value: string | null }>>(`SELECT "id", "${column}" AS value FROM "${table}" WHERE ${where} AND "${column}" IS NOT NULL`, workspaceId);
    for (const row of rows) {
      if (!row.value || row.value === "[]" || row.value === "{}") continue;
      const prefix = row.value.startsWith("encrypted:v1:") ? "encrypted:v1:" : "";
      const blob = row.value.slice(prefix.length);
      if (secretKeyId(blob) === current) continue;
      if (rotated >= limit) { remaining++; continue; }
      try {
        const replacement = prefix + encryptSecret(decryptSecret(blob));
        const count = await prisma.$executeRaw(Prisma.sql`UPDATE ${Prisma.raw(`"${table}"`)} SET ${Prisma.raw(`"${column}"`)} = ${replacement} WHERE "id" = ${row.id} AND ${Prisma.raw(`"${column}"`)} = ${row.value}`);
        rotated += count;
      } catch { failures.push(`${table}:${row.id}:${column}`); }
    }
  }
  // Flexible feature records also seal credentials, draft bytes and evidence.
  // CAS preserves concurrent editor/worker updates during rolling rotation.
  const records = await prisma.labRecord.findMany({ where: { workspaceId }, select: { id: true, version: true, data: true, kind: true } });
  for (const record of records) {
    let changed = false;
    const walk = (value: unknown, field = ""): unknown => {
      if (typeof value === "string" && (value.startsWith("qv2:") || value.startsWith("encrypted:v1:") || /^encrypted[A-Z]/.test(field) || record.kind === "flow_draft" && ["base", "proposed"].includes(field))) {
        const prefix = value.startsWith("encrypted:v1:") ? "encrypted:v1:" : "", blob = value.slice(prefix.length);
        if (secretKeyId(blob) === current) return value;
        if (rotated >= limit) { remaining++; return value; }
        try { const result = prefix + encryptSecret(decryptSecret(blob)); rotated++; changed = true; return result; } catch { failures.push(`LabRecord:${record.id}:${field}`); return value; }
      }
      if (Array.isArray(value)) return value.map((child) => walk(child));
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, walk(child, key)]));
      return value;
    };
    const replacement = JSON.stringify(walk(JSON.parse(record.data)));
    if (changed) { const result = await prisma.labRecord.updateMany({ where: { id: record.id, workspaceId, version: record.version, data: record.data }, data: { data: replacement, version: { increment: 1 } } }); if (!result.count) { remaining++; } }
  }
  return { currentKeyId: current, rotated, remaining, failures };
}
