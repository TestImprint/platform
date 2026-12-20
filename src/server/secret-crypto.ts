import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "crypto";
import { getEnvironmentSecretKey } from "./config";

/**
 * AES-256-GCM symmetric encryption for environment-variable secrets.
 *
 * Storage format (single base64 blob): iv (12B) || authTag (16B) || ciphertext.
 *
 * The key is derived by SHA-256 over the configured passphrase so any string
 * works as the env var. In production set ENVIRONMENT_SECRET_KEY to a long
 * random value (>=32 chars). The dev fallback exists so local setups work
 * without extra config - but never ship that in production.
 */

const ALGO = "aes-256-gcm";
const IV_LEN = 12;
const TAG_LEN = 16;

function keys(): { current: string; values: Record<string, string> } {
  const current = process.env.ENVIRONMENT_SECRET_KEY_ID || "default";
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(current)) throw new Error("Invalid encryption key ID.");
  const parsed: unknown = JSON.parse(process.env.ENVIRONMENT_SECRET_KEYRING || "{}");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.values(parsed).some((value) => typeof value !== "string" || value.length < 32)) throw new Error("Invalid encryption keyring.");
  const values: Record<string, string> = { default: getEnvironmentSecretKey(), ...parsed as Record<string, string> };
  if (!values[current]) throw new Error("Current encryption key is unavailable.");
  return { current, values };
}
function deriveKey(id = "default"): Buffer {
  const value = keys().values[id];
  if (!value) throw new Error("Encryption key version is unavailable.");
  return createHash("sha256").update(value).digest();
}
export function encryptionStatus() { const keyring = keys(); return { currentKeyId: keyring.current, readableKeyIds: Object.keys(keyring.values), format: "qv2" }; }
export function secretKeyId(blob: string): string { return blob.startsWith("qv2:") ? blob.split(":")[1] : "legacy"; }

export function encryptSecret(plaintext: string): string {
  const id = keys().current;
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, deriveKey(id), iv);
  cipher.setAAD(Buffer.from(`qv2:${id}`));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `qv2:${id}:${Buffer.concat([iv, tag, ciphertext]).toString("base64")}`;
}

export function decryptSecret(blob: string): string {
  const versioned = blob.startsWith("qv2:");
  const parts = versioned ? blob.split(":") : [];
  if (versioned && (parts.length !== 3 || !/^[a-zA-Z0-9_-]{1,64}$/.test(parts[1]))) throw new Error("Invalid secret envelope.");
  const buf = Buffer.from(versioned ? parts[2] : blob, "base64");
  if (buf.length < IV_LEN + TAG_LEN) {
    throw new Error("Invalid secret blob");
  }
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ciphertext = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = createDecipheriv(ALGO, deriveKey(versioned ? parts[1] : "default"), iv);
  if (versioned) decipher.setAAD(Buffer.from(`qv2:${parts[1]}`));
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
}

/**
 * Replace each secret value with a fixed marker. Used before persisting
 * runner output (errorMessage, responseBody, log lines) so leaked credentials
 * don't end up in the database or shared run pages.
 */
export function maskSecrets(input: string, secrets: string[]): string {
  if (!input) return input;
  let out = input;
  for (const secret of secrets) {
    if (!secret || secret.length < 3) continue;
    // Splitting + joining is faster and avoids regex-escaping pitfalls
    out = out.split(secret).join("***");
  }
  return out;
}
