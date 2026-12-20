import assert from "node:assert/strict";
import { QaseError } from "../src/server/integrations/qase.ts";
import { qaseSyncClient } from "../src/server/integrations/qase-sync.ts";

const token = "fixture-secret-never-expose";
const success = result => Response.json({ status: true, result });
const remoteError = status => Response.json({ status: false, errorMessage: token }, { status });
const page = (entities, total = entities.length) => success({ total, count: entities.length, entities });
const caseFields = [
  { slug: "priority", options: [{ id: 21, slug: "high" }, { id: 22, slug: "medium" }, { id: 23, slug: "low" }] },
  { slug: "status", options: [{ id: 30, slug: "actual" }, { id: 31, slug: "draft" }, { id: 32, slug: "deprecated" }] },
];

function fixture(handler) {
  const calls = [];
  const client = qaseSyncClient(" shop ", token, async (input, init) => {
    const url = new URL(input);
    const call = { path: url.pathname, query: Object.fromEntries(url.searchParams), method: init.method,
      body: init.body && JSON.parse(init.body) };
    calls.push({ ...call, url, init });
    return handler(call);
  });
  return { client, calls, writes: () => calls.filter(call => call.method !== "GET") };
}
function failed(definite) {
  return error => {
    assert.ok(error instanceof QaseError);
    assert.ok(!error.message.includes(token));
    if (definite !== undefined) assert.equal(error.definite, definite);
    return true;
  };
}

// Short pages, overlapping suite/case numbers, nested suites and non-default field IDs.
const suites = [
  { id: 1, parent_id: null, title: "Checkout", description: "Web" },
  { id: 2, parent_id: 1, title: "Cart", preconditions: "Signed in" },
];
const cases = [
  { id: 1, suite_id: 2, title: "Coupon", priority: 21, status: 30, tags: [{ title: " e2e " }, "eu"],
    custom_fields: [{ id: 1, value: "retained" }], steps: [
      { action: "Apply", position: 2, expected_result: "Discount" },
      { action: "Enter code", position: 1, expected_result: null },
    ] },
  { id: 2, title: "Legacy", status: 32, priority: 23, steps: [{ action: "Parent", steps: [{ action: "Child" }] }] },
  { id: 3, title: "Shared", steps: [{ shared_step_hash: "shared", action: "Check inventory" }] },
  { id: 4, title: "Gherkin", steps_type: "gherkin", steps: [
    { action: "  ", value: "Given a new customer", steps: [
      { value: "When I register" },
      { action: "Then I can sign in", value: "Unused text", expected_result: "Account active" },
    ] },
  ] },
  { id: 5, title: "Data", steps: [{ action: "Enter", data: "Code" }] },
  { id: 6, title: "Attached", steps: [{ action: "Scan", attachments: [{ id: 8 }] }] },
  { id: 7, title: "Custom", status: 200 },
];
const workspace = fixture(({ path, method, query, body }) => {
  if (path === "/v1/system_field") return success(caseFields);
  const [, , kind, code, number] = path.split("/");
  if (code !== "SHOP" || !["suite", "case"].includes(kind)) return remoteError(404);
  const data = kind === "suite" ? suites : cases;
  if (method === "GET" && !number) {
    const offset = Number(query.offset);
    return page(data.slice(offset, offset + (kind === "suite" ? 1 : 4)), data.length);
  }
  const current = data.find(item => item.id === Number(number));
  if (method === "GET") return current ? success(current) : remoteError(404);
  if (method === "POST" && !number) {
    const id = data.length + 1;
    data.push({ ...body, id });
    return success({ id });
  }
  if (method === "PATCH" && current) {
    Object.assign(current, body);
    return success({ id: current.id });
  }
  return remoteError(400);
});
const { client, calls, writes } = workspace;
const catalog = await client.list();
assert.equal(catalog.items.length, 9);
assert.ok(catalog.warnings.some(text => text.includes("Custom fields")));
assert.deepEqual(calls.filter(c => c.query.limit).map(c => [c.path, c.query]), [
  ["/v1/suite/SHOP", { offset: "0", limit: "100" }], ["/v1/suite/SHOP", { offset: "1", limit: "100" }],
  ["/v1/case/SHOP", { offset: "0", limit: "100" }], ["/v1/case/SHOP", { offset: "4", limit: "100" }],
]);
const [root, child, coupon, legacy, shared, gherkin] = catalog.items;
assert.deepEqual(child, { kind: "suite", id: "2", parentId: "1", title: "Cart", description: null });
assert.deepEqual(coupon, { kind: "case", id: "1", parentId: "2", title: "Coupon", description: null,
  status: "active", priority: "high", tags: ["e2e", "eu"], steps: [
    { instruction: "Enter code", expectedResult: null }, { instruction: "Apply", expectedResult: "Discount" },
  ] });
assert.equal(legacy.status, "archived");
assert.equal(legacy.steps[1].instruction, "Child");
assert.equal(shared.steps.length, 1);
assert.deepEqual(gherkin.steps, [
  { instruction: "Given a new customer", expectedResult: null },
  { instruction: "When I register", expectedResult: null },
  { instruction: "Then I can sign in", expectedResult: "Account active" },
]);
for (const item of catalog.items.slice(3)) {
  assert.ok(item.pushBlocked);
  await assert.rejects(client.update({ ...item, title: "Changed", pushBlocked: undefined }, item), failed(true));
}
assert.equal(writes().length, 0);

const moved = await client.update({ ...child, parentId: null }, child);
assert.equal(moved.parentId, null);
assert.deepEqual(writes().at(-1).body, { parent_id: null });
const created = await client.create({ ...root, id: "local-id", title: "Gift", parentId: "1" });
assert.equal(created.id, "3");
assert.deepEqual(writes().at(-1).body, { parent_id: 1, title: "Gift", description: "Web" });
const copy = await client.create({ ...coupon, parentId: created.id, id: "any-local-id", status: "draft" });
assert.deepEqual(copy, { ...coupon, status: "draft", parentId: "3", id: "8" });
assert.deepEqual(writes().at(-1).body, { title: "Coupon", suite_id: 3, status: 31, priority: 21, tags: ["e2e", "eu"],
  steps: [{ action: "Enter code", expected_result: "" }, { action: "Apply", expected_result: "Discount" }] });
const revision = await client.update({ ...coupon, id: "local-id", title: "New coupon" }, coupon);
assert.deepEqual(revision, { ...coupon, title: "New coupon" });
assert.deepEqual(writes().at(-1).body, { title: "New coupon" });
assert.equal(cases[0].custom_fields[0].value, "retained");
const cleared = await client.update({ ...revision, priority: "low", status: "archived", steps: [], tags: [], parentId: "1" }, revision);
assert.equal(cleared.priority, "low");
assert.deepEqual(writes().at(-1).body, { suite_id: 1, steps: [], tags: [], status: 32, priority: 23 });
assert.deepEqual(writes().map(({ method, path }) => [method, path]), [
  ["PATCH", "/v1/suite/SHOP/2"], ["POST", "/v1/suite/SHOP"], ["POST", "/v1/case/SHOP"],
  ["PATCH", "/v1/case/SHOP/1"], ["PATCH", "/v1/case/SHOP/1"],
]);
assert.equal(calls.filter(({ path }) => path === "/v1/system_field").length, 1);
for (const { url, init } of calls) {
  assert.equal(url.origin, "https://api.qase.io");
  assert.equal(init.redirect, "error");
  assert.equal(init.headers.Token, token);
  assert.ok(init.signal instanceof AbortSignal);
  assert.ok(!url.href.includes(token) && !init.body?.includes(token));
}

cases[0].title = "Concurrent change";
await assert.rejects(client.update({ ...cleared, title: "Local change" }, cleared), failed(true));
await assert.rejects(client.update(coupon, undefined), failed(true));
await assert.rejects(client.update({ ...cleared, parentId: null }, cleared), failed(true));
await assert.rejects(client.create({ ...coupon, priority: "critical" }), failed(true));
await assert.rejects(client.create({ ...root, title: "x".repeat(201) }), failed(true));
await assert.rejects(client.create({ ...root, parentId: "../1" }), failed(true));
assert.equal(writes().length, 5);

const fallback = fixture(({ path }) => {
  if (path === "/v1/system_field") return remoteError(403);
  return page(path.includes("/case/") ? [{ id: 1, title: "Case", priority: 1, status: 1 }] : []);
});
const defaults = await fallback.client.list();
assert.ok(defaults.warnings.length);
assert.equal(defaults.items[0].priority, "high");
assert.equal(defaults.items[0].status, "draft");
for (const entities of [
  [{ id: 1, title: "Cycle", parent_id: 1 }], [{ id: 1, title: "Missing", parent_id: 9 }],
  [suites[0], suites[0]], [{ id: 1, title: token }],
  Array.from({ length: 13 }, (_, i) => ({ id: i + 1, title: "Deep", parent_id: i || null })),
]) {
  const bad = fixture(({ path }) => path.includes("/suite/") ? page(entities) : page([]));
  await assert.rejects(bad.client.list(), failed());
}
for (const total of [1, 1_001]) await assert.rejects(fixture(() => page([], total)).client.list(), failed());

// A failed receipt/readback must never turn into a second create or a definitive rejection.
for (const reply of [
  () => { throw new Error(token); }, () => remoteError(503), () => success({}), () => success({ id: 4 }),
]) {
  const unknown = fixture(({ method }) => method === "POST" ? reply() : remoteError(404));
  await assert.rejects(unknown.client.create(root), failed(false));
  assert.equal(unknown.writes().length, 1);
}
const rejected = fixture(() => remoteError(422));
await assert.rejects(rejected.client.create(root), failed(true));
assert.equal(rejected.writes().length, 1);
const stale = fixture(() => remoteError(503));
await assert.rejects(stale.client.update({ ...root, title: "Edited" }, root), failed(true));
assert.equal(stale.writes().length, 0);
const drift = fixture(({ method }) => success(method === "POST" ? { id: 8 } : { id: 8, title: "Changed in Qase" }));
assert.deepEqual(await drift.client.create(root), {
  kind: "suite", id: "8", title: "Changed in Qase", description: null, parentId: null,
});
console.log("Qase sync adapter passed paging, hierarchy, field discovery, partial updates and unconfirmed writes with mocked HTTP.");
