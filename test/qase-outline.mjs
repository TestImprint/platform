import assert from "node:assert/strict";
import { outline, outlineGroups, withoutStep } from "../src/components/qase/outline.ts";

const check = 'Expect "poll toBe"';
const list = (...names) => names.map((instruction, position) => ({
  id: String(position), position, instruction, expectedResult: null, qaseDepth: null,
}));
const legacy = list("Before Hooks", "beforeEach hook", ...Array(17).fill(check),
  "After Hooks", "afterEach hook", 'Expect "one"', 'Expect "two"', 'Expect "three"');
const grouped = outline(legacy);
assert(grouped.legacy && grouped.automation);
assert.deepEqual(outlineGroups(grouped.roots).map(group => group.length), [1, 17, 1]);
assert.equal(grouped.roots[0].children[0].index, 1);
assert.equal(grouped.roots.at(-1).children[0].children.length, 3);
assert(legacy.every(s => s.qaseDepth === null));
const flatten = nodes => nodes.flatMap(n => [n.step, ...flatten(n.children)]);
assert.deepEqual(flatten(grouped.roots), legacy);

const mixed = list("After Hooks", "afterEach hook", check, "Sign out", check, check, "Sign out");
mixed[5].expectedResult = "Panel closes";
assert.equal(outline(mixed).roots.length, 6);
assert(outlineGroups(outline(mixed).roots).every(group => group.length === 1));
const regular = outline(list("Open order", "Open order", "Check the status"));
assert(!regular.automation);
assert.equal(outlineGroups(regular.roots).length, 3);

const recorded = list("A", "B", "C", "D", "E", "F", "G")
  .map((row, i) => ({ ...row, qaseDepth: [0, 0, 1, 2, 1, 0, null][i] }));
assert.deepEqual(flatten(outline(recorded).roots), recorded);
assert.equal(outline(recorded).roots[1].children[0].children[0].step.id, "3");
assert.deepEqual(withoutStep(recorded, "1").map(s => s.qaseDepth), [0, 0, 1, 0, 0, null]);
assert.deepEqual(withoutStep(recorded, "2").map(s => s.qaseDepth), [0, 0, 1, 1, 0, null]);
assert.equal(recorded[3].qaseDepth, 2);
const flat = legacy.map(s => ({ ...s, qaseDepth: 0 }));
assert(!outline(flat).legacy);
assert.equal(outline(flat).roots.length, flat.length, "Confirmed top-level steps must never have inferred parents");
console.log("Qase outline passed for manual cases, legacy hooks, nested steps, consecutive checks and parent deletion.");
