// Run against a new, disposable workspace and an in-process, loopback-only shop.
// Keep one queue and database alive throughout the soak. A restart starts a new window.
import { fingerprint } from "./qualification-identity.mjs";
import { benchmarkSize, period, duration } from "./qualification-evidence.mjs";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdir, mkdtemp, rm, writeFile, appendFile, rename } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const mode = process.argv[2];
if (!["smoke", "benchmark", "soak"].includes(mode)) throw new Error("Expected smoke, benchmark or soak.");
const total = mode === "benchmark" ? benchmarkSize : mode === "smoke" ? 2 : Infinity;
const output = resolve(process.argv[3] ?? "build/qualification");
await mkdir(output, { recursive: true });
const evidence = await mkdtemp(join(output, mode + "-"));
console.log("Writing qualification evidence to", evidence);
const directory = await mkdtemp(join(tmpdir(), "testimprint-qualification-"));
const database = join(directory, "runtime.db");
const secret = () => randomBytes(32).toString("hex");
Object.assign(process.env, {
  NODE_ENV: "test", CHECKPOINT_DISABLE: "1", DATABASE_URL: `file:${database}`,
  AUTH_SECRET: secret(), ENVIRONMENT_SECRET_KEY: secret(),
  SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots"),
  ARTIFACT_STORAGE_PROVIDER: "local", REDIS_URL: "", RUNNER_REDIS_URL: "", RUN_QUEUE_WORKER_DISABLED: "0",
  RUN_WORKER_CONCURRENCY: "1", ALLOW_PRIVATE_API_TARGETS: "1", HEALTH_TICK_DISABLED: "1",
  ANTHROPIC_API_KEY: "", OTEL_EXPORTER_OTLP_ENDPOINT: "", OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "",
});
const identity = await fingerprint();
const samplesHash = createHash("sha256");
const fixture = createServer((request, response) => {
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end('<!doctype html><title>Store</title><main><h1>Cart</h1><button onclick="document.querySelector(\'h1\').textContent=\'Paid\'">Pay</button><span role="alert">Receipt</span></main>');
});
let prisma, stopWorker;
const summary = { mode, identity, startedAt: null, updatedAt: null, runs: 0, succeeded: 0, falsePasses: 0, errors: 0, maxGapMs: 0, complete: false, passed: false };
async function save() {
  await writeFile(join(evidence, "summary.tmp"), JSON.stringify(summary, null, 2) + "\n");
  await rename(join(evidence, "summary.tmp"), join(evidence, "summary.json"));
}
try {
  await writeFile(database, "");
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { stdio: "pipe" });
  await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
  const targetUrl = `http://127.0.0.1:${fixture.address().port}/checkout`;
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { startRunQueueWorker, stopRunQueueWorker } = await import("../src/server/run-launcher.ts");
  stopWorker = stopRunQueueWorker;
  const owner = await prisma.user.create({ data: { email: "qa@example.invalid", workspace: "Controls", password: "unused" } });
  const workspace = await prisma.workspace.create({ data: { name: "Controls", slug: "controls", ownerId: owner.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: owner.id, role: "owner" } });
  const call = async (route, body) => {
    const token = await createSessionToken(owner.id, workspace.id);
    const result = await app.request("/api/" + route, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    });
    if (!result.ok) throw new Error("API " + result.status + " " + route);
    return result.json();
  };
  const step = (id, action, selector, value, assertion_type) => ({ id, action, selector, value, assertion_type, timestamp: Date.now(), tag_name: "", url: targetUrl, source: "test" });
  const flows = [];
  for (const expected of ["passed", "failed"]) {
    const flow = await call("flows", { name: "Expected " + expected, source: "test", steps: [
      step("pay", "click", "button", ""),
      step("title", "assert", "h1", "Paid", "text_equals"),
      step("count", "assert", "[role=alert]", expected === "passed" ? "1" : "0", "count"),
    ] });
    flows.push({ id: flow.id, expected });
  }
  startRunQueueWorker();
  const start = Date.now();
  let last = start;
  summary.startedAt = new Date(start);
  await save();
  for (let index = 0; index < total; index++) {
    if (mode === "soak" && await fingerprint() !== identity) throw new Error("Runtime source changed during soak.");
    const now = Date.now();
    summary.maxGapMs = Math.max(summary.maxGapMs, now - last);
    if (mode === "soak" && (now < last || now - last > period * 1.5)) throw new Error("Soak heartbeat interrupted.");
    last = now;
    const { id, expected } = flows[index % 2];
    const sample = { sequence: index + 1, at: new Date(now), expected, matched: false };
    try {
      const queued = await call("flows/" + id + "/run", { targetUrl, browser: "chromium", maxAttempts: 1 });
      sample.runId = queued.id;
      let run;
      while (Date.now() - now < 60_000) {
        run = await prisma.run.findUnique({ where: { id: queued.id }, include: { stepResults: { orderBy: {stepIndex: "asc"} } } });
        if (run?.qualityFinalizedAt) break;
        await sleep(100);
      }
      if (!run?.qualityFinalizedAt) throw new Error("Run did not finalize in 60s");
      sample.status = run.status;
      if (expected === "failed" && sample.status === "passed") summary.falsePasses++;
      sample.verdict = (await call("runs/" + queued.id)).qualityVerdict.status;
      sample.steps = run.stepResults.map(s => s.status);
      if (expected === "failed" && sample.status !== "passed" && sample.verdict === "passed") summary.falsePasses++;
      sample.dispatchAttempts = run.dispatchAttempts;
      sample.claimReleased = run.workerClaimToken === null;
      sample.screenshots = run.stepResults.filter(s => s.screenshotPath).length;
      sample.clustered = Boolean(run.failureClusterId);
      sample.expectedError = /Expected count 0, got 1/.test(run.stepResults[2]?.errorMessage);
      sample.matched = run.status === expected && sample.verdict === expected &&
        run.dispatchAttempts === 1 && sample.claimReleased && run.stepResults.length === 3 &&
        run.stepResults.every((s, n) => s.screenshotPath && s.status === (n === 2 ? expected : "passed")) &&
        (expected === "passed" || (sample.clustered && sample.expectedError));
    } catch (error) {
      sample.error = error.message.slice(0, 200);
    }
    sample.memoryBytes = process.memoryUsage().rss;
    sample.elapsedMs = Date.now() - now;
    const line = JSON.stringify(sample) + "\n";
    await appendFile(join(evidence, "samples.jsonl"), line);
    samplesHash.update(line);
    summary.runs++;
    if (sample.matched) summary.succeeded++;
    else summary.errors++;
    summary.updatedAt = new Date();
    summary.reliability = summary.succeeded / summary.runs;
    await save();
    if (!sample.matched) console.error(sample);
    if (summary.falsePasses || summary.errors > (mode === "benchmark" ? 1 : 0)) throw new Error("Control failed.");
    if (mode === "soak") {
      if (now - start >= duration && summary.runs >= duration / period + 1) break;
      await sleep(Math.max(0, now + period - Date.now()));
    }
  }
  summary.samplesSha256 = samplesHash.digest("hex");
  summary.sourceUnchanged = await fingerprint() === identity;
  summary.complete = true;
  summary.passed = summary.sourceUnchanged && summary.falsePasses === 0 && summary.reliability >= 0.99;
  await save();
  console.log(summary);
  if (!summary.passed) process.exitCode = 1;
} catch (error) {
  summary.interruption = error.message;
  await save();
  throw error;
} finally {
  await stopWorker?.();
  fixture.close();
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
