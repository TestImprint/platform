import assert from "node:assert/strict";
import { reviewSteps } from "../src/lib/run-review.ts";

function example(definitions) {
  const steps = definitions.map((step, index) => ({ id: "action_" + index, selector: "", ...step }));
  const results = steps.map(({ action, selector, id }, stepIndex) => ({
    stepIndex, stepId: id, action, selector, status: "passed", duration: 100,
  }));
  return { results, raw: JSON.stringify({ steps }) };
}

const store = example([
  { action: "navigate", selector: "body", text_content: "Open shop" },
  { action: "input", selector: "#username", value: "test-shopper" },
  { action: "input", selector: "#password", value: "{{DEMO_PASSWORD}}", sensitive: true },
  { action: "click", selector: "#login-button", text_content: "Sign in" },
  { action: "click", selector: '[data-test="add-to-cart-bag"]', text_content: "Add bag" },
  { action: "assert", selector: "#products", assertion_type: "count", value: "1" },
  { action: "click", selector: "#checkout" },
  { action: "input", selector: '[data-test="firstName"]', value: "Taylor" },
  { action: "click", selector: "#continue" },
  { action: "assert", selector: "#error", assertion_type: "visible", value: "Error: Postal Code is required",
    text_content: "Missing postal code blocks checkout" },
  { action: "assert", selector: "#firstName", assertion_type: "value_equals", value: "Taylor" },
  { action: "input", selector: "#postalCode", value: "12345" },
  { action: "assert", selector: "#checkout-summary", assertion_type: "visible" },
  { action: "assert", selector: "#error", assertion_type: "absent" },
  { action: "assert", selector: "#total", assertion_type: "text_equals", value: "Total: $43.18" },
  { action: "click", selector: "#finish" },
  { action: "assert", selector: "#cart", assertion_type: "count", value: "0" },
]);
const rows = reviewSteps(store.results, store.raw);
assert.deepEqual([...new Set(rows.map(row => row.phase))],
  ["Sign in", "Edit cart", "Checkout details", "Order review", "Confirmation & reset"]);
assert.equal(rows.filter(row => row.isCheck).length, 7);
assert.equal(rows[5].expected, "Exactly 1 matching element");
assert.equal(rows[7].label, "Enter first name");
assert.equal(rows[9].label, "Missing postal code blocks checkout");
assert.equal(rows[9].expected, "Visible text “Error: Postal Code is required”");
assert.equal(rows[9].step.status, "passed");
assert.equal(rows[10].expected, "Field value matches the configured input");
assert.equal(rows[12].expected, "Element is visible");
assert.equal(rows[13].expected, "No matching element");
assert.equal(rows[14].expected, "Exact text “Total: $43.18”");
assert.equal(rows[16].expected, "Exactly 0 matching elements");
assert.doesNotMatch(JSON.stringify(rows), /Taylor|12345|test-shopper|DEMO_PASSWORD/);

// Missing, stale or malformed definitions cannot supply evidence. Partial
// results use the recorded index even when the first returned row is step 10.
const failed = { ...store.results[9], status: "failed" };
assert.equal(reviewSteps([failed], store.raw)[0].expected, rows[9].expected);
assert.equal(reviewSteps([failed], store.raw)[0].step, failed);
for (const raw of [null, "{", "null", '{"steps":[null]}', '{"steps":"corrupt"}']) {
  assert.equal(reviewSteps([failed], raw)[0].expected, null);
}
for (const overrides of [{ stepId: "wrong" }, { stepId: undefined }, { stepIndex: 7 }, { action: "click" }]) {
  const [stale] = reviewSteps([{ ...failed, ...overrides }], store.raw);
  assert.equal(stale.expected, null);
  assert.doesNotMatch(stale.label, /postal code/i);
}

const mixed = example([
  { action: "assertion", selector: "body", assertion_type: "contains_text", text_content: "Example Domain" },
  { action: "assert", selector: "#loader" },
  { action: "assert", selector: "#blank", assertion_type: "text_equals", value: "" },
  { action: "assert", assertion_type: "url", value: "/done" },
  { action: "api", api: { method: "GET", assertions: { status: 204 } } },
  { action: "api", api: { method: "POST" } },
  { action: "mobile", mobile: { command: "assert", assertion: { kind: "visible" } } },
  { action: "mobile", mobile: { command: "tap" } },
  { action: "advanced", advanced: { kind: "networkAssert", count: 1 } },
]);
mixed.results[0].action = "assert";
const checked = reviewSteps(mixed.results, mixed.raw);
assert.equal(checked[0].label, "Page contains “Example Domain”");
assert.deepEqual(checked.map(row => row.isCheck), [true, true, true, true, true, false, true, false, true]);
assert.deepEqual(checked.slice(0, 5).map(row => row.expected), [
  "Text contains “Example Domain”", "Element exists", "Empty text", "URL contains “/done”", "HTTP status 204",
]);

const hidden = example([
  { action: "input", selector: "#name", value: "private-name", text_content: "private-name" },
  { action: "assert", selector: "body", assertion_type: "visible", value: "Welcome private-name" },
  { action: "assert", selector: "#summary", assertion_type: "visible", value: "{{MY_SECRET}}" },
  { action: "assert", selector: "#password", assertion_type: "text_equals", value: "protected-string" },
  { action: "assert", selector: "body", sensitive: true, text_content: "hide-title", value: "hide-value" },
  { action: "click", selector: "button", text_content: "Authorization: Bearer private-key" },
  { action: "assert", assertion_type: "url", value: "/dashboard?code=private-code" },
  { action: "mobile", mobile: { command: "type", secret: true, value: "private-mobile" } },
]);
assert.doesNotMatch(JSON.stringify(reviewSteps(hidden.results, hidden.raw)), /private-|hide-title|hide-value|protected-string|MY_SECRET/);
assert.deepEqual(reviewSteps([], null), []);
const long = example(Array.from({ length: 35 }, () => ({ action: "click", selector: "#next" })));
assert.equal(new Set(reviewSteps(long.results, long.raw).map(row => row.phase)).size, 3);
console.log("Run review passed for grouped intent, checks, identity, privacy and legacy executions.");

// The actual value comes from the capture, and only when the capture can tell.
{
  const { capturedActual } = await import("../src/lib/run-review.ts");
  const node = { id: "n", tag: "p", attrs: {}, style: {}, children: [], rect: { x: 0, y: 0, width: 10, height: 10 }, text: "$24.00" };
  const snapshot = { kind: "dom", url: "https://shop.test/cart", nodes: [node], targetNodeIds: ["n"] };
  const row = (expected, step = {}) => ({ isCheck: true, expected, step: { selector: "#total", errorMessage: null, ...step } });
  assert.equal(capturedActual(row("Exact text “$30.00”"), snapshot), "$24.00");
  assert.equal(capturedActual(row("Exact text “$30.00”"), { ...snapshot, targetNodeIds: [] }), "No matching element in the capture");
  assert.equal(capturedActual(row("URL contains “/done”", { selector: "body" }), snapshot), "https://shop.test/cart (query and hash not captured)");
  assert.equal(capturedActual(row("Exactly 3 matching elements", { errorMessage: "Expected count 3, got 1" }), snapshot), "1 matching element");
  assert.equal(capturedActual(row("Configured element count"), snapshot), null);
  assert.equal(capturedActual(row("Element is visible"), { ...snapshot, nodes: [{ ...node, rect: { ...node.rect, height: 0 } }] }), "Element is hidden");
  assert.equal(capturedActual(row("HTTP status 200", { selector: "" }), snapshot), null);
  assert.equal(capturedActual(row("Element exists"), { ...snapshot, kind: "native", targetNodeIds: [] }), null);
  assert.equal(capturedActual({ ...row(null), isCheck: false }, snapshot), null);

  // The runner reads rendered text, which usually sits in nested elements.
  const box = { x: 0, y: 0, width: 10, height: 10 };
  const nested = { ...snapshot, nodes: [
    { ...node, text: "Total:", children: ["Total: ", { ref: "b" }, { ref: "h" }] },
    { id: "b", tag: "b", attrs: {}, style: {}, children: ["$24.00"], rect: box, text: "$24.00" },
    { id: "h", tag: "i", attrs: {}, style: { display: "none" }, children: ["hidden"], rect: box, text: "hidden" },
  ] };
  assert.equal(capturedActual(row("Exact text “Total: $30.00”"), nested), "Total: $24.00");
  const hidden = { ...snapshot, nodes: [{ ...node, text: "Saved", children: ["Saved"], style: { visibility: "hidden" } }] };
  assert.equal(capturedActual(row("Visible text “Saved”"), hidden), "Element is hidden");
  assert.equal(capturedActual(row("Element is visible"), hidden), "Element is hidden");
  // Playwright-only selectors cannot be resolved by the capture.
  for (const selector of ["text=Pay now", "//button", "button:has-text('Pay')", "#a >> b"])
    assert.equal(capturedActual(row("Exact text “Pay”", { selector }), { ...snapshot, targetNodeIds: [] }), null, selector);
  assert.equal(capturedActual(row("URL contains the configured text"), snapshot), "https://shop.test/cart (query and hash not captured)");
}
