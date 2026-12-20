import { generateOpaqueToken, hashOpaqueToken } from "./connector-auth";
import { getRedis } from "./redis";

export type DesktopScope = { suiteId: string; sessionVersion: number };

export type DesktopHandoff = {
  userId: string;
  workspaceId: string;
  scope?: DesktopScope;
  expiresAt: number;
};

const HANDOFF_TTL_MS = 60_000;
export const DESKTOP_PUBLISH_SECONDS = 900;
const pendingHandoffs = new Map<string, DesktopHandoff>();

export function createDesktopHandoff(userId: string, workspaceId: string, scope?: DesktopScope) {
  return storeCredential("qvh_", { userId, workspaceId, scope }, HANDOFF_TTL_MS);
}

// Only the flow creation route accepts a publishing credential. It cannot be
// interpreted as a session cookie, an API key or another launch code.
export function createDesktopPublisher(userId: string, workspaceId: string, scope: DesktopScope) {
  return storeCredential("qvr_", { userId, workspaceId, scope }, DESKTOP_PUBLISH_SECONDS * 1000);
}

async function storeCredential(
  prefix: "qvh_" | "qvr_",
  grant: Omit<DesktopHandoff, "expiresAt">,
  lifetime: number,
): Promise<string> {
  const code = generateOpaqueToken(prefix);
  const codeHash = hashOpaqueToken(code);
  const handoff = {
    ...grant,
    expiresAt: Date.now() + lifetime,
  };
  const redis = await getRedis();
  if (redis) {
    try {
      await redis.set(
        `testimprint:desktop-handoff:${codeHash}`,
        JSON.stringify(handoff),
        "PX",
        lifetime,
      );
      return code;
    } catch {
      // Fall back to process memory during a transient Redis outage.
    }
  }
  pendingHandoffs.set(codeHash, handoff);
  return code;
}

export async function consumeDesktopHandoff(code: string) {
  return code.startsWith("qvh_") ? readCredential(code, true) : null;
}

export async function getDesktopPublisher(token: string) {
  return token.startsWith("qvr_") ? readCredential(token, false) : null;
}

async function readCredential(code: string, consume: boolean): Promise<DesktopHandoff | null> {
  const codeHash = hashOpaqueToken(code);
  const redis = await getRedis();
  if (redis) {
    try {
      const key = `testimprint:desktop-handoff:${codeHash}`;
      const raw = consume ? await redis.getdel(key) : await redis.get(key);
      if (raw) {
        const handoff = JSON.parse(raw) as DesktopHandoff;
        return handoff.expiresAt > Date.now() ? handoff : null;
      }
    } catch {
      // A locally-created handoff may still exist if Redis was unavailable.
    }
  }
  const handoff = pendingHandoffs.get(codeHash);
  if (consume) pendingHandoffs.delete(codeHash);

  if (!handoff || handoff.expiresAt <= Date.now()) return null;
  return handoff;
}

export function clearExpiredDesktopHandoffs(now = Date.now()): void {
  for (const [codeHash, handoff] of pendingHandoffs) {
    if (handoff.expiresAt <= now) pendingHandoffs.delete(codeHash);
  }
}

const cleanupTimer = setInterval(clearExpiredDesktopHandoffs, HANDOFF_TTL_MS);
cleanupTimer.unref();
