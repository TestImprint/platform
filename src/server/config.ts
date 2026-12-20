import { z } from "zod";
import { previousNamespace } from "../lib/product-namespace";
import { isHosted } from "./deployment";

const productionConfigSchema = z.object({
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  ENVIRONMENT_SECRET_KEY: z
    .string()
    .min(32, "ENVIRONMENT_SECRET_KEY must be at least 32 characters"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
});

let warnedAboutDevelopmentSecrets = false;

export function validateServerConfig(): void {
  if (isHosted()) validateHostedConfig();
  if (process.env.NODE_ENV === "production") {
    const result = productionConfigSchema.safeParse(process.env);
    if (!result.success) {
      const messages = result.error.issues
        .map((issue) => `${issue.path.join(".") || "configuration"}: ${issue.message}`)
        .join("; ");
      throw new Error(`Invalid production configuration: ${messages}`);
    }
    return;
  }

  if (
    !warnedAboutDevelopmentSecrets &&
    (!process.env.AUTH_SECRET || !process.env.ENVIRONMENT_SECRET_KEY)
  ) {
    warnedAboutDevelopmentSecrets = true;
    console.warn(
      "[config] Using development-only cryptographic secrets. Set AUTH_SECRET and ENVIRONMENT_SECRET_KEY before sharing this instance.",
    );
  }
}

function hostedKeyring() {
  try {
    return z.record(z.string(), z.string()).parse(JSON.parse(process.env.ENVIRONMENT_SECRET_KEYRING || "{}"));
  } catch {
    // JSON errors can quote the secret itself.
    throw new Error("Invalid hosted ENVIRONMENT_SECRET_KEYRING.");
  }
}

function validateHostedConfig(): void {
  if (process.env.NODE_ENV !== "production") throw new Error("Hosted mode requires NODE_ENV=production.");
  const origin = process.env.PUBLIC_APP_URL ?? "";
  if (!URL.canParse(origin) || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin) {
    throw new Error("Hosted PUBLIC_APP_URL must be an exact HTTPS origin without a trailing slash.");
  }
  for (const key of ["RESEND_API_KEY", "EMAIL_FROM"] as const) {
    const value = process.env[key]?.trim();
    if (!value || /^replace[_-]?me/i.test(value)) throw new Error(`Hosted mode requires ${key} for account verification.`);
  }
  for (const email of (process.env.TESTIMPRINT_BETA_EMAILS ?? "").split(",").map(item => item.trim())) {
    if (email && !z.string().email().safeParse(email).success) throw new Error("Invalid TESTIMPRINT_BETA_EMAILS.");
  }
  const provider = process.env.ARTIFACT_STORAGE_PROVIDER ?? "local";
  if (provider !== "local" && provider !== "s3") throw new Error("Hosted ARTIFACT_STORAGE_PROVIDER must be local or s3.");
  if (provider === "s3") {
    const endpoint = process.env.S3_ENDPOINT;
    if (!endpoint || !URL.canParse(endpoint) || new URL(endpoint).protocol !== "https:" || new URL(endpoint).origin !== endpoint) {
      throw new Error("Hosted S3_ENDPOINT must be an exact HTTPS origin.");
    }
    if (![process.env.S3_BUCKET, process.env.AWS_ACCESS_KEY_ID, process.env.AWS_SECRET_ACCESS_KEY].every(value => value?.trim())) {
      throw new Error("Hosted object storage requires S3_BUCKET, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.");
    }
  }
  const encryptionKeys = hostedKeyring();
  const keys = [process.env.ENVIRONMENT_SECRET_KEY, ...Object.values(encryptionKeys)];
  const auth = process.env.AUTH_SECRET;
  if (keys.includes(auth) || [auth, ...keys].some(key =>
    !key || key.length < 32 || new Set(key).size < 10 || /change[_-]?me|replace[_-]?me/i.test(key))) {
    throw new Error("Generate strong, independent hosted authentication and encryption secrets.");
  }
  const active = process.env.ENVIRONMENT_SECRET_KEY_ID || "default";
  if (active !== "default" && !Object.hasOwn(encryptionKeys, active)) throw new Error("Missing active hosted encryption key.");
  if (process.env.ALLOW_PRIVATE_API_TARGETS === "1" || process.env.ALLOW_PRIVATE_WEBHOOKS === "1") {
    throw new Error("Private network overrides are unavailable on the hosted server.");
  }
}

export function getAuthSecret(): string {
  if (process.env.NODE_ENV === "production") {
    return productionConfigSchema.parse(process.env).AUTH_SECRET;
  }
  return process.env.AUTH_SECRET || `${previousNamespace() ?? "testimprint"}-dev-secret-change-me`;
}

export function getEnvironmentSecretKey(): string {
  if (process.env.NODE_ENV === "production") {
    return productionConfigSchema.shape.ENVIRONMENT_SECRET_KEY.parse(process.env.ENVIRONMENT_SECRET_KEY);
  }
  return process.env.ENVIRONMENT_SECRET_KEY || `${previousNamespace() ?? "testimprint"}-dev-environment-secret-change-me`;
}
