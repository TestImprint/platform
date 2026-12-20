import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

// This test always creates its own database; it never consumes DATABASE_URL.
const directory = await mkdtemp(path.join(tmpdir(), "testimprint-queue-"));
const database = path.join(directory, "queue.db");
process.env.DATABASE_URL = `file:${database}`;
process.env.RUN_WORKER_CONCURRENCY = "2";
process.env.REDIS_URL = "";
process.env.NODE_ENV = "test";
await writeFile(database, "");
const migrate = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env: process.env, encoding: "utf8" });
assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
const { PrismaClient } = await import("@prisma/client");
const { createRuntimePrismaClient, sqliteRuntimeUrl } = await import("../src/server/platform-runner-env.ts");
assert.equal(sqliteRuntimeUrl(undefined), undefined);
assert.equal(sqliteRuntimeUrl("file:local.db"), "file:local.db?connection_limit=1");
assert.equal(sqliteRuntimeUrl("file:/a b/db?socket_timeout=8"), "file:/a b/db?socket_timeout=8&connection_limit=1");
assert.equal(sqliteRuntimeUrl("file:local.db?x=a&connection_limit=3"), "file:local.db?x=a&connection_limit=3");
const db = createRuntimePrismaClient();
process.env.TESTIMPRINT_DEPLOYMENT_MODE = "self-hosted";
process.env.RUN_QUEUE_WORKER_DISABLED = "0";
delete process.env.TESTIMPRINT_UPDATE_DIR;
globalThis.prisma = new PrismaClient({ log: [{ level: "query", emit: "event" }] });
const queue = await import("../src/server/run-queue.ts");
const { prisma: globalDb } = await import("../src/server/db.ts");
try {
  // A rejected transaction must reject its caller without blocking its successor.
  const order = [];
  const intermittent = {
    async $transaction() {
      const first = order.length === 0;
      order.push(first ? "first" : "second");
      if (first) {
        await new Promise(resolve => setImmediate(resolve));
        order.push("failed");
        throw new Error("fixture write failure");
      }
      return null;
    },
  };
  const attempts = await Promise.allSettled([queue.claimNextRun(intermittent), queue.claimNextRun(intermittent)]);
  assert.deepEqual(order, ["first", "failed", "second"]);
  assert.equal(attempts[0].status, "rejected");
  assert.match(attempts[0].reason.message, /fixture write failure/);
  assert.deepEqual(attempts[1], { status: "fulfilled", value: null });

  const user = await db.user.create({ data: { email: "queue@test.invalid", password: "unused", workspace: "queue" } });
  const workspace = await db.workspace.create({ data: { name: "Queue", slug: "queue-test", ownerId: user.id } });
  const flow = await db.flow.create({ data: { name: "Queue", steps: "[]", userId: user.id, workspaceId: workspace.id } });
  const data = { flowId: flow.id, userId: user.id, workspaceId: workspace.id, targetUrl: "about:blank" };
  // A cold API may be writing the first quality policy on the same SQLite
  // database. An idle poll must still recover leases, but never take a write lock.
  const { startRunQueueWorker, stopRunQueueWorker } = await import("../src/server/run-launcher.ts");
  const { getQualityPolicy } = await import("../src/server/quality-intelligence.ts");
  const queries = [];
  // A query promise can settle before Prisma delivers its query log.
  // Wait for a distinct marker on that same event stream before inspecting
  // or clearing it, so a late read or write cannot move to the next check.
  let marker;
  globalDb.$on("query", ({ query }) => {
    if (query.includes("queue_test_log_boundary")) marker?.();
    else queries.push(query);
  });
  const flushQueries = async () => {
    let timeout;
    const seen = new Promise((resolve, reject) => {
      marker = resolve;
      timeout = setTimeout(() => reject(new Error("Missing queue query log boundary")), 5_000);
    });
    try {
      await Promise.all([seen, globalDb.$queryRaw`SELECT 1 AS queue_test_log_boundary`]);
    } finally {
      clearTimeout(timeout);
      marker = undefined;
    }
  };
  const checkIdlePoll = async () => {
    queries.length = 0;
    try {
      await startRunQueueWorker();
    } finally {
      await stopRunQueueWorker();
    }
    await flushQueries();
    assert(queries.some(sql => sql.includes("workerLeaseExpiresAt")), "lease recovery must still run");
    assert.deepEqual(queries.filter(sql => /^(BEGIN|UPDATE|DELETE|INSERT)/i.test(sql.trim())), []);
  };
  await checkIdlePoll();
  const leased = await db.run.create({ data: { ...data, workerClaimToken: "held", workerLeaseExpiresAt: new Date(Date.now() + 60_000) } });
  await checkIdlePoll();
  queries.length = 0;
  await queue.expireRunClaim(leased.id, "former-owner");
  await flushQueries();
  assert.equal(queries.length, 1);
  assert.match(queries[0], /^SELECT /);
  assert((await db.run.findUniqueOrThrow({ where: { id: leased.id } })).workerLeaseExpiresAt > new Date());
  await queue.expireRunClaim(leased.id, "held");
  assert.equal((await db.run.findUniqueOrThrow({ where: { id: leased.id } })).workerLeaseExpiresAt.getTime(), 0);
  await db.run.delete({ where: { id: leased.id } });
  // Exercise the actual runtime pool with simultaneous API and background writes.
  await Promise.all(Array.from({ length: 4 }, (_, index) => db.$transaction(async tx => {
    const row = await tx.run.create({ data: { ...data, targetUrl: "fixture-" + index } });
    await tx.run.delete({ where: { id: row.id } });
  })));
  // The watchdog polls managed data cleanup in parallel with connector
  // updates. An empty cleanup queue must not reserve the SQLite writer.
  const { claimRunDataCleanup } = await import("../src/server/managed-data.ts");
  await flushQueries();
  queries.length = 0;
  assert.equal(await claimRunDataCleanup(globalDb), null);
  assert.equal(await claimRunDataCleanup(globalDb, "private-test-location"), null);
  await flushQueries();
  assert.equal(queries.length, 2);
  assert(queries.every(sql => sql.startsWith("SELECT ")));
  const policy = await getQualityPolicy(workspace.id);
  await db.qualityPolicy.update({ where: { workspaceId: workspace.id }, data: { retryLimit: 3 } });
  await flushQueries();
  queries.length = 0;
  const saved = await getQualityPolicy(workspace.id);
  assert.equal(saved.id, policy.id);
  assert.equal(saved.retryLimit, 3);
  await flushQueries();
  assert.equal(queries.length, 1);
  assert.match(queries[0], /^SELECT /);
  const runs = await Promise.all(Array.from({ length: 5 }, () => db.run.create({ data })));
  const claims = (await Promise.all(Array.from({ length: 8 }, () => queue.claimNextRun(db)))).filter(Boolean);
  assert.equal(claims.length, 2, "atomic claims must enforce shared concurrency without Redis");
  assert.equal(new Set(claims.map((claim) => claim.runId)).size, 2, "a run can only have one owner");
  assert.equal(await queue.beginClaimedRun(claims[0].runId, "wrong-token"), false);
  assert.equal(await queue.beginClaimedRun(claims[0].runId, claims[0].token), true);
  assert.equal(await queue.refreshRunLease(claims[0].runId, claims[0].token), true);
  await db.stepResult.create({ data: { runId: claims[0].runId, stepIndex: 0, stepId: "partial", action: "navigate", selector: "", status: "passed" } });

  // A killed owner cannot acknowledge; the next process recovers its lease.
  const crashed = claims[0];
  await db.run.update({ where: { id: crashed.runId }, data: { workerLeaseExpiresAt: new Date(0) } });
  const { prometheusMetrics, readiness } = await import("../src/server/observability.ts");
  const metrics = await prometheusMetrics();
  assert.match(metrics, /testimprint_queue_pending 3\n/);
  assert.match(metrics, /testimprint_worker_active_leases 1\n/);
  assert.match(metrics, /testimprint_worker_expired_leases 1\n/);
  assert(!metrics.includes(workspace.id));
  assert.equal(await queue.recoverExpiredRunClaims(db), 1);
  assert.equal((await readiness()).checks.queue.expired, 0);
  assert.equal(await db.stepResult.count({ where: { runId: crashed.runId } }), 0, "replay must remove partial results");
  assert.equal(await queue.refreshRunLease(crashed.runId, crashed.token), false, "stale owner is fenced after recovery");
  let staleCallbackCalled = false;
  await assert.rejects(queue.withRunClaimWrite(crashed.runId, crashed.token, async (tx) => {
    staleCallbackCalled = true;
    await tx.stepResult.create({ data: { runId: crashed.runId, stepIndex: 0, stepId: "stale", action: "navigate", selector: "", status: "passed" } });
  }, db), /worker lease was lost/);
  assert.equal(staleCallbackCalled, false, "lost ownership must prevent intermediate persistence");
  const reclaimed = await queue.claimNextRun(db, crashed.runId);
  assert(reclaimed);
  assert.notEqual(reclaimed.token, crashed.token);
  assert.equal(reclaimed.dispatchAttempts, 2);
  await queue.withRunClaimWrite(reclaimed.runId, reclaimed.token, async (tx) => {
    await tx.stepResult.create({ data: { runId: reclaimed.runId, stepIndex: 0, stepId: "fresh", action: "navigate", selector: "", status: "passed" } });
  }, db);
  assert.equal(await db.stepResult.count({ where: { runId: reclaimed.runId } }), 1);
  await db.run.update({ where: { id: reclaimed.runId }, data: { status: "passed", workerLeaseExpiresAt: new Date(0) } });
  const finalizedNotifications = [];
  const notify = async (runId) => { finalizedNotifications.push(runId); };
  assert.equal(await queue.recoverExpiredRunClaims(db, new Date(), notify), 1);
  const interruptedFinalization = await db.run.findUniqueOrThrow({ where: { id: reclaimed.runId } });
  assert.equal(interruptedFinalization.status, "error", "quality-finalization crash must fail closed");
  assert(interruptedFinalization.qualityFinalizedAt);
  assert.equal(interruptedFinalization.workerClaimToken, null);
  assert(interruptedFinalization.failureClusterId, "interrupted runs must appear in Failures");
  const { attachFailure } = await import("../src/server/failure-clusters.ts");
  await db.$transaction((tx) => attachFailure(tx, reclaimed.runId));
  const cluster = await db.failureCluster.findUniqueOrThrow({ where: { id: interruptedFinalization.failureClusterId } });
  assert.equal(cluster.category, "execution");
  assert.equal(cluster.occurrences, 1);
  assert.match(cluster.title, /processing interrupted.*Queue/);

  const exhaustedId = claims[1].runId;
  await db.run.update({ where: { id: exhaustedId }, data: { dispatchAttempts: queue.MAX_DISPATCH_ATTEMPTS, workerLeaseExpiresAt: new Date(0) } });
  assert.equal(await queue.recoverExpiredRunClaims(db, new Date(), notify), 1);
  assert.equal((await db.run.findUniqueOrThrow({ where: { id: exhaustedId } })).status, "error");
  assert.deepEqual(new Set(finalizedNotifications), new Set([reclaimed.runId, exhaustedId]), "recovery must notify completed quality checks");
  assert.equal(await queue.recoverExpiredRunClaims(db, new Date(), notify), 0);
  const exhausted = await db.run.findUniqueOrThrow({ where: { id: exhaustedId } });
  assert(exhausted.failureClusterId && exhausted.failureClusterId !== interruptedFinalization.failureClusterId);
  assert.equal(finalizedNotifications.length, 2, "a recovered terminal run is acknowledged once");

  // Persist an orphan claim in another process, then recover after its death.
  const orphanId = runs.find((run) => !claims.some((claim) => claim.runId === run.id)).id;
  const childSource = `import { PrismaClient } from '@prisma/client'; import { claimNextRun } from './src/server/run-queue.ts'; const db = new PrismaClient(); const claim = await claimNextRun(db, ${JSON.stringify(orphanId)}); console.log(JSON.stringify(claim)); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childSource], { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
  const orphan = await new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => reject(new Error("claiming child timed out")), 15_000);
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("\n")) { clearTimeout(timeout); resolve(JSON.parse(output.trim())); }
    });
    child.once("error", reject);
  });
  assert(orphan);
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await exited;
  await db.run.update({ where: { id: orphanId }, data: { workerLeaseExpiresAt: new Date(0) } });
  assert.equal(await queue.recoverExpiredRunClaims(db), 1);
  const competingClaims = await Promise.all([queue.claimNextRun(db, orphanId), queue.claimNextRun(globalDb, orphanId)]);
  const winners = competingClaims.filter(Boolean);
  assert.equal(winners.length, 1, "independent clients cannot claim the same recovered job");
  const [afterRestart] = winners;
  assert.notEqual(afterRestart.token, orphan.token);
  assert.equal(afterRestart.dispatchAttempts, 2);
  console.log("Durable queue checks passed: global concurrency, fencing, partial replay cleanup, crash/restart recovery, bounded dispatches, failed-closed finalization.");
} finally {
  await Promise.allSettled([db.$disconnect(), globalDb.$disconnect()]);
  await rm(directory, { recursive: true, force: true });
}
