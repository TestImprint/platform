import assert from "node:assert/strict";
import { exportPlaywrightSpec } from "../src/lib/export/playwright.ts";
import { createServer } from "node:http";
import { executeApiStep, validateApiStep, jsonPathValue } from "../src/lib/runner/api-steps.ts";
import { createRunnerContext } from "../src/lib/runner/step-executor.ts";
import { importApiCollection } from "../src/lib/api-import.ts";

const soapBody = '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body><GetOrder>order-123</GetOrder></env:Body></env:Envelope>';
const soapReply = '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body><Order>ready</Order></env:Body></env:Envelope>';
const orderQuery = "query Order($id: ID!) { order(id: $id) { id } }";
let requests = 0;
const server = createServer(async (request, response) => {
  requests++;
  if (request.url === "/other-origin") { response.writeHead(302, { Location: "http://127.0.0.1:1/should-not-run" }); response.end(); return; }
  if (request.url === "/loop") { response.writeHead(302, { Location: "/loop" }); response.end(); return; }
  if (request.url === "/big") { response.end("x".repeat(1024 * 1024 + 1)); return; }
  if (request.url === "/slow") { setTimeout(() => response.end("late"), 300); return; }
  if (request.url === "/soap" || request.url === "/graphql") {
    assert.equal(request.method, "POST");
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url === "/soap") {
      assert.equal(request.headers["content-type"], "text/xml; charset=utf-8");
      assert.equal(request.headers.soapaction, '"urn:GetOrder"');
      assert.equal(body, soapBody);
      response.writeHead(200, { "Content-Type": "text/xml" });
      response.end(soapReply);
    } else {
      assert.equal(request.headers["content-type"], "application/json");
      assert.deepEqual(JSON.parse(body), { query: orderQuery, variables: { id: "order-123" } });
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ data: { order: { id: "order-123" } } }));
    }
    return;
  }
  if (request.url === "/orders" && request.method === "POST") {
    assert.equal(request.headers["content-type"], "application/json");
    assert.equal(request.headers.authorization, "Bearer environment-secret");
    response.writeHead(201, { "Content-Type": "application/json", "Set-Cookie": "session=private-cookie" });
    response.end(JSON.stringify({ id: "order-123", access_token: "captured-secret", echo: "environment-secret", copied: "body-secret", status: "created" })); return;
  }
  if (request.url === "/orders/order-123") assert.equal(request.headers.authorization, "Bearer captured-secret");
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ id: "order-123", active: true, items: [{ name: "item" }] }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const target = `http://127.0.0.1:${server.address().port}`;
const step = (id, api) => ({ id, action: "api", api, selector: "", tag_name: "", timestamp: 0, url: target, source: "test" });
const context = createRunnerContext({ targetUrl: target, allowPrivateApi: true, vars: { API_TOKEN: "environment-secret" }, secretValues: ["environment-secret"] });
try {
  const before = requests;
  await assert.rejects(() => executeApiStep(step("blocked", { method: "GET", url: target }), createRunnerContext()), /private or reserved/);
  assert.equal(requests, before, "private address must be rejected before opening a socket");
  await assert.rejects(() => executeApiStep(step("unresolved", { method: "GET", url: "/orders/{{missing}}" }), context), /unresolved/);
  assert.equal(requests, before, "unresolved URL variables must not be encoded and sent to the server");
  await executeApiStep(step("create", { method: "POST", url: "/orders", headers: { Authorization: "Bearer {{API_TOKEN}}" }, body: '{"password":"body-secret"}', assertions: { status: 201, json: [{ path: "$.status", operator: "equals", value: "created" }], schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } }, captures: [{ name: "orderId", path: "$.id", secret: false }, { name: "accessToken", path: "$.access_token" }] }), context);
  assert.equal(context.vars.orderId, "order-123");
  assert.equal(context.vars.accessToken, "captured-secret");
  const evidence = JSON.stringify(context.apiResults.create);
  for (const secret of ["environment-secret", "captured-secret", "body-secret", "private-cookie"]) assert.equal(evidence.includes(secret), false, `evidence must redact ${secret}`);
  await executeApiStep(step("read", { method: "GET", url: "/orders/{{orderId}}", headers: { Authorization: "Bearer {{accessToken}}" }, assertions: { json: [{ path: "/active", operator: "equals", value: true }, { path: "$.items[0].name", operator: "contains", value: "item" }] } }), context);
  assert.ok(context.apiResults.read.assertions.every((check) => check.passed));
  await executeApiStep(step("soap", {
    method: "POST", url: "/soap", body: soapBody,
    headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '"urn:GetOrder"' },
    assertions: { status: 200 },
  }), context);
  assert.deepEqual(context.apiResults.soap.assertions, [{ label: "HTTP status", passed: true }, { label: "No SOAP Fault", passed: true }]);
  assert.equal(context.apiResults.soap.response.body, soapReply);
  await executeApiStep(step("graphql", {
    method: "POST", url: "/graphql",
    body: JSON.stringify({ query: orderQuery, variables: { id: "{{orderId}}" } }),
    assertions: { status: 200, json: [{ path: "$.data.order.id", operator: "equals", value: "{{orderId}}" }] },
  }), context);
  assert.equal(context.apiResults.graphql.assertions.length, 2);
  assert.ok(context.apiResults.graphql.assertions.every((check) => check.passed));
  await assert.rejects(() => executeApiStep(step("schema-fail", { method: "GET", url: "/orders/order-123", headers: { Authorization: "Bearer {{accessToken}}" }, assertions: { schema: { type: "object", required: ["missing"] } } }), context), /JSON Schema/);
  assert.equal(context.apiResults["schema-fail"].assertions.at(-1).passed, false);
  context.vars.missingCapture = "old-value";
  await assert.rejects(() => executeApiStep(step("capture-fail", { method: "GET", url: "/", captures: [{ name: "missingCapture", path: "$.missing" }] }), context), /Capture/);
  assert.equal(context.vars.missingCapture, undefined, "failed capture must not reuse a value from an earlier step");
  await assert.rejects(() => executeApiStep(step("redirect", { method: "GET", url: "/other-origin", headers: { Authorization: "Bearer {{API_TOKEN}}" } }), context), /Cross-origin/);
  await assert.rejects(() => executeApiStep(step("loop", { method: "GET", url: "/loop" }), context), /Too many/);
  await assert.rejects(() => executeApiStep(step("big", { method: "GET", url: "/big" }), context), /exceeds 1MB/);
  await assert.rejects(() => executeApiStep(step("slow", { method: "GET", url: "/slow", timeoutMs: 100 }), context), /timed out/);
  await assert.rejects(() => executeApiStep(step("aborted", { method: "GET", url: "/slow", timeoutMs: 1000 }), { ...context, signal: AbortSignal.timeout(10) }), /abort/i);
  assert.throws(() => validateApiStep(step("bad-header", { method: "GET", url: target, headers: { Host: "metadata.internal" } })), /reserved/);
  assert.throws(() => validateApiStep(step("remote", { method: "GET", url: target, assertions: { schema: { $ref: "https://untrusted.test/schema" } } })), /local/);
  assert.throws(() => validateApiStep(step("recursive", { method: "GET", url: target, assertions: { schema: { definitions: { a: { $ref: "#/definitions/a" } }, $ref: "#/definitions/a" } } })), /Recursive/);
  assert.equal(jsonPathValue({ items: [{ value: 3 }] }, "$.items[0].value"), 3);
  assert.throws(() => jsonPathValue({}, "__proto__.polluted"), /Unsafe/);
  const imported = importApiCollection(JSON.stringify({ openapi: "3.0.0", servers: [{ url: "https://api.example.test" }], paths: { "/orders/{id}": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Order" } } } } } } } }, components: { schemas: { Order: { type: "object", properties: { id: { type: "string" } } } } } }));
  assert.equal(imported[0].api.url, "https://api.example.test/orders/{{id}}");
  assert.equal(imported[0].api.assertions.schema.type, "object");
  assert.throws(() => importApiCollection(JSON.stringify({ openapi: "3.0.0", paths: { "/": { $ref: "https://remote.test/spec" } } })), /local/);
  const postman = importApiCollection(JSON.stringify({ item: [{ name: "Folder", item: [{ name: "Request", request: { method: "POST", url: "https://api.example.test/orders", header: [{ key: "Authorization", value: "Bearer do-not-import" }], body: { mode: "raw", raw: "{}" } } }] }] }));
  assert.equal(postman[0].api.headers.Authorization, undefined);
  assert.equal(postman[0].api.method, "POST");
  console.log("API request checks passed: status/JSON/schema, raw SOAP XML, GraphQL over HTTP, captures, redaction, imports, redirects, private targets, limits and timeout.");
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

assert.throws(() => exportPlaywrightSpec("API export", [{ action: "api" }]), /API request steps require/);
assert.match(exportPlaywrightSpec("Browser export", [{ action: "assert", selector: "#success" }]), /not.toHaveCount\(0\)/);
