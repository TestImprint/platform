import assert from "node:assert/strict";
import { LocalSyncError, parseLocal, writeLocal } from "../src/server/integrations/local-sync.ts";
import { parseJUnitXml } from "../src/lib/reports/junit.ts";

const read = (format, files) => parseLocal(format, files).items;
const file = (path, content) => ({ path, content });
const suite = (id, title, parentId = null) => ({ kind: "suite", id, title, parentId, description: null });
const example = (id, title, parentId = null) => ({
  kind: "case", id, title, parentId, description: "Description", priority: "critical", status: "active", tags: ["checkout", "fast"],
  steps: [{ instruction: "Open the store", expectedResult: "Item in stock" }, { instruction: "Buy", expectedResult: null }],
});
const rejected = fn => assert.throws(fn, LocalSyncError);
const changed = (items, id, fields) => items.map(item => item.id === id ? { ...item, ...fields } : item);
const stripPath = ({ file: _path, ...item }) => item;
const sorted = items => items.map(stripPath).sort((a, b) => a.id.localeCompare(b.id));

const edge = 'check " \\ & < > \t\n */ \u2028 <!-- not an XML comment --> \u2029';
const starter = [
  { ...suite("ti-root", "Billing"), description: edge },
  suite("ti-card", "Payment", "ti-root"),
  suite("ti-type", "Card", "ti-card"),
  suite("ti-empty", "No cases yet"),
  example("ti-case1", "Instant", "ti-root"),
  example("ti-case2", "Instant", "ti-card"),
  { ...example("ti-case3", edge, "ti-type"), description: edge, steps: [{ instruction: edge, expectedResult: edge }] },
  example("ti-loose", "Ungrouped"),
];
for (const format of ["playwright", "cypress", "junit", "xunit"]) {
  const first = writeLocal(format, [], starter);
  assert.equal(first.length, 1);
  const text = first[0].content;
  const parsed = read(format, first);
  assert.deepEqual(sorted(parsed), sorted(starter));
  const withoutExportTime = text => text.replace(/ run-date="[\d-]+" run-time="[\d:]+"/g, "");
  assert.equal(withoutExportTime(writeLocal(format, first, parsed)[0].content), withoutExportTime(text), "repeated export should keep stable definitions");
  assert.equal(text.match(/testimprint:v1 /g).length, starter.length);
  if (format === "playwright" || format === "cypress") {
    assert.equal(text.match(format === "playwright" ? /test\.skip\(/g : /it\.skip\(/g).length, 4);
    assert.equal(text.match(/throw new Error\("TODO:/g).length, 4);
  } else if (format === "junit") {
    const report = parseJUnitXml(text);
    assert.equal(report.results.length, 4);
    assert(report.results.every(test => test.status === "skipped"));
  } else {
    assert.equal(text.match(/result="Skip"/g).length, 4);
    assert(!text.includes('result="Pass"'));
  }
  const renamed = first.map(entry => ({ ...entry, content: entry.content.replace("Billing", "Updated billing") }));
  assert.equal(read(format, renamed).find(item => item.id === "ti-root").title, "Updated billing");
  const edits = changed(parsed, "ti-case2", { title: "Revised", status: "archived", steps: [{ instruction: "New", expectedResult: edge }] });
  edits.push(example("ti-appended", "Additional test", "ti-card"));
  const output = writeLocal(format, first, edits);
  assert.deepEqual(sorted(read(format, output)), sorted(edits));
  rejected(() => writeLocal(format, first, parsed.slice(1)));
  rejected(() => read(format, [...first, file("dup-" + first[0].path, text)]));
  rejected(() => read(format, [file(first[0].path, text.replace("testimprint:v1", "testimprint:v9"))]));
}

const playwrightFiles = [
  file("team-a/smoke.spec.ts", [
    'import { test as spec } from "@playwright/test";',
    'import { setup } from "./does-not-exist";',
    'throw new Error("MUST NEVER EXECUTE UPLOADED CODE");',
    'spec.describe.serial("Payments", () => {',
    '  spec.beforeEach(setup);',
    '  spec.describe("Card", () => {',
    '    spec.only("Pay" /* keep this note */, { tag: ["@quick"] }, async ({ page }) => {',
    '      await spec.step("Enter details", async () => {',
    '        await page.fill("#secret", "never-extract-arguments");',
    '      });',
    '      await spec.step.skip("Check balance", () => {});',
    '      await spec.step(makeLabel(), () => {});',
    '    });',
    '    spec(dynamic(), () => {});',
    '    list.forEach(value => spec(value.name, () => {}));',
    '  });',
    '});',
  ].join("\r\n")),
  file("team-b/smoke.spec.js", "test.skip('Pay', async () => {});"),
  file("support.ts", "export const helper = () => test('not a declared test', () => {});"),
];
const pw = parseLocal("playwright", playwrightFiles);
assert(pw.warnings.join(" ").includes("Dynamic"));
assert(!JSON.stringify(pw).includes("never-extract-arguments"));
assert.deepEqual(pw.items.map(item => item.title), ["Payments", "Card", "Pay", "Pay"]);
const [payment, card, pay, skipped] = pw.items;
assert.equal(card.parentId, payment.id);
assert.equal(pay.parentId, card.id);
assert.notEqual(pay.id, skipped.id);
assert.equal(skipped.status, "draft");
assert.deepEqual(pay.tags, ["@quick"]);
assert.deepEqual(pay.steps.map(step => step.instruction), ["Enter details", "Check balance"]);
assert.deepEqual(sorted(read("playwright", [...playwrightFiles].reverse())), sorted(pw.items));

const updated = changed(changed(pw.items, pay.id, { title: edge, steps: starter[6].steps }), payment.id, { title: "Wallet" });
updated.push(example("ti-added", "Manual case", card.id));
updated.push(example("ti-newfile", "Other suite"));
const exported = writeLocal("playwright", playwrightFiles, updated);
assert.equal(exported.length, 4);
assert.deepEqual(exported[2], playwrightFiles[2]);
assert(exported[0].content.includes('spec.skip("Manual case"'));
assert(exported[0].content.includes("/* keep this note */"));
const body = playwrightFiles[0].content.split("async ({ page }) => {")[1].split("    });\r\n    spec(dynamic")[0];
assert(exported[0].content.includes(body));
assert.deepEqual(sorted(read("playwright", exported)), sorted(updated));
const sourceEdit = exported.map(f => ({ ...f, content: f.content.replace('step("Enter details"', 'step("Enter card details"') }));
assert.equal(read("playwright", sourceEdit).find(item => item.id === pay.id).steps[0].instruction, "Enter card details");
rejected(() => writeLocal("playwright", playwrightFiles, changed(pw.items, pay.id, { parentId: null })));
rejected(() => writeLocal("playwright", playwrightFiles, changed(pw.items, pay.id, { file: skipped.file })));
rejected(() => read("playwright", [file("syntax.ts", "test('broken', () => {")]));

const cy = [file("checkout.cy.ts", [
  'describe("Store", function () {',
  '  context("Cart", () => {',
  '    beforeEach(() => setup());',
  '    specify(\x60adds product\x60, { tags: "smoke" }, () => { cy.log("Add product"); cy.get("#add").click(); });',
  '    it.skip("Pending", () => {});',
  '    it("Todo");',
  '  });',
  '});',
].join("\n"))];
const cypress = read("cypress", cy);
assert.deepEqual(cypress.map(item => item.title), ["Store", "Cart", "adds product", "Pending", "Todo"]);
assert.equal(cypress[2].parentId, cypress[1].id);
assert.deepEqual(cypress[2].tags, ["smoke"]);
assert.deepEqual(cypress[2].steps, [{ instruction: "Add product", expectedResult: null }]);
assert(cypress.slice(3).every(item => item.status === "draft"));
const stamped = writeLocal("cypress", cy, cypress);
assert(stamped[0].content.includes('cy.log("Add product"); cy.get("#add").click();'));
const changedCy = stamped.map(f => ({ ...f, content: f.content.replace("adds product", "adds item") }));
assert.equal(read("cypress", changedCy)[2].id, cypress[2].id);
assert.equal(read("cypress", changedCy)[2].title, "adds item");
const expression = [file("expr.cy.js", "describe('Tiny', () => it('test', () => {}));")];
const exp = read("cypress", expression);
rejected(() => writeLocal("cypress", expression, [...exp, example("ti-added", "extra", exp[0].id)]));

const junit = [
  file("build/integration.xml", '<testsuites><testsuite name="App"><testsuite name="Checkout &amp; cart"><testcase name="Reject card" classname="Card"><properties><property name="step" value="Decline card"/></properties><failure>private trace</failure><system-out>private output</system-out></testcase></testsuite></testsuite></testsuites>'),
  file("build/unit.xml", '<testsuite name="Unit"><testcase name="A" classname="A"/><testcase name="A" classname="B"/></testsuite>'),
];
const xunit = [file("reports/xunit.xml", '<assemblies><assembly name="Checkout.Tests.dll"><collection name="Checkout &amp; cart"><test name="Reject card" result="Fail" type="Card" method="Reject"><traits><trait name="Category" value="Negative"/><trait name="step" value="Decline card"/></traits><failure><message>private trace</message></failure><output>private output</output></test></collection></assembly></assemblies>')];
for (const [format, files] of [["junit", junit], ["xunit", xunit]]) {
  const definitions = read(format, files);
  assert(!JSON.stringify(definitions).includes("private"));
  const [parent, child, test] = definitions;
  assert.equal(child.title, "Checkout & cart");
  assert.equal(child.parentId, parent.id);
  assert.equal(test.parentId, child.id);
  assert.deepEqual(test.steps, [{ instruction: "Decline card", expectedResult: null }]);
  if (format === "xunit") assert.deepEqual(test.tags, ["Negative"]);
  else assert.notEqual(definitions[4].id, definitions[5].id);
  const emitted = writeLocal(format, files, definitions);
  assert.equal(emitted.length, files.length);
  assert(!JSON.stringify(emitted).includes("private"));
  assert.deepEqual(sorted(read(format, emitted)), sorted(definitions));
  const moved = changed(definitions, test.id, { parentId: parent.id });
  assert.deepEqual(sorted(read(format, writeLocal(format, files, moved))), sorted(moved));
  for (const prefix of ['<!DOCTYPE foo [<!ENTITY inject SYSTEM "file:///nonexistent">]>', '<?xml-stylesheet type="text/xsl" href="ignore"?>']) {
    rejected(() => read(format, [file("input.xml", prefix + files[0].content)]));
  }
}
for (const [format, xml] of [
  ["xunit", "<testsuite/>"], ["junit", "<assemblies/>"],
  ["junit", "<testsuite><testcase/></testsuite>"],
  ["junit", '<testsuite><testcase name="A"><testcase name="B"/></testcase></testsuite>'],
  ["junit", "<testsuite><broken></testsuite>"],
  ["junit", '<testsuite name="&undefined;"/>'],
  ["xunit", '<assemblies><test name="Misplaced"/></assemblies>'],
]) rejected(() => read(format, [file("input.xml", xml)]));

for (const path of ["/Users/private/spec.ts", "..\\bad.js", "../unsafe.js", "a/../bad.js", "bad.ts\0", "c:/unsafe.js", "file:///tmp/unsafe.js", "unexpected.json", "duplicate//name.ts"]) {
  rejected(() => read("playwright", [file(path, "")]));
}
rejected(() => read("playwright", [file("x.ts", ""), file("X.ts", "")]));
rejected(() => read("playwright", Array.from({ length: 51 }, (_, index) => file(index + ".js", ""))));
rejected(() => read("playwright", [file("large.js", " ".repeat(4 * 1024 * 1024 + 1))]));
rejected(() => read("playwright", [file("too-many.js", "test('x', () => {});".repeat(1001))]));
rejected(() => writeLocal("cypress", [], [suite("ti-a", "Broken", "ti-a")]));
rejected(() => writeLocal("junit", [], [example("ti-a", "Missing parent", "absent")]));
rejected(() => writeLocal("xunit", [], [suite("bad */", "Invalid ID")]));
rejected(() => writeLocal("xunit", [], [suite("ti-a", "A"), suite("ti-a", "B")]));
rejected(() => writeLocal("cypress", [], Array.from({ length: 13 }, (_, i) => suite("id" + i, "Nested", i ? "id" + (i - 1) : null))));
console.log("Local sync passed for Playwright, Cypress, JUnit and xUnit.net, including metadata, safe source edits, skipped scaffolds and bounded input.");
