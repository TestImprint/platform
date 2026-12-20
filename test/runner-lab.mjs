import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import { executeStep, createRunnerContext } from "../src/lib/runner/step-executor.ts";
import { installNetworkMocks } from "../src/lib/runner/runner-plan.ts";
import { importHarMocks, validateNetworkMocks, resolveNetworkMockVariables } from "../src/lib/runner/advanced-network.ts";
import { validateAdvancedStep, assertAdvancedExecutionSupport } from "../src/lib/runner/advanced-types.ts";
import { validateRunnerFixture, generatePermissionMatrix, freezeRunnerLabResources } from "../src/server/runner-lab.ts";

const fixture = Buffer.from("name,role\r\nAda,admin\r\nLin,viewer\r\n");
const server = http.createServer((req, res) => {
  if (req.url === "/download") { res.writeHead(200, { "content-type": "text/csv", "content-disposition": 'attachment; filename="report.csv"' }); res.end(fixture); return; }
  if (req.url === "/big") { res.writeHead(200, { "content-disposition": 'attachment; filename="big.txt"' }); res.end("x".repeat(2048)); return; }
  res.setHeader("content-type", "text/html");
  res.end(`<!doctype html><html><body><input id="upload" type="file"><output id="file"></output><a id="download" href="/download">Download</a><a id="big" href="/big">Big</a><button id="advance" onclick="document.querySelector('#count').textContent=Number(document.querySelector('#count').textContent)+1">Next</button><div id="count">0</div><button id="set-cookie" onclick="document.cookie='actor=owner'">Set cookie</button><div id="cookie"></div><div id="token">actor-private-value</div><script>document.querySelector('#upload').onchange=e=>document.querySelector('#file').textContent=e.target.files[0].name;document.querySelector('#cookie').textContent=document.cookie;setTimeout(()=>document.body.insertAdjacentHTML('beforeend','<div id="ready">Ready</div>'),100);</script></body></html>`);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const baseStep = (action, extra = {}) => ({ id: crypto.randomUUID(), action, selector: "", tag_name: "", timestamp: Date.now(), url: base, source: "test", ...extra });
const advanced = (config, extra = {}) => baseStep("advanced", { advanced: config, ...extra });
try {
  const browserContext = await browser.newContext(); const page = await browserContext.newPage(); await page.goto(base);
  const calls = [];
  const context = createRunnerContext({ targetUrl: base, browser, allowPrivateApi: true, vars: { FEATURE: "enabled" }, beforeAdvancedStep: async (_page, step, path) => { calls.push({ action: step.action, path }); } });
  const branch = advanced({ kind: "branch", condition: { source: "variable", name: "FEATURE", operator: "equals", expected: "enabled" }, thenSteps: [baseStep("click", { selector: "#advance" })], elseSteps: [baseStep("click", { selector: "#missing" })] });
  await executeStep(page, branch, context); assert.equal(await page.locator("#count").textContent(), "1"); assert.equal(context.advancedResults[branch.id].details.branch, "then");
  const loop = advanced({ kind: "loop", condition: { source: "element", selector: "#count", operator: "textEquals", expected: "1" }, maxIterations: 3, body: [baseStep("click", { selector: "#advance" })] });
  await executeStep(page, loop, context); assert.equal(context.advancedResults[loop.id].details.iterations, 1);
  await executeStep(page, advanced({ kind: "waitCondition", condition: { source: "element", selector: "#ready", operator: "visible" }, timeoutMs: 2000, pollMs: 50 }), context);
  const exhausted = advanced({ kind: "loop", condition: { source: "variable", name: "FEATURE", operator: "exists" }, maxIterations: 2, body: [baseStep("click", { selector: "#advance" })] });
  await assert.rejects(executeStep(page, exhausted, context), /remained true/); assert.equal(context.advancedResults[exhausted.id].status, "failed"); assert.equal(context.advancedResults[exhausted.id].entries.length, 2);
  await assert.rejects(executeStep(page, advanced({ kind: "waitCondition", condition: { source: "variable", name: "ABSENT", operator: "exists" }, timeoutMs: 100, pollMs: 50 }), context), /timed out/);
  const uploaded = validateRunnerFixture({ name: "CSV roster", fileName: "roster.csv", mimeType: "text/csv", dataBase64: fixture.toString("base64") });
  context.runnerLab = { schemaVersion: 1, fixtures: [{ ...uploaded, id: "fixture-1" }] };
  await executeStep(page, advanced({ kind: "uploadFixture", fixtureId: "fixture-1" }, { selector: "#upload" }), context); assert.equal(await page.locator("#file").textContent(), "roster.csv");
  await assert.rejects(executeStep(page, advanced({ kind: "uploadFixture", fixtureId: "outside-workspace" }, { selector: "#upload" }), context), /not frozen/);
  assert.throws(() => validateRunnerFixture({ name: "bad", fileName: "../../etc/passwd", mimeType: "text/plain", dataBase64: "eA==" }), /safe file/);
  let queried;
  const frozen = await freezeRunnerLabResources({ labRecord: { findMany: async ({ where }) => { queried = where; return [{ id: "fixture-1", data: JSON.stringify(uploaded) }]; } } }, "workspace-1", [advanced({ kind: "branch", condition: { source: "variable", name: "OK", operator: "exists" }, thenSteps: [advanced({ kind: "uploadFixture", fixtureId: "fixture-1" })] })]);
  assert.equal(queried.workspaceId, "workspace-1"); uploaded.dataBase64 = "changed"; assert.equal(frozen.fixtures[0].sha256, createHash("sha256").update(fixture).digest("hex"));
  await executeStep(page, advanced({ kind: "downloadCheck", expectedName: "report.csv", containsText: "Ada", csv: { headers: ["name", "role"], rowCount: 2 }, sha256: createHash("sha256").update(fixture).digest("hex") }, { selector: "#download" }), context);
  await assert.rejects(executeStep(page, advanced({ kind: "downloadCheck", expectedName: "big.txt", maxBytes: 1024 }, { selector: "#big" }), context), /exceeds/);
  const mocks = [{ id: "orders", url: `${base}/orders`, method: "GET", responses: [{ status: 503, body: { state: "retry" } }, { status: 200, body: { state: "ready" } }], expectedCount: 2 }];
  context.networkMockController = await installNetworkMocks(browserContext, mocks);
  assert.equal(await page.evaluate(async () => (await fetch('/orders')).status), 503); assert.deepEqual(await page.evaluate(async () => (await fetch('/orders')).json()), { state: "ready" });
  await executeStep(page, advanced({ kind: "networkAssert", mockId: "orders", count: 2 }), context); context.networkMockController.assertAll();
  await assert.rejects(executeStep(page, advanced({ kind: "networkAssert", mockId: "orders", count: 3 }), context), /expected 3 requests/);
  await page.evaluate(async () => { try { await fetch('/orders'); } catch {} }); assert.throws(() => context.networkMockController.assertAll(), /sequence exhausted/);
  const har = { log: { entries: [{ request: { method: "GET", url: `${base}/replay` }, response: { status: 200, headers: [{ name: "set-cookie", value: "credential=private" }], content: { mimeType: "text/plain", text: "first" } } }, { request: { method: "GET", url: `${base}/replay` }, response: { status: 201, content: { text: "second" } } }] } };
  const imported = importHarMocks(har); assert.equal(imported.length, 1); assert.equal(imported[0].expectedCount, 2); assert.equal(imported[0].responses[0].headers["set-cookie"], undefined);
  const replay = await installNetworkMocks(browserContext, imported); assert.equal(await page.evaluate(async () => (await fetch('/replay')).text()), "first"); assert.equal(await page.evaluate(async () => (await fetch('/replay')).text()), "second"); replay.assertAll();
  assert.throws(() => importHarMocks({ log: { entries: [{ request: { method: "GET", url: `${base}/?token=private` }, response: { status: 200 } }] } }), /sensitive query/);
  assert.throws(() => validateNetworkMocks([{ url: "**/*", responses: [] }]), /1–100/);
  const checked = await installNetworkMocks(browserContext, resolveNetworkMockVariables([{ id: "tenant-request", url: `${base}/graphql`, method: "POST", operationName: "GetOrder", expectedCount: 2, requestAssertions: { headers: { "x-role": "{{ROLE}}" }, json: [{ path: "$.variables.tenant", equals: "own" }] }, body: { ok: true } }], { ROLE: "owner" }));
  assert.equal(await page.evaluate(async () => (await fetch('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-role': 'owner' }, body: JSON.stringify({ operationName: 'GetOrder', variables: { tenant: 'own' } }) })).status), 200);
  await page.evaluate(async () => { try { await fetch('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-role': 'owner' }, body: JSON.stringify({ operationName: 'GetOrder', variables: { tenant: 'other' } }) }); } catch {} }); assert.throws(() => checked.assertAll(), /payload\/header assertion failed/);
  assert.throws(() => importHarMocks({ log: { entries: [{ request: { method: "GET", url: `${base}/auth` }, response: { status: 200, content: { text: JSON.stringify({ access_token: "private" }) } } }] } }), /credentials from HAR response/);
  const actorGroup = advanced({ kind: "actors", actors: [
    { name: "owner", steps: [baseStep("click", { selector: "#set-cookie" }), baseStep("capture", { selector: "#token", capture_name: "TOKEN" }), advanced({ kind: "publish", name: "SHARED", variable: "TOKEN" }), advanced({ kind: "barrier", name: "both-ready", timeoutMs: 2000 })] },
    { name: "guest", steps: [baseStep("assert", { selector: "#cookie", assertion_type: "text_equals", value: "" }), advanced({ kind: "barrier", name: "both-ready", timeoutMs: 2000 }), advanced({ kind: "waitCondition", condition: { source: "variable", name: "SHARED", operator: "equals", expected: "actor-private-value" }, timeoutMs: 1000 })] }
  ] });
  context.networkMockController = undefined; const originalContexts = browser.contexts().length;
  await executeStep(page, actorGroup, context); assert.equal(browser.contexts().length, originalContexts); assert.ok(context.secretValues.includes("actor-private-value")); assert.equal(context.vars.SHARED, undefined); assert.ok(!JSON.stringify(context.advancedResults[actorGroup.id]).includes("actor-private-value"));
  await assert.rejects(executeStep(page, advanced({ kind: "actors", timeoutMs: 1000, actors: [{ name: "one", steps: [advanced({ kind: "barrier", name: "never", timeoutMs: 100 })] }, { name: "two", steps: [] }] }), context), /timed out/); assert.equal(browser.contexts().length, originalContexts);
  assert.ok(calls.some((entry) => entry.path.includes("actor-owner"))); assert.ok(calls.some((entry) => entry.path.includes("iteration-")));
  const matrix = generatePermissionMatrix({ name: "Tenant isolation", identities: [{ name: "owner", headers: { Authorization: "Bearer {{OWNER_TOKEN}}" } }, { name: "viewer", headers: { Authorization: "Bearer {{VIEWER_TOKEN}}" } }], resources: [{ name: "invoice", method: "GET", url: "/tenants/{{TENANT}}/invoice" }], expectations: [{ identity: "owner", resource: "invoice", tenant: "own", status: 200 }, { identity: "owner", resource: "invoice", tenant: "other", status: 403 }, { identity: "viewer", resource: "invoice", tenant: "own", status: [401, 403] }] });
  assert.equal(matrix.steps.length, 3); assert.equal(matrix.steps[1].api.url, "/tenants/other/invoice"); assert.equal(matrix.steps[0].api.headers.Authorization, "Bearer {{OWNER_TOKEN}}");
  assert.throws(() => generatePermissionMatrix({ name: "bad", identities: [{ name: "owner", headers: { Authorization: "Bearer literal-secret" } }], resources: [{ name: "r", method: "GET", url: "/" }], expectations: [{ identity: "owner", resource: "r", status: 200 }] }), /never literal/);
  assert.throws(() => validateAdvancedStep(advanced({ kind: "loop", condition: { source: "variable", name: "OK", operator: "exists" }, maxIterations: 51, body: [] })), /1 and 50/);
  assert.throws(() => validateAdvancedStep(advanced({ kind: "branch", condition: { source: "variable", name: "OK", operator: "exists" }, thenSteps: [baseStep("typo")] })), /Unsupported nested action/);
  assert.throws(() => assertAdvancedExecutionSupport([branch], { executionMode: "private" }), /unsupported/);
  console.log("Runner lab real-browser regression passed: branches, bounded loops, waits, frozen fixtures, bounded downloads, stateful mocks/HAR, isolated actors/barriers, permission matrix, unsupported target rejection.");
} finally { await browser.close(); await new Promise((resolve) => server.close(resolve)); }
