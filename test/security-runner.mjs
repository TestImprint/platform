import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const directory = await mkdtemp(join(tmpdir(), "testimprint-security-runner-"));
const database = join(directory, "test.db");
const env = {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, CHECKPOINT_DISABLE: "1",
  ENVIRONMENT_SECRET_KEY: "disposable-security-runner-encryption-secret",
  ALLOW_PRIVATE_API_TARGETS: "1", SCREENSHOT_DIR: join(directory, "screenshots"),
  SNAPSHOT_DIR: join(directory, "snapshots"), RUN_QUEUE_WORKER_DISABLED: "1",
  TESTIMPRINT_ISOLATED_RUNNER: "1", DOTENV_CONFIG_PATH: process.platform === "win32" ? "NUL" : "/dev/null",
};
for (const key of ["PATH", "HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR", "SYSTEMROOT", "PLAYWRIGHT_BROWSERS_PATH"]) {
  if (process.env[key]) env[key] = process.env[key];
}
Object.assign(process.env, env);

const requests = [];
let omitControl;
const fixture = createServer((req, res) => {
  requests.push(req.url);
  if (req.url !== omitControl) res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Set-Cookie", "fixture=private-marker");
  res.setHeader("Cache-Control", "private, no-store");
  if (req.url === "/data") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ready":true}');
  } else {
    res.writeHead(200, {
      "Content-Type": "text/html", "Content-Security-Policy": "default-src 'self'; img-src data:; frame-ancestors 'none'",
      "Cross-Origin-Opener-Policy": "same-origin",
    });
    res.end('<!doctype html><link rel="icon" href="data:,"><h1 id="ready">Ready</h1>');
  }
});
let prisma;
try {
  await writeFile(database, "");
  await execute(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env, timeout: 60_000 });
  ({ prisma } = await import("../src/server/db.ts"));
  const { freezeFlowDefinition } = await import("../src/server/definitions.ts");
  const { getQualityVerdict } = await import("../src/server/quality-verdict.ts");
  await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
  const targetUrl = "http://127.0.0.1:" + fixture.address().port + "/";
  const user = await prisma.user.create({ data: { email: "runner@policy.test", workspace: "Fixture", password: "" } });
  const team = await prisma.workspace.create({ data: {
    name: "Fixture", slug: "fixture", ownerId: user.id, members: { create: { userId: user.id, role: "owner" } },
  } });
  const workspaceId = team.id;
  const step = { source: "test", url: targetUrl, timestamp: 0, tag_name: "", selector: "" };
  const documentStep = { ...step, id: "title", action: "assert", selector: "#ready", assertion_type: "text_equals", value: "Ready" };
  const apiStep = { ...step, id: "read", action: "api", api: {
    method: "GET", url: targetUrl + "data", assertions: { status: 200, json: [{ path: "$.ready", operator: "equals", value: true }] },
  } };
  const policy = { securityMode: "enforce", securityChecks: JSON.stringify(["nosniff", "csp", "framing", "coop", "no-store"]) };

  async function run(steps, missingHeaderPath) {
    requests.length = 0;
    omitControl = missingHeaderPath;
    await prisma.qualityPolicy.upsert({ where: { workspaceId }, create: { workspaceId, ...policy }, update: policy });
    const flow = await prisma.flow.create({ data: {
      workspaceId, userId: user.id, name: "Security fixture", source: "web", steps: JSON.stringify(steps), stepCount: steps.length,
    } });
    const frozen = await freezeFlowDefinition(prisma, workspaceId, flow.id, user.id);
    const queued = await prisma.run.create({ data: { ...frozen, workspaceId, userId: user.id, flowId: flow.id, targetUrl } });
    // An edit after queueing must not affect either the worker or the verdict.
    await prisma.qualityPolicy.update({ where: { workspaceId }, data: { securityMode: "off" } });
    await execute(process.execPath, ["--import", "tsx", "src/lib/runner/execute.ts", queued.id], { env, timeout: 90_000 });
    const result = await prisma.run.findUniqueOrThrow({
      where: { id: queued.id }, include: { stepResults: { orderBy: { stepIndex: "asc" } } },
    });
    assert.equal(result.status, "passed", JSON.stringify(result.stepResults.map(step => step.errorMessage)));
    assert.deepEqual(result.stepResults.map(step => step.status), steps.map(() => "passed"));
    assert(result.qualityFinalizedAt);
    assert.equal(result.workerClaimToken, null);
    const security = JSON.parse(result.metrics).security;
    const web = Number(steps.includes(documentStep));
    const api = Number(steps.includes(apiStep));
    const failed = Number(!!missingHeaderPath);
    assert.deepEqual(requests, [...(web ? ["/"] : []), ...(api ? ["/data"] : [])]);
    assert.equal(security.mode, "enforce");
    assert.match(security.observedScope, /^[0-9a-f]{64}$/);
    assert.equal(security.documents, web);
    assert.equal(security.apiResponses, api);
    assert.equal(security.status, failed ? "failed" : "passed");
    assert.doesNotMatch(JSON.stringify(security), /127\.0\.0\.1|private|default-src|frame-ancestors|same-origin|\/data/);
    assert.deepEqual(security.checks.find(check => check.id === "nosniff"),
      { id: "nosniff", passed: web + api - failed, failed, unavailable: 0 });
    for (const id of ["csp", "framing", "coop"]) {
      assert.deepEqual(security.checks.find(check => check.id === id), { id, passed: web, failed: 0, unavailable: 0 });
    }
    assert.equal(security.checks.find(check => check.id === "no-store").passed, web + api);
    const verdict = await getQualityVerdict(workspaceId, result.id);
    assert.equal(verdict.terminal, true);
    assert.equal(verdict.status, failed ? "failed" : "passed");
    assert.deepEqual(verdict.reasons, failed ? ["security_policy_failed"] : []);
  }

  await run([documentStep, apiStep]);
  await run([documentStep, apiStep], "/data");
  await run([documentStep], "/");
  await run([apiStep]);
  console.log("Security worker checks passed for browser, API and mixed flows, frozen policies, finalization and independent quality verdicts.");
} finally {
  if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
