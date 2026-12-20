import { randomBytes } from "node:crypto";
import { hashOpaqueToken } from "./connector-auth";
import { getRedis } from "./redis";

export type SsoIdentity = { groups?: string[]; email: string; subjectHash: string; name?: string };

export type SsoTransaction = {
  connectionId: string;
  version?: string;
  purpose?: "signin" | "test" | "link";
  sessionHash?: string;
  saml?: { id: string; instant: string; settingsHash: string };
  // Only used for the same-site GET following a validated SAML POST.
  validated?: SsoIdentity;
  verifier?: string;
  nonce?: string;
  returnTo?: string;
  expiresAt: number;
};

export const SSO_TTL_MS = 10 * 60_000;
const localTransactions = new Map<string, SsoTransaction>();

export async function createSsoTransaction(
  transaction: Omit<SsoTransaction, "expiresAt">,
  browserBinding = "",
): Promise<string> {
  const state = randomBytes(32).toString("base64url");
  const key = hashOpaqueToken(`${state}:${browserBinding}`);
  const ttl = transaction.validated ? 60_000 : SSO_TTL_MS;
  const value = { ...transaction, expiresAt: Date.now() + ttl };
  const redis = await getRedis();
  if (redis) {
    try {
      await redis.set(`testimprint:sso:${key}`, JSON.stringify(value), "PX", ttl);
      return state;
    } catch {
      // Use the process-local store when Redis is temporarily unavailable.
    }
  }
  if (localTransactions.size >= 5_000) throw new Error("Too many pending sign-ins.");
  localTransactions.set(key, value);
  return state;
}

export async function consumeSsoTransaction(state: string, browserBinding = ""): Promise<SsoTransaction | null> {
  const key = hashOpaqueToken(`${state}:${browserBinding}`);
  const redis = await getRedis();
  if (redis) {
    try {
      const raw = await redis.getdel(`testimprint:sso:${key}`);
      if (raw) {
        const transaction = JSON.parse(raw) as SsoTransaction;
        return transaction.expiresAt > Date.now() ? transaction : null;
      }
    } catch {
      // The transaction may have been written locally during an outage.
    }
  }
  const transaction = localTransactions.get(key);
  localTransactions.delete(key);
  return transaction && transaction.expiresAt > Date.now() ? transaction : null;
}

const timer = setInterval(() => {
  const now = Date.now();
  for (const [key, transaction] of localTransactions) {
    if (transaction.expiresAt <= now) localTransactions.delete(key);
  }
}, SSO_TTL_MS);
timer.unref();
