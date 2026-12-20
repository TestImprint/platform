import assert from "node:assert/strict";
import { parseNative, writeNative } from "../src/server/integrations/local-native.ts";
import { LocalSyncError } from "../src/server/integrations/local-model.ts";

const formats = ["pytest", "xunit-csharp", "nunit", "mstest"];
const read = (format, content, path = format === "pytest" ? "test_shop.py" : "ShopTests.cs") => parseNative(format, { path, content });
const reject = (format, text, path) => assert.throws(() => read(format, text, path), LocalSyncError);
const cases = catalog => catalog.items.filter(item => item.kind === "case");
const clean = items => items.map(({ file: _file, ...item }) => item).sort((a, b) => a.id.localeCompare(b.id));
const special = '🚀 "Arbitrary" */\n# coding: false\n[Fact] public void Other() {}\u0085x\u2028def test_other(): pass\u2029';
const sample = [
  { kind: "suite", title: special.replace("\u0085", ""), id: "main", parentId: null, description: special },
  { kind: "suite", title: "Nested", id: "nested", parentId: "main", description: null },
  { kind: "suite", title: "Empty", id: "empty", parentId: null, description: null },
  ...[null, "nested", "main", "main"].map((parentId, index) => ({
    kind: "case", id: "case-" + index, parentId,
    title: index < 2 ? special.replace("\u0085", "") : "Name that repeats",
    description: special, tags: ["sample", "é"], status: index ? "active" : "archived", priority: "high",
    steps: [{ instruction: special, expectedResult: special }, { instruction: "Collect receipt", expectedResult: null }],
  })),
];
for (const format of formats) {
  const output = writeNative(format, sample);
  assert.equal(output.match(/testimprint:v1 /g).length, sample.length);
  assert.equal(output.match(/Implement this test/g).length, format === "pytest" ? 8 : 4);
  assert.equal(output.match(/Expected:/g).length, 4);
  assert.doesNotMatch(output, /[\u0085\u2028\u2029]|\n\[Fact\] public void Other|\ndef test_other/);
  const parsed = read(format, output);
  assert.deepEqual(clean(parsed.items), clean(sample));
  assert.equal(output, writeNative(format, parsed.items));
  reject(format, output.replace("testimprint:v1", "testimprint:v10"));
  reject(format, output.replace('"id":"nested"', '"id":"main"'));
  reject(format, output, format === "pytest" ? "../test_shop.py" : "../test.cs");
  reject(format, "\0");
  reject(format, " ".repeat(4 * 1024 * 1024 + 1));
  reject(format, "(".repeat(130));
  assert.throws(() => writeNative(format, [...sample, sample[0]]), LocalSyncError);
}

const python = read("pytest", [
  "import no_such_module",
  "raise RuntimeError('This file must never run')",
  "quoted = '''",
  "def test_fake(): pass",
  "'''",
  "# def test_also_fake(): pass",
  "def helper():",
  "    def test_nested(): pass",
  "class Helpers:",
  "    def test_ignore_me(self): pass",
  "@pytest.fixture",
  "def test_fixture(): pass",
  "@pytest.mark.smoke",
  "class TestOrders:",
  "    @pytest.mark.parametrize(",
  "        'order', ['A', 'B'],",
  "    )",
  "    @pytest.mark.refund",
  "    @allure.title('Refund order')",
  "    async def test_refund(",
  "        self, order,",
  "    ) -> None:",
  "        '''Request a refund.'''",
  "        with allure.step('Open order'):",
  "            # Step 2: Submit refund",
  "            # Expected: Original balance",
  "            assert order",
  "    @pytest.mark.skip(reason='later')",
  "    def test_deferred(self): pass",
  "@pytest.mark.skipif(flag, reason='later')",
  "def test_deferred_global(): pass",
  "def test_standalone(): pass",
].join("\r\n"));
assert.deepEqual(cases(python).map(item => item.title), ["Refund order", "test_deferred", "test_deferred_global", "test_standalone"]);
assert.equal(python.items[0].title, "TestOrders");
assert.equal(cases(python)[0].parentId, python.items[0].id);
assert.equal(cases(python)[0].description, "Request a refund.");
assert.deepEqual(cases(python)[0].steps, [
  { instruction: "Open order", expectedResult: null },
  { instruction: "Submit refund", expectedResult: "Original balance" },
]);
assert.deepEqual(cases(python)[0].tags, ["smoke", "refund"]);
assert.deepEqual(cases(python).map(item => item.status), ["active", "draft", "draft", "active"]);
assert.equal(cases(python).at(-1).parentId, null);
assert.match(python.warnings.join(" "), /parameterized/);
reject("pytest", 'def test_malformed():\n  """unfinished');
reject("pytest", "def test_malformed(");
reject("pytest", "def test_missing_colon(x)");
reject("pytest", "def test_ok(): pass", "test.cs");
reject("pytest", "def test_duplicate(): pass\n".repeat(1001));
reject("pytest", "values = [\n" + "    42,\n".repeat(20_000) + "]");

const source = [
  "#nullable enable",
  "namespace Tests { public class Helpers {}",
  "#region Invoices",
  "public sealed class BillingTests {",
  "  /* [Fact] public void Fake() {} */",
  '  string untouched = @"[Test] public void AlsoFake() {}";',
  '  string other = """[TestMethod] public void MoreFakes() {}""";',
  '  /// <summary>Refund test</summary>',
  '  [Xunit.FactAttribute(DisplayName = "Refund payment", Skip = "later")]',
  '  [Trait("Category", "refund")]',
  "  public async Task Refund() {",
  "    // Step 1: Credit buyer",
  "    // Expected: Balance is restored",
  '    await SkipSomething("}");',
  "  }",
  "  [Theory, InlineData(1), InlineData(2)] public void Charge(int n) => Assert.True(n > 0);",
  '  [Test, Ignore("flaky")] public void Deferred() {}',
  '  [TestCase(1)] [TestCase(2)] [Category("card")] public void Cases(int value) {}',
  '  [TestMethod("Bank transfer")] [TestCategory("bank")] public void Transfer() {}',
  '  [DataTestMethod, Ignore, DataRow("USD")]',
  "  public void Rates(string unit) {}",
  "}",
  "#endregion",
  "}",
].join("\n");
const xunit = read("xunit-csharp", source);
assert.deepEqual(xunit.items.map(item => item.title), ["BillingTests", "Refund payment", "Charge"]);
assert.equal(cases(xunit)[0].description, "Refund test");
assert.equal(cases(xunit)[0].status, "draft");
assert.deepEqual(cases(xunit)[0].steps, [{ instruction: "Credit buyer", expectedResult: "Balance is restored" }]);
assert.deepEqual(cases(xunit)[0].tags, ["refund"]);
assert.deepEqual(xunit, read("xunit-csharp", source), "IDs are stable across imports");
const nunit = read("nunit", source.replace("[Theory, InlineData(1), InlineData(2)]", ""));
assert.deepEqual(nunit.items.map(item => item.title), ["BillingTests", "Deferred", "Cases"]);
assert.deepEqual(cases(nunit)[1].tags, ["card"]);
assert.equal(cases(nunit)[0].status, "draft");
const mstest = read("mstest", source);
assert.deepEqual(mstest.items.map(item => item.title), ["BillingTests", "Bank transfer", "Rates"]);
assert.equal(cases(mstest)[1].status, "draft");
assert.deepEqual(cases(mstest)[0].tags, ["bank"]);
assert.deepEqual(cases(read("nunit", "class Utility { public void Helper() {} }")), []);
reject("xunit-csharp", "class Tests { [Fact] public void Broken() {");
reject("xunit-csharp", "/* unclosed");
reject("mstest", "class Tests {}", "test.py");
reject("nunit", "class Tests { [Test] public void Broken(] {} }");
console.log("Pytest, xUnit, NUnit and MSTest static source discovery, skipped scaffolds, metadata round trips and bounds passed.");
