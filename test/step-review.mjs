import assert from "node:assert/strict";
import { builtInAddons, reviewRulesFromAddons } from "../src/lib/addons.ts";
import { reviewSteps } from "../src/lib/step-review.ts";

const all = reviewRulesFromAddons(builtInAddons.map(manifest => ({ manifest, enabled: true })));
const click = { action: "click", timestamp: 1000, url: "https://example.test", selector: "#target" };
const next = { ...click, timestamp: 2000 };
const check = { action: "assert", selector: "#receipt" };
const kinds = (steps, rules = all, complete = false) => reviewSteps(steps, rules, complete).map(n => [n.kind, n.index]);
assert.deepEqual(kinds([click, next]), [["repeat", 1]]);
assert.deepEqual(kinds([click, next], {}, true), []);
assert.deepEqual(kinds([click, next], { repeatClicks: { windowMs: 999 } }), []);
for (const changed of [{ timestamp: 999 }, { timestamp: 2001 }, { sensitive: true },
  { url: "https://example.test/other" }, { selector: "#not-target" }, { action: "input" },
  { executionContext: { tab: "popup" } }, { executionContext: { framePath: ["iframe"] } }]) {
  assert.deepEqual(kinds([click, { ...next, ...changed }]), []);
}
assert.deepEqual(kinds([{ ...click, sensitive: true }, next]), []);
assert.deepEqual(kinds([click, next, check], all, true), [["repeat", 1]]);
assert.deepEqual(kinds([check, click], all, true), [["assertion", 1]]);
assert.deepEqual(kinds([check, click], { assertionCoach: { checkAfterLastAction: false } }, true), []);
assert.deepEqual(kinds([{ action: "api" }, { action: "wait" }], all, true), []);
assert.deepEqual(kinds([click, { action: "wait" }], all, true), [["assertion", 0]]);
const target = { action: "navigate", value: "http://hidden:secret@shop.test/checkout?token=secret" };
assert.deepEqual(kinds([click, target, target]), [["hostname", 1], ["http", 1]]);
assert.deepEqual(kinds([click, target], { navigationWatch: { warnOnHttp: false, warnOnHostChange: true } }), [["hostname", 1]]);
assert.deepEqual(kinds([click, target], { navigationWatch: { warnOnHttp: true, warnOnHostChange: false } }), [["http", 1]]);
assert.deepEqual(kinds([click, { ...target, executionContext: { tab: "other" } }, next]), [["http", 1]]);
assert.deepEqual(kinds([click, { ...target, value: "https://{{HOST}}" }, { ...target, value: "http://[" }]), []);
assert.deepEqual(kinds([click, { ...target, sensitive: true }]), []);
assert.doesNotMatch(JSON.stringify(reviewSteps([click, next, target], all, true)), /secret|hidden|shop.test|checkout|#target/);
console.log("Step review passed for duplicate timing, browser context, navigation changes, assertion modes and sensitive fields.");
