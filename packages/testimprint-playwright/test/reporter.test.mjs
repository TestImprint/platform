import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import Reporter from "testimprint-playwright";

const require = createRequire(import.meta.url);
const finished = { status: "passed" };
const config = { apiUrl: "https://app.example.test", apiKey: "mock-token", failOnError: true };
const spec = (project = "web", id = "test-id", repeatEachIndex = 0) => ({
  id, title: "checkout", location: { file: "checkout.spec.ts", line: 1 }, repeatEachIndex,
  parent: { project: () => ({ name: project }) },
});
const result = (status = "passed", retry = 0) => ({
  status, retry, duration: 5, steps: [],
  error: status === "passed" ? undefined : { message: "Error details", stack: "Error stack" },
});

function capture(t, handler) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push({ url: String(url), ...opts });
    const payload = JSON.parse(opts.body);
    return handler?.(calls.length) ?? Response.json({ imported: payload.results.length, reportId: payload.reportId });
  });
  return calls;
}

test("real Playwright retry in two projects yields two final results with both attempts", async t => {
  const dir = await mkdtemp(join(import.meta.dirname, "reporter-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const reports = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    reports.push({ url: req.url, authorization: req.headers.authorization, payload });
    res.writeHead(201, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ imported: payload.results.length, reportId: payload.reportId }));
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  await writeFile(join(dir, "playwright.config.cjs"), `
    module.exports = {
      retries: 1,
      workers: 2,
      projects: [{ name: "alpha" }, { name: "beta" }],
      reporter: [["testimprint-playwright", { failOnError: true }]],
    };
  `);
  await writeFile(join(dir, "checkout.spec.cjs"), `
    const { test, expect } = require("@playwright/test");
    test("checkout", async ({}, info) => {
      await test.step("confirm payment", async () => expect(info.retry).toBe(1));
    });
  `);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("TESTIMPRINT_")));
  await promisify(execFile)(process.execPath, [require.resolve("@playwright/test/cli"), "test"], {
    cwd: dir, timeout: 45_000,
    env: { ...env, TESTIMPRINT_API_URL: origin, TESTIMPRINT_API_KEY: config.apiKey, TESTIMPRINT_REPORT_ID: "two-projects" },
  });
  assert.equal(reports.length, 1);
  const [{ url, authorization, payload }] = reports;
  assert.equal(url, "/api/import");
  assert.equal(authorization, "Bearer " + config.apiKey);
  assert.equal(payload.reportId, "two-projects");
  assert.equal(payload.framework, "playwright");
  assert.equal(payload.results.length, 2);
  assert.equal(new Set(payload.results.map(r => r.testId)).size, 2);
  assert.deepEqual(payload.results.map(r => r.classname).sort(), ["alpha", "beta"]);
  for (const item of payload.results) {
    assert.equal(item.status, "passed");
    assert.equal(item.file, "checkout.spec.cjs");
    assert.equal(item.retries, 1);
    assert.deepEqual(item.attempts.map(a => a.status), ["failed", "passed"]);
    assert.ok(item.attempts[0].message);
    assert.equal(item.errorMessage, undefined);
    assert.deepEqual(item.steps.map(s => s.status), ["passed"]);
  }
});

test("upload retry after ambiguous failure preserves the exact body and report ID", async t => {
  const calls = capture(t, n => {
    if (n === 1) throw new Error("connection lost after receipt");
    return Response.json({ imported: 1, reportId: "ci:4", duplicate: true });
  });
  const reporter = new Reporter({ ...config, apiUrl: config.apiUrl + "/api/import/", reportId: "ci:4" });
  reporter.onTestEnd(spec(), result());
  assert.equal(await reporter.onEnd(finished), undefined);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, config.apiUrl + "/api/import");
  assert.equal(calls[0].body, calls[1].body);
  assert.equal(JSON.parse(calls[0].body).reportId, "ci:4");
});

test("stable IDs distinguish Playwright projects, destinations and repeats even with matching titles", async t => {
  const calls = capture(t);
  const specs = [spec("a"), spec("b"), spec("a", "test-id", 1)];
  for (const [project, tests] of [["primary", specs], ["primary", specs.toReversed()], ["other", specs]]) {
    const reporter = new Reporter({ ...config, testimprintProject: project, reportId: "fixed" });
    for (const item of tests) reporter.onTestEnd(item, result());
    await reporter.onEnd(finished);
  }
  assert.equal(calls[0].body, calls[1].body);
  const ids = [calls[0], calls[2]].flatMap(call => JSON.parse(call.body).results.map(r => r.testId));
  assert.equal(new Set(ids).size, 6);
});

test("last attempt wins, interrupted and timed-out attempts do not become passes", async t => {
  const calls = capture(t);
  const reporter = new Reporter({ ...config, includeDiagnostics: false });
  reporter.onTestEnd(spec(), result("interrupted", 1));
  reporter.onTestEnd(spec(), result("timedOut", 0));
  await reporter.onEnd({ status: "interrupted" });
  const [item] = JSON.parse(calls[0].body).results;
  assert.equal(item.status, "error");
  assert.deepEqual(item.attempts.map(a => a.type), ["timedOut", "interrupted"]);
  assert.equal(item.errorMessage, undefined);
  assert.ok(!calls[0].body.includes("Error details"));
});

test("debug works without a key, keeps diagnostics private and never contacts the server", async t => {
  const calls = capture(t);
  const log = t.mock.method(console, "log", () => {});
  const reporter = new Reporter({ debug: true, apiKey: "" });
  reporter.onTestEnd(spec(), result("failed"));
  await reporter.onEnd(finished);
  assert.equal(calls.length, 0);
  assert.match(log.mock.calls[0].arguments[0], /1 failed/);
  assert.ok(!JSON.stringify(log.mock.calls).includes("Error details"));
});

test("strict mode requires the server to confirm the uploaded report ID", async t => {
  capture(t, n => Response.json({ imported: 1, reportId: n === 1 ? undefined : "other" }));
  const reporter = new Reporter({ ...config, reportId: "ci:5" });
  reporter.onTestEnd(spec(), result());
  assert.deepEqual(await reporter.onEnd(finished), { status: "failed" });
  assert.deepEqual(await reporter.onEnd(finished), { status: "failed" });
});

test("strict mode rejects partial or invalid uploads and preserves existing test failures", async t => {
  const calls = capture(t, () => Response.json({ imported: 0 }));
  const strict = new Reporter(config);
  strict.onTestEnd(spec(), result());
  assert.deepEqual(await strict.onEnd(finished), { status: "failed" });
  assert.equal(await strict.onEnd({ status: "interrupted" }), undefined);
  const soft = new Reporter({ ...config, failOnError: false });
  soft.onTestEnd(spec(), result());
  assert.equal(await soft.onEnd(finished), undefined);
  assert.equal(calls.length, 3);
});

test("reject credentials in URLs, remote plain HTTP, missing keys and oversized reports before upload", async t => {
  const calls = capture(t);
  for (const variant of [{ apiUrl: "https://secret@example.test" }, { apiUrl: "http://qa.example.test" },
    { apiKey: "" }, { reportId: "spaces inside" }]) {
    const reporter = new Reporter({ ...config, ...variant });
    reporter.onTestEnd(spec(), result());
    assert.deepEqual(await reporter.onEnd(finished), { status: "failed" });
  }
  const reporter = new Reporter(config);
  for (let i = 0; i < 1001; ++i) reporter.onTestEnd(spec("a", String(i)), result());
  assert.deepEqual(await reporter.onEnd(finished), { status: "failed" });
  assert.equal(calls.length, 0);
});

test("redirects and conflicts stop immediately, transient errors retry once, no server content is logged", async t => {
  const errors = t.mock.method(console, "error", () => {});
  const codes = [302, 409, 503, 503];
  const calls = capture(t, n => new Response("secret text", { status: codes[n-1] }));
  for (let i = 0; i < 3; ++i) {
    const reporter = new Reporter(config);
    reporter.onTestEnd(spec(), result());
    assert.deepEqual(await reporter.onEnd(finished), { status: "failed" });
  }
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.redirect === "manual"));
  assert.equal(JSON.parse(calls[2].body).reportId, JSON.parse(calls[3].body).reportId);
  assert.ok(!JSON.stringify(errors.mock.calls).includes("secret text"));
});
