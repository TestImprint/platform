import { generateOpaqueToken, hashOpaqueToken } from "./connector-auth";
import { getRedis } from "./redis";

type DesktopHandoff = {
  userId: string;
  workspaceId: string;
  expiresAt: number;
};

const HANDOFF_TTL_MS = 60_000;
const pendingHandoffs = new Map<string, DesktopHandoff>();

export async function createDesktopHandoff(
  userId: string,
  workspaceId: string,
): Promise<string> {
  const code = generateOpaqueToken("qvh_");
  const codeHash = hashOpaqueToken(code);
  const handoff = {
    userId,
    workspaceId,
    expiresAt: Date.now() + HANDOFF_TTL_MS,
  };
  const redis = await getRedis();
  if (redis) {
    try {
      await redis.set(
        `testimprint:desktop-handoff:${codeHash}`,
        JSON.stringify(handoff),
        "PX",
        HANDOFF_TTL_MS,
      );
      return code;
    } catch {
      // Fall back to process memory during a transient Redis outage.
    }
  }
  pendingHandoffs.set(codeHash, handoff);
  return code;
}

export async function consumeDesktopHandoff(
  code: string,
): Promise<DesktopHandoff | null> {
  const codeHash = hashOpaqueToken(code);
  const redis = await getRedis();
  if (redis) {
    try {
      const raw = await redis.getdel(`testimprint:desktop-handoff:${codeHash}`);
      if (!raw) return null;
      const handoff = JSON.parse(raw) as DesktopHandoff;
      return handoff.expiresAt > Date.now() ? handoff : null;
    } catch {
      // A locally-created handoff may still exist if Redis was unavailable.
    }
  }
  const handoff = pendingHandoffs.get(codeHash);
  pendingHandoffs.delete(codeHash);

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
