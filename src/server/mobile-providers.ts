import type { MobileProvider, Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";
import type { FrozenMobileTarget, MobileConnection } from "../lib/mobile/types";
import { decryptSecret } from "./secret-crypto";

export const mobileProviderConfigSchema = z.object({
  serverUrl: z.string().url().max(1000).optional(),
  region: z.enum(["us-west-1", "eu-central-1"]).optional(),
  projectName: z.string().trim().max(150).optional(),
  buildName: z.string().trim().max(150).optional(),
  local:z.boolean().optional(),localIdentifier:z.string().regex(/^[A-Za-z][\w.-]{0,100}$/).optional(),enableBiometric:z.boolean().optional(),
}).strict();
export const mobileCredentialsSchema = z.object({ username: z.string().trim().min(1).max(300), accessKey: z.string().min(1).max(4096) }).strict();
export type MobileProviderConfig = z.infer<typeof mobileProviderConfigSchema>;
type ProviderRecord = Pick<MobileProvider, "provider" | "config" | "encryptedCredentials" | "privateLocationId">;
type MobileClient = Pick<Prisma.TransactionClient, "mobileProvider">;

export function normalizeMobileProviderConfig(provider: string, raw: unknown): MobileProviderConfig {
  const config = mobileProviderConfigSchema.parse(raw);
  if (!["appium", "browserstack", "saucelabs"].includes(provider)) throw new HTTPException(400, { message: "Unsupported mobile provider." });
  if(config.local&&!config.localIdentifier)throw new HTTPException(400,{message:"BrowserStack Local needs a stable Local identifier."});
  if(provider!=="browserstack"&&(config.local||config.enableBiometric))throw new HTTPException(400,{message:"Local and biometric instrumentation options apply to BrowserStack providers."});
  if (provider === "appium") {
    if (!config.serverUrl) throw new HTTPException(400, { message: "An Appium server URL is required." });
    const url = new URL(config.serverUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new HTTPException(400, { message: "Use an HTTP(S) Appium endpoint without embedded credentials or query parameters." });
    config.serverUrl = url.toString().replace(/\/+$/, "");
  } else if (config.serverUrl) throw new HTTPException(400, { message: "Cloud provider endpoints are selected automatically." });
  return config;
}

function credentials(provider: ProviderRecord): { username: string; accessKey: string } | undefined {
  if (!provider.encryptedCredentials) {
    if (provider.provider !== "appium") throw new HTTPException(409, { message: "Configure the mobile provider credentials before dispatching." });
    return undefined;
  }
  try { return mobileCredentialsSchema.parse(JSON.parse(decryptSecret(provider.encryptedCredentials))); }
  catch { throw new HTTPException(409, { message: "Mobile provider credentials cannot be read. Save them again in Device Lab." }); }
}

export async function getMobileConnection(client: MobileClient, workspaceId: string, target: FrozenMobileTarget,authOverride?:{username:string;accessKey:string}): Promise<MobileConnection> {
  if (!target.providerId) {
    if (target.deviceKind === "cloud") throw new HTTPException(409, { message: "Cloud device connection is missing." });
    return { serverUrl: target.connectionConfig?.serverUrl || "http://127.0.0.1:4723" };
  }
  const provider = await client.mobileProvider.findFirst({ where: { id: target.providerId, workspaceId, enabled: true } });
  if (!provider) throw new HTTPException(409, { message: "The mobile provider is disabled or no longer available." });
  const config = normalizeMobileProviderConfig(provider.provider, target.connectionConfig ?? JSON.parse(provider.config));
  const auth = authOverride||credentials(provider);
  if (provider.provider === "appium") {
    if (!provider.privateLocationId || target.deviceKind === "cloud") throw new HTTPException(409, { message: "Local Appium servers must run through a private connector." });
    return { serverUrl: config.serverUrl!, ...auth };
  }
  if (provider.provider === "browserstack") return { serverUrl: "https://hub-cloud.browserstack.com/wd/hub", ...auth, capabilities: { "bstack:options": { realMobile: true,local:config.local===true,...(config.localIdentifier?{localIdentifier:config.localIdentifier}:{}),enableBiometric:config.enableBiometric===true, ...(config.projectName ? { projectName: config.projectName } : {}), ...(config.buildName ? { buildName: config.buildName } : {}) } } };
  const region = config.region || "us-west-1";
  return { serverUrl: `https://ondemand.${region}.saucelabs.com/wd/hub`, ...auth, capabilities: { "sauce:options": { ...(config.buildName ? { build: config.buildName } : {}), name: config.projectName || "TestImprint mobile test" } } };
}

function authorization(auth: { username: string; accessKey: string } | undefined): Record<string, string> {
  return auth ? { Authorization: `Basic ${Buffer.from(`${auth.username}:${auth.accessKey}`).toString("base64")}` } : {};
}
async function providerJson(url: string, init: RequestInit, transport: typeof fetch = fetch): Promise<Record<string, unknown> | unknown[]> {
  const response = await transport(url, { ...init, redirect: "error", signal: init.signal ?? AbortSignal.timeout(30_000) });
  if (!response.ok) throw new HTTPException(response.status === 401 || response.status === 403 ? 400 : 502, { message: `Mobile provider request failed (HTTP ${response.status}). Check its credentials and configuration.` });
  const body = await response.text();
  if (body.length > 4 * 1024 * 1024) throw new Error("Mobile provider response exceeds its limit.");
  try { return JSON.parse(body) as Record<string, unknown> | unknown[]; }
  catch { throw new Error("Mobile provider returned an invalid response."); }
}

/** Cloud verification is a read-only catalog request. Local verification occurs on its connector. */
export async function verifyMobileProvider(provider: ProviderRecord, transport: typeof fetch = fetch) {
  const config = normalizeMobileProviderConfig(provider.provider, JSON.parse(provider.config));
  if (provider.provider === "appium") return { ok: true, verified: false, message: "Configuration saved. The private connector verifies Appium availability when a device job starts." };
  const auth = credentials(provider);
  const url = provider.provider === "browserstack"
    ? "https://api-cloud.browserstack.com/app-automate/devices.json"
    : `https://api.${config.region || "us-west-1"}.saucelabs.com/v1/rdc/devices`;
  const result = await providerJson(url, { headers: authorization(auth) }, transport);
  return { ok: true, verified: true, message: "Provider authentication and device catalog are available.", devices: Array.isArray(result) ? result.length : undefined };
}

export async function resolveMobileAppPath(target: FrozenMobileTarget, storagePath: string | null): Promise<string | undefined> {
  if (target.app?.kind !== "local") return undefined;
  if (!storagePath) throw new HTTPException(409, { message: "The uploaded app build is no longer available." });
  const root = resolve(process.env.MOBILE_APP_DIR || "var/mobile-apps");
  const path = resolve(root, storagePath);
  const rel = relative(root, path);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("App build path is outside its storage directory.");
  const bytes = await readFile(path);
  if (!bytes.length || bytes.length > 200 * 1024 * 1024 || !target.app.checksum || createHash("sha256").update(bytes).digest("hex") !== target.app.checksum) throw new Error("App build checksum or size is invalid.");
  return path;
}

/** Uploads only when a user-dispatched native run requires a local build on a cloud provider. */
export async function uploadMobileCloudApp(provider: ProviderRecord, target: FrozenMobileTarget, appPath: string, transport: typeof fetch = fetch): Promise<FrozenMobileTarget> {
  if (provider.provider === "appium") return target;
  const config = normalizeMobileProviderConfig(provider.provider, target.connectionConfig ?? JSON.parse(provider.config));
  const bytes = await readFile(appPath);
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)]), target.app?.fileName || `application.${target.platform === "android" ? "apk" : "ipa"}`);
  if (provider.provider === "saucelabs") form.append("name", target.app?.fileName || "testimprint-app");
  const url = provider.provider === "browserstack" ? "https://api-cloud.browserstack.com/app-automate/upload" : `https://api.${config.region || "us-west-1"}.saucelabs.com/v1/storage/upload`;
  const result = await providerJson(url, { method: "POST", headers: authorization(credentials(provider)), body: form, signal: AbortSignal.timeout(120_000) }, transport) as Record<string, unknown>;
  const item = result.item && typeof result.item === "object" ? result.item as Record<string, unknown> : {};
  const remoteRef = provider.provider === "browserstack" ? result.app_url : typeof item.id === "string" ? `storage:${item.id}` : null;
  if (typeof remoteRef !== "string" || !(provider.provider === "browserstack" ? /^bs:\/\/[A-Za-z0-9._-]+$/ : /^storage:[A-Za-z0-9._=-]+$/).test(remoteRef)) throw new Error("The mobile provider did not return a valid uploaded app reference.");
  return { ...target, app: { ...target.app, kind: "remote", remoteRef } };
}
