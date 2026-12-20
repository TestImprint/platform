import assert from "node:assert/strict";
import { qaseClient, QaseError } from "../src/server/integrations/qase.ts";

const token = "fixture-token-never-expose";
const detail = "remote-error-never-expose";
const success = (result) => Response.json({ status: true, result });
const example = {
  id: 7, title: " Check out ", description: "Shop\r\nwith a coupon",
  preconditions: "Cart has an item", postconditions: "Clear the cart",
  priority: 1, status: 0, tags: [{ internal_id: 5, title: " smoke " }, { title: "smoke" }, { title: "payment" }],
  steps: [
    { position: 2, action: "Confirm", expected_result: "Payment accepted" },
    { position: 1, action: "Enter code", data: "SAVE", steps: [
      { action: "Apply", expected_result: " Discount shown " },
      { action: "Check total", expected_result: null },
    ] },
  ],
};
const expected = {
  externalId: "qase:SHOP:7", title: "Check out", priority: "high", status: "active",
  description: "Shop\nwith a coupon\n\nPreconditions: Cart has an item\n\nPostconditions: Clear the cart",
  tags: ["smoke", "payment"],
  steps: [
    { position: 0, qaseDepth: 0, instruction: "Enter code\nData: SAVE", expectedResult: null },
    { position: 1, qaseDepth: 1, instruction: "Apply", expectedResult: "Discount shown" },
    { position: 2, qaseDepth: 1, instruction: "Check total", expectedResult: null },
    { position: 3, qaseDepth: 0, instruction: "Confirm", expectedResult: "Payment accepted" },
  ],
};
const requests = [];
const responses = [
  { code: "SHOP", title: "Storefront", counts: { cases: 102 } },
  { total: 102, filtered: 15, count: 1, entities: [example] },
  example,
  { total: 2, entities: [{ id: 8, title: "Cart" }, { id: 9, title: "Refund", priority: 3, tags: ["returns"] }] },
  { case_id: 7, hash: "result_1" },
  { hash: "result_2" },
];
const client = qaseClient(" shop ", token, async (url, init) => {
  requests.push({ url: new URL(url), ...init });
  return success(responses.shift());
});
assert.deepEqual(await client.verify(), { code: "SHOP", title: "Storefront" });
const search = "cart & #2/円?offset=0";
assert.deepEqual(await client.listCases({ offset: 14, limit: 1, search }), { total: 15, cases: [{ id: 7, data: expected }] });
assert.deepEqual(await client.getCase(7), expected);
const unfiltered = await client.listCases({ offset: 0, limit: 100, search: "   " });
assert.equal(unfiltered.total, 2);
assert.deepEqual(unfiltered.cases[0].data, {
  externalId: "qase:SHOP:8", title: "Cart", description: null, priority: "medium", status: "active", tags: [], steps: [],
});
assert.equal(unfiltered.cases[1].data.priority, "low");
assert.deepEqual(unfiltered.cases[1].data.tags, ["returns"]);
assert.deepEqual(await client.publishResult(21, 7, "passed"), { hash: "result_1" });
assert.deepEqual(await client.publishResult(21, 7, "failed"), { hash: "result_2" });
assert.deepEqual(requests.map(({ method, url }) => [method, url.pathname]), [
  ["GET", "/v1/project/SHOP"], ["GET", "/v1/case/SHOP"], ["GET", "/v1/case/SHOP/7"],
  ["GET", "/v1/case/SHOP"], ["POST", "/v1/result/SHOP/21"], ["POST", "/v1/result/SHOP/21"],
]);
for (const { url, headers, signal, redirect, method, body } of requests) {
  assert.equal(url.origin, "https://api.qase.io");
  assert.ok(!url.href.includes(token));
  assert.equal(headers.Token, token);
  assert.equal(headers.Accept, "application/json");
  assert.equal(redirect, "error");
  assert.ok(signal instanceof AbortSignal);
  if (method === "GET") assert.equal(body, undefined);
  else assert.equal(headers["Content-Type"], "application/json");
}
assert.deepEqual(Object.fromEntries(requests[1].url.searchParams), { offset: "14", limit: "1", search });
assert.deepEqual(Object.fromEntries(requests[3].url.searchParams), { offset: "0", limit: "100" });
assert.deepEqual(JSON.parse(requests[4].body), { case_id: 7, status: "passed" });
assert.deepEqual(JSON.parse(requests[5].body), { case_id: 7, status: "failed" });

function safeError(definite, stopBatch = false) {
  return (error) => {
    assert.ok(error instanceof QaseError);
    assert.equal(error.definite, definite);
    assert.equal(error.stopBatch, stopBatch);
    for (const secret of [token, detail]) {
      assert.ok(!error.message.includes(secret));
      assert.ok(!JSON.stringify(error).includes(secret));
    }
    return true;
  };
}
for (const code of ["X", "ABC123", "ABCDEFGHIJK", "../TEST", "AA?x", "abc/def", "ÅB"]) {
  assert.throws(() => qaseClient(code, token), safeError(true));
}
for (const bad of ["", " ", token + "\r\nX-A: header", "x".repeat(2049)]) {
  assert.throws(() => qaseClient("AB", bad), safeError(true));
}
for (const id of [0, -1, NaN, 3.1, 2_147_483_648, Number.MAX_SAFE_INTEGER + 1, "4"]) {
  await assert.rejects(client.getCase(id), safeError(true));
  await assert.rejects(client.publishResult(id, 7, "passed"), safeError(true));
  await assert.rejects(client.publishResult(21, id, "failed"), safeError(true));
}
for (const [offset, limit] of [[-1, 1], [0, 0], [0, 101], [100001, 10], [1.5, 1]]) {
  await assert.rejects(client.listCases({ offset, limit }), safeError(true));
}
await assert.rejects(client.publishResult(21, 7, "blocked"), safeError(true));
await assert.rejects(client.listCases({ limit: 20, offset: 0, search: "x".repeat(201) }), safeError(true));
assert.equal(requests.length, 6, "invalid inputs must fail before any HTTP request");

const withResponse = (response) => qaseClient("SHOP", token, async () => response);
const gherkin = withResponse(success({
  id: 17, title: "Account", steps_type: "gherkin",
  steps: [
    { value: " Given a new customer ", steps: [
      { action: "  ", value: "When I register", data: "Trial" },
      { value: "Then I can sign in", expected_result: "Account active" },
    ] },
    { steps: [{ action: "Open profile", value: "Unused text" }] },
    { action: "Save", value: { ignored: true } },
  ],
}));
assert.deepEqual((await gherkin.getCase(17)).steps, [
  { position: 0, qaseDepth: 0, instruction: "Given a new customer", expectedResult: null },
  { position: 1, qaseDepth: 1, instruction: "When I register\nData: Trial", expectedResult: null },
  { position: 2, qaseDepth: 1, instruction: "Then I can sign in", expectedResult: "Account active" },
  { position: 3, qaseDepth: 0, instruction: "Open profile", expectedResult: null },
  { position: 4, qaseDepth: 0, instruction: "Save", expectedResult: null },
]);
const short = qaseClient("SHOP", "xy", async () => success({ code: "SHOP", title: "Galaxy" }));
assert.equal((await short.verify()).title, "Galaxy");
await assert.rejects(withResponse(success({ code: "SHOP", title: "Store " + token })).verify(), safeError(false));
await assert.rejects(withResponse(success({ ...example, steps: [{ action: "Enter " + token }] })).getCase(7), safeError(false));
await assert.rejects(withResponse(success({ code: "OTHER", title: detail })).verify(), safeError(false));
await assert.rejects(withResponse(success({ ...example, id: 8 })).getCase(7), safeError(false));
await assert.rejects(withResponse(success({ total: 1, entities: [{ id: 7 }] })).listCases({ limit: 1, offset: 0 }), safeError(false));

// A dropped response might follow a successful write. Never retry inside the adapter.
async function checkFailure(transport, definite, stopBatch = false) {
  let sends = 0;
  const publisher = qaseClient("SHOP", token, async () => { sends++; return transport(); });
  await assert.rejects(publisher.publishResult(21, 7, "failed"), safeError(definite, stopBatch));
  assert.equal(sends, 1);
}
for (const status of [400, 401, 403, 404, 422, 429, 302, 408, 409, 500, 503]) {
  await checkFailure(() => new Response(detail + token, { status, statusText: detail }),
    [400, 401, 403, 404, 422, 429].includes(status), [401, 403, 429].includes(status));
}
await checkFailure(() => Response.json({ status: false, errorMessage: detail + token }), true);
await checkFailure(() => { throw new Error(detail + token); }, false);
await checkFailure(() => new Response(detail + token), false);
await checkFailure(() => success({ case_id: 8, hash: "abc" }), false);
await checkFailure(() => success({ hash: "" }), false);
await checkFailure(() => success({ hash: token }), false);
await checkFailure(() => new Response(null, { status: 204 }), false);
await checkFailure(() => new Response("{}", { headers: { "Content-Length": "9000000" } }), false);
let cancelled = false;
await checkFailure(() => new Response(new ReadableStream({
  pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
  cancel() { cancelled = true; },
})), false);
assert.equal(cancelled, true, "chunked responses must stop at the size limit");
console.log("Qase adapter passed project, case, delivery and error checks with mocked HTTP.");
