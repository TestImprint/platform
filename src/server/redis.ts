import Redis from "ioredis";

let client: Redis | null = null;
let unavailableUntil = 0;

export function isRedisConfigured(): boolean {
  return Boolean(process.env.REDIS_URL?.trim());
}

export async function getRedis(): Promise<Redis | null> {
  if (!isRedisConfigured()) return null;
  if (Date.now() < unavailableUntil) return null;
  if (!client) {
    client = new Redis(process.env.REDIS_URL!, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 3_000,
      ...(process.env.REDIS_TLS === "true" ? { tls: {} } : {}),
    });
    client.on("error", (error) => {
      console.warn("[redis] connection error:", error.message);
    });
  }
  try {
    if (client.status === "wait" || client.status === "end") await client.connect();
    return client;
  } catch (error) {
    unavailableUntil = Date.now() + 10_000;
    console.warn("[redis] unavailable; using local fallback:", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function redisHealth(): Promise<{ configured: boolean; ready: boolean }> {
  if (!isRedisConfigured()) return { configured: false, ready: true };
  const redis = await getRedis();
  if (!redis) return { configured: true, ready: false };
  try {
    return { configured: true, ready: (await redis.ping()) === "PONG" };
  } catch {
    return { configured: true, ready: false };
  }
}

export async function closeRedis(): Promise<void> {
  if (!client) return;
  const closing = client;
  client = null;
  try {
    await closing.quit();
  } catch {
    closing.disconnect();
  }
}
