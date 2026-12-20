import assert from "node:assert/strict";
import { chromium } from "playwright";
import { selectorAdvisor } from "../src/lib/addons.ts";
import { inspectRecorder } from "../src/server/recorder-inspection.ts";

const rules = selectorAdvisor.recorder;
const positional = "section button:nth-of-type(2)";
const suggestion = '[data-qa="express"]';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ offline: true });
  await page.setContent(`<!doctype html>
    <section>
      <button class="option" data-qa="standard">Standard</button>
      <button class="option" id="express" data-qa="express" data-cy="fast">Express</button>
    </section>
    <button class="duplicate" data-qa="repeat">First</button>
    <button class="fallback" data-qa="repeat" data-cy="second">Second</button>
    <button class="quoted" title=":nth-child(1)" data-qa="a&quot;],button,[x=&quot;b">Quoted</button>
    <button class="pick" data-qa="pickup">Pickup</button>
    <div class="sensitive" data-qa="hidden-parent"><span data-private data-qa="hidden-child">Hidden</span></div>
    <input type="password" data-qa="hidden-field" value="hidden-value">
    <iframe id="order" srcdoc='<button class="choice" data-qa="express">Inside</button>'></iframe>
    <iframe id="private" data-sensitive srcdoc='<button class="choice" data-qa="hidden-frame">Hidden</button>'></iframe>`);

  const inspect = (target, configured) => inspectRecorder(page, "main", target, configured);
  const query = (selector, executionContext) => ({ kind: "selector", selector, executionContext });
  const advice = async (selector, configured = rules) => (await inspect(query(selector), configured)).advice;
  const baseline = await inspect(query(positional));
  assert.equal(baseline.status, "match");
  assert(!("advice" in baseline));
  const result = await inspect(query(positional), rules);
  assert.deepEqual(result, { ...baseline, advice: { positional: true, suggestion } });
  assert.equal(result.selector, positional);
  assert.deepEqual(await advice(positional, { ...rules, preferredAttributes: ["data-cy", "data-qa"] }),
    { positional: true, suggestion: '[data-cy="fast"]' });
  assert.deepEqual(await advice(positional, { ...rules, warnOnPositionalSelectors: false }), { suggestion });
  assert.deepEqual(await advice(".option"), { multiple: true });
  assert.equal(await advice(".option", { ...rules, warnOnMultipleMatches: false }), undefined);
  assert.deepEqual(await advice(".option:nth-child(n)"), { multiple: true, positional: true });

  // Inspecting an edited selector always starts from the current, unique DOM match.
  for (const selector of ["#express", "button#express", suggestion, "button[data-qa='express']",
    "[data-cy=fast]", ".missing", "button]", ".duplicate"]) {
    assert.equal(await advice(selector), undefined, selector);
  }
  assert.deepEqual(await advice(".fallback"), { suggestion: '[data-cy="second"]' });
  const quoted = await advice('.quoted[title=":nth-child(1)"]');
  assert(quoted.suggestion && !quoted.positional);
  assert(await page.evaluate(css => {
    const matches = document.querySelectorAll(css);
    return matches.length === 1 && matches[0] === document.querySelector(".quoted");
  }, quoted.suggestion));

  const box = await page.getByRole("button", { name: "Pickup" }).boundingBox();
  const point = { kind: "point", x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const picked = await inspect(point);
  assert.deepEqual(await inspect(point, rules), {
    ...picked, advice: { positional: true, suggestion: '[data-qa="pickup"]' },
  });
  const frame = { tab: "main", framePath: ["#order"] };
  const inside = await inspect(query(".choice", frame), rules);
  assert.deepEqual(inside.executionContext, frame);
  assert.deepEqual(inside.advice, { suggestion });
  assert.equal(await advice(".choice"), undefined);

  for (const target of [query(".sensitive"), query(".sensitive span:first-child"), query("input"),
    query(".choice", { framePath: ["#private"] })]) {
    const masked = await inspect(target, rules);
    assert.equal(masked.status, "match");
    assert.equal(masked.advice, undefined);
    assert(!JSON.stringify(masked).includes("hidden-"));
  }
  console.log("Selector Advisor passed for opt-in rules, scope, uniqueness, masking and unchanged recorded selectors.");
} finally {
  await browser.close();
}
