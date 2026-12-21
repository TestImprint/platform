// Run on an operator workstation. Only explicitly allowed, typed values leave memory.
import { writeFile } from "node:fs/promises";

const [target, build, output] = process.argv.slice(2);
function origin() {
  try {
    const url = new URL(target);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!["https:", ...(loopback ? ["http:"] : [])].includes(url.protocol)) return;
    if (url.href !== url.origin + "/" || url.username || url.password) return;
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") return;
    return url.origin;
  } catch { return; }
}
const base = origin();
if (!base || !/^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?-[a-f0-9]{7,40}(?:-[a-f0-9]{8})?$/.test(build) || !output) {
  console.error("Usage: node scripts/support-bundle.mjs https://HOST VERSION-COMMIT NEW_FILE.json");
  process.exit(2);
}

const bool = value => typeof value === "boolean" ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

async function probe(path, select) {
  try {
    const response = await fetch(base + path, {
      signal: AbortSignal.timeout(8000), redirect: "error", credentials: "omit",
    });
    const status = response.status;
    if (![200, 503].includes(status) || !response.headers.get("content-type")?.startsWith("application/json")) {
      await response.body?.cancel();
      return { status, error: "unexpected-response" };
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 65536) return { status, error: "oversized-response" };
      chunks.push(chunk);
    }
    return { status, ...select(JSON.parse(Buffer.concat(chunks).toString())) };
  } catch {
    // Network and parsing exceptions can contain the target or the response body.
    return { error: "probe-failed" };
  }
}

const health = await probe("/healthz", body => ({
  ok: bool(body?.ok),
  uptimeSeconds: typeof body?.uptime === "number" ? count(Math.floor(body.uptime)) : null,
}));
const readiness = await probe("/readyz", body => {
  const { database, redis, queue } = body?.checks ?? {};
  return {
    ready: bool(body?.ready), database: bool(database),
    redis: { configured: bool(redis?.configured), ready: bool(redis?.ready) },
    queue: {
      configured: bool(queue?.configured), depth: count(queue?.depth), active: count(queue?.active),
      expired: count(queue?.expired), oldestSeconds: count(queue?.oldestSeconds),
    },
  };
});
const report = { collectedAt: new Date().toISOString(), operatorReportedBuild: build, health, readiness };
try {
  await writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  if (health.status !== 200 || !health.ok || readiness.status !== 200 || !readiness.ready) {
    console.error("Report saved. One or more checks need review.");
    process.exitCode = 1;
  }
} catch {
  console.error("Could not create report. Specify a new file in a writable directory.");
  process.exitCode = 2;
}
