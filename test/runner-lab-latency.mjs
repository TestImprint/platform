import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { createRunnerContext, executeStep } from "../src/lib/runner/step-executor.ts";
import { executeApiStep } from "../src/lib/runner/api-steps.ts";
import { installNetworkMocks } from "../src/lib/runner/runner-plan.ts";
const arrivals = [];
const server = createServer((request, response) => { arrivals.push({ path: request.url, at: Date.now() }); if (request.url.startsWith("/api")) { response.setHeader("Content-Type", "application/json"); response.end('{"ok":true}'); } else { response.setHeader("Content-Type", "text/html"); response.end('<h1>Actors</h1><p id="ready">Ready</p>'); } });
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); const target = `http://127.0.0.1:${server.address().port}`;
const step = (id, action, extra = {}) => ({ id, action, selector: "", timestamp: 0, url: target, source: "test", tag_name: "", ...extra });
const browser = await chromium.launch({ headless: true });
try {
  const apiContext = createRunnerContext({ targetUrl: target, allowPrivateApi: true, requestDelayMs: 150 }); const start = Date.now();
  await executeApiStep(step("delayed-api", "api", { api: { method: "GET", url: "/api/delayed", assertions: { status: 200 } } }), apiContext);
  assert(arrivals.find((entry) => entry.path === "/api/delayed").at - start >= 120, "API network must not start before the injected delay"); assert(apiContext.apiResults["delayed-api"].durationMs >= 120, "API evidence duration must include perturbation");
  const beforeAbort = arrivals.length;
  await assert.rejects(executeApiStep(step("aborted-delay", "api", { api: { method: "GET", url: "/api/never" } }), createRunnerContext({ targetUrl: target, allowPrivateApi: true, requestDelayMs: 1000, signal: AbortSignal.timeout(30) })), /abort|timeout/i); assert.equal(arrivals.length, beforeAbort, "abort during delay cannot open a request");
  const page = await browser.newPage(); await page.goto(target); const parent = createRunnerContext({ targetUrl: target, browser, requestDelayMs: 150 });
  const started = Date.now(); await executeStep(page, step("actors", "advanced", { advanced: { kind: "actors", actors: [{ name: "one", url: `${target}/?actor=one`, steps: [] }, { name: "two", url: `${target}/?actor=two`, steps: [] }] } }), parent);
  const actorRequests = arrivals.filter((entry) => entry.path.includes("actor=")); assert.equal(actorRequests.length, 2); assert(actorRequests.every((entry) => entry.at - started >= 120), "each actor navigation must receive injected latency");
  const mockController = await installNetworkMocks(page.context(), [{ id: "actor-mock", url: `${target}/api/mocked`, expectedCount: 2, body: { ok: true } }]); parent.networkMockController = mockController;
  const apiChild = step("child-request", "navigate", { value: `${target}/api/mocked` }); const mockedStart = Date.now(); await executeStep(page, step("mocked-actors", "advanced", { advanced: { kind: "actors", actors: [{ name: "one", steps: [apiChild] }, { name: "two", steps: [{ ...apiChild, id: "second-request" }] }] } }), parent); mockController.assertAll(); assert(Date.now() - mockedStart >= 240, "actor mock replies retain artificial delay in addition to initial navigation");
  console.log("Runner latency parity passed: actual API and actor requests delayed, duration includes perturbation, aborted delay sends nothing, actor mocks remain sequenced and delayed.");
} finally { await browser.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
