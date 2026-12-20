import assert from "node:assert/strict";
import { chromium } from "playwright";
import { executeStep, executeStepWithSelector, createRunnerContext } from "../src/lib/runner/step-executor.ts";
import { canHealSelector, normalizeAssertion } from "../src/lib/runner/assertions.ts";
import { captureTextAssertion } from "../src/server/ai/generated-steps.ts";

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.route("https://shop.test/**", (route) => route.fulfill({
    contentType: "text/html",
    body: `<body style="height:500px" onclick="window.clicks++">
      <script>window.clicks = 0</script><h1>Checkout</h1>
      <div role="alert">Payment declined</div><span hidden>Order confirmed</span>
      <button ondblclick="this.innerText='Double'" oncontextmenu="this.innerText='Right';return false;">Pay</button>
      <input id="note" value=""><div id="empty"></div>
    </body>`,
  }));
  await page.goto("https://shop.test/checkout?source=test");
  const context = createRunnerContext({ vars: { zero: "0", empty: "", path: "/checkout" } });
  const run = (step) => executeStep(page, step, context);
  const check = (assertion_type, selector, value) => run({ action: "assert", assertion_type, selector, value });
  const legacy = Object.freeze({
    id: "ai_legacy", action: "assertion", selector: "body", text_content: "Order confirmed",
    tag_name: "body", assertion_type: "contains_text", timestamp: 0, source: "ai", url: "",
  });

  // Production regressions. A matching body and a hidden success message are
  // deliberately present. They must not make the failed checkout green.
  await assert.rejects(run(legacy), /did not contain the expected text/);
  await assert.rejects(check("count", "[role=alert]", "0"), /Expected count 0, got 1/);
  await check("count", ".missing", "0");
  await assert.rejects(check("absent", "[role=alert]"), /absent/);
  await check("absent", ".missing");
  await assert.rejects(check("absent", "[hidden]"), /absent/);
  await check("url", "", "{{path}}");
  await assert.rejects(check("url", "body", "/success"), /URL/);
  await assert.rejects(check("visible", "h1", "Order confirmed"), /expected text/);
  await check("visible", "h1", "Check");
  await assert.rejects(captureTextAssertion(page, "failed", "Order confirmed"), /Assertion failed/);
  await assert.rejects(captureTextAssertion(page, "empty", ""), /nonempty/);
  const captured = await captureTextAssertion(page, "captured", "Payment declined");
  assert.equal(captured.action, "assert");
  assert.equal(captured.assertion_type, "text_contains");
  assert.equal(captured.value, "Payment declined");
  await run(captured);
  await run({ ...legacy, text_content: "Payment declined" });
  assert.equal(legacy.action, "assertion");
  assert.equal(normalizeAssertion(legacy).id, legacy.id);
  await check("count", ".missing", "{{zero}}");
  await check("count", "button", "1");
  await check("exists", "[hidden]");
  await check(undefined, "h1");
  await check("text_equals", "#empty", "");
  await check("value_equals", "#note", "");
  for (const bad of ["-1", "0.5", "1x", "", "1e0", "9007199254740992", "{{unresolved}}", undefined, null, 0]) {
    await assert.rejects(check("count", "button", bad), /integer|string/);
  }
  for (const kind of ["url", "text_contains"]) {
    for (const value of [undefined, "", " ", "{{empty}}"]) await assert.rejects(check(kind, "body", value), /nonempty/);
  }
  for (const action of ["typo", "assertion", "", "unsupported"]) {
    for (const selector of ["button", ""]) await assert.rejects(run({ action, selector }), /Unsupported/);
  }
  await assert.rejects(check("typo", "button"), /Unsupported/);
  await assert.rejects(check("absent", ""), /selector/);
  await assert.rejects(run({ action: "file_select", selector: "button" }), /file/);
  assert.equal(canHealSelector(legacy), false);
  assert.equal(canHealSelector(captured), false);
  assert.equal(canHealSelector({ action: "click", selector: "button" }), true);
  await assert.rejects(executeStepWithSelector(page, { ...captured, selector: "#missing" }, "body"), /disabled/);
  assert.equal(await page.evaluate(() => window.clicks), 0, "no unintended click during assertions or invalid actions");

  await run({ action: "dblclick", selector: "button" });
  await check("text_equals", "button", "Double");
  await run({ action: "right_click", selector: "button" });
  await check("text_equals", "button", "Right");
  await page.setContent("<h1>Order confirmed</h1>");
  await run(legacy);
  await assert.rejects(run(captured), /did not contain the expected text/);
  console.log("Chromium verified assertion failures, valid controls, legacy replay and healing isolation.");
} finally {
  await browser.close();
}
