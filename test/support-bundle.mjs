import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const folder = await mkdtemp(join(tmpdir(), "ti-report-"));
const run = promisify(execFile);
const requests = [];
let mode = "unhealthy";
const server = createServer((request, response) => {
  requests.push(request.url);
  assert(!request.headers.authorization && !request.headers.cookie);
  response.setHeader("Content-Type", "application/json");
  if (mode === "redirect") {
    response.writeHead(302, { location: "/secret" }).end();
  } else if (mode === "large") {
    response.end(JSON.stringify({ secret: "x".repeat(66000) }));
  } else if (request.url === "/healthz") {
    response.end(JSON.stringify({ ok: true, uptime: 8.1, message: "secret" }));
  } else {
    response.statusCode = mode === "healthy" ? 200 : 503;
    response.end(JSON.stringify({
      ready: response.statusCode === 200,
      checks: { database: true, redis: { ready: "secret" }, queue: { depth: 4, expired: "secret", url: "secret" } },
    }));
  }
});
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port;
  const collect = async (name, code, target = url, build = "0.2.0-abc1234") => {
    const path = join(folder, name);
    const result = await run(process.execPath, ["scripts/support-bundle.mjs", target, build, path]).catch(e => e);
    assert.equal(result.code ?? 0, code);
    assert.doesNotMatch(result.stdout + result.stderr, /secret|127\.0\.0\.1/);
    if (code === 2) return;
    const raw = await readFile(path, "utf8");
    if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o077, 0);
    assert.doesNotMatch(raw, /secret|127\.0\.0\.1/);
    return JSON.parse(raw);
  };
  await collect("refuse", 2, url + "/?password=secret");
  await collect("refuse", 2, "https://user:secret@localhost/");
  await collect("refuse", 2, "http://example.test");
  for (const label of ["1.0.0-rc.0-abc1234", "1.0.0-rc.01-abc1234", "1.0.0-rc.1", "1.0.0-rc.1-abc1234/secret"]) {
    await collect("refuse", 2, url, label);
  }
  assert.equal(requests.length, 0);
  const report = await collect("failed", 1);
  assert.equal(report.health.uptimeSeconds, 8);
  assert.equal(report.readiness.status, 503);
  assert.equal(report.readiness.queue.depth, 4);
  assert.equal(report.readiness.queue.expired, null);
  mode = "healthy";
  await collect("success", 0);
  for (const label of ["1.0.0-rc.1-a3ecb50", "1.0.0-rc.12-abc1234-abcd0123", "1.0.0-abc1234-abcd0123"]) {
    assert.equal((await collect(label, 0, url, label)).operatorReportedBuild, label);
  }
  await collect("failed", 2);
  assert.deepEqual(JSON.parse(await readFile(join(folder, "failed"), "utf8")), report);
  mode = "large";
  assert.equal((await collect("large", 1)).health.error, "oversized-response");
  mode = "redirect";
  assert.equal((await collect("redirect", 1)).readiness.error, "probe-failed");
  assert(!requests.includes("/secret"));
  console.log("Support report passed health, degradation, redaction, access, redirect, size and overwrite checks.");
} finally {
  server.close();
  await rm(folder, { recursive: true, force: true });
}
