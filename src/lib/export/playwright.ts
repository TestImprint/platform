import { assertionCount, normalizeAssertion, validateAssertion } from "../runner/assertions";
import type { FlowStep } from "../runner/types";

export function exportPlaywrightSpec(flowName: string, steps: FlowStep[], fallbackUrl?: string): string {
  if (steps.some((step) => step.action === "api" || step.action === "mobile" || step.action === "advanced")) {
    throw new Error("API request steps require the TestImprint runner. Advanced steps also require the TestImprint runner. Native mobile steps require a Device Lab runner. Playwright export supports basic browser steps only.");
  }
  const actions = new Set(["navigate", "launch", "click", "native_click", "input", "native_input", "select", "keypress", "native_keypress", "wait", "assert"]);
  steps = steps.map(normalizeAssertion);
  for (const step of steps) {
    if (!actions.has(step.action)) throw new Error("Use Export automation to inspect compatibility and download a complete project for this flow.");
    validateAssertion(step);
    if (step.sensitive || /\{\{|(?:password|token|secret|credential|api[_-]?key)\s*[=:]/i.test(step.value || "") || /(?:password|passwd|secret|token)/i.test(step.selector || "")) throw new Error("Use Export automation to generate environment variable references for this flow.");
  }
  fallbackUrl ||= steps.find((step) => step.url)?.url;
  const lines: string[] = [
    `import { test, expect } from "@playwright/test";`,
    ``,
    `test(${JSON.stringify(flowName)}, async ({ page }) => {`,
  ];

  let hasNavigated = false;

  for (const step of steps) {
    if (step.action === "navigate" || step.action === "launch") {
      const url = step.value || step.url;
      if (url) {
        lines.push(`  await page.goto(${JSON.stringify(url)});`);
        hasNavigated = true;
      }
      continue;
    }

    if (!hasNavigated && fallbackUrl) {
      lines.push(`  await page.goto(${JSON.stringify(fallbackUrl)});`);
      hasNavigated = true;
    }

    const target = step.selector ? `page.locator(${JSON.stringify(step.selector)}).first()` : "page";

    switch (step.action) {
      case "click":
      case "native_click":
        if (step.value === "checked") {
          lines.push(`  await ${target}.setChecked(true);`);
        } else if (step.value === "unchecked") {
          lines.push(`  await ${target}.setChecked(false);`);
        } else {
          lines.push(`  await ${target}.click();`);
        }
        break;

      case "input":
      case "native_input":
        lines.push(`  await ${target}.fill(${JSON.stringify(step.value || "")});`);
        break;

      case "select":
        lines.push(`  await ${target}.selectOption(${JSON.stringify(step.value || "")});`);
        break;

      case "keypress":
      case "native_keypress":
        if (step.selector) {
          lines.push(`  await ${target}.press(${JSON.stringify(step.value || "")});`);
        } else {
          lines.push(`  await page.keyboard.press(${JSON.stringify(step.value || "")});`);
        }
        break;

      case "wait":
        if (step.selector) {
          lines.push(`  await ${target}.waitFor({ state: "visible" });`);
        } else {
          const timeout = Number.parseInt(step.value || "", 10) || 500;
          lines.push(`  await page.waitForTimeout(${timeout});`);
        }
        break;

      case "assert": {
        const val = JSON.stringify(step.value || "");
        switch (step.assertion_type || "exists") {
          case "url":
            lines.push(`  expect(page.url()).toContain(${val});`);
            break;
          case "absent":
            lines.push(`  await expect(page.locator(${JSON.stringify(step.selector)})).toHaveCount(0);`);
            break;
          case "visible":
            lines.push(`  await expect(${target}).toBeVisible();`);
            if (step.value) lines.push(`  expect(await ${target}.innerText()).toContain(${val});`);
            break;
          case "text_equals":
            lines.push(`  await expect(${target}).toHaveText(${val});`);
            break;
          case "text_contains":
            lines.push(`  await expect(${target}).toContainText(${val});`);
            break;
          case "value_equals":
            lines.push(`  await expect(${target}).toHaveValue(${val});`);
            break;
          case "count": {
            const count = assertionCount(step.value ?? "");
            lines.push(`  await expect(page.locator(${JSON.stringify(step.selector)})).toHaveCount(${count});`);
            break;
          }
          case "exists":
            lines.push(`  await expect(page.locator(${JSON.stringify(step.selector)})).not.toHaveCount(0); // exists`);
            break;
        }
        break;
      }

      default:
        throw new Error("Unsupported action. Use Export automation to review capabilities.");
    }
  }

  lines.push(`});`);
  lines.push(``);

  return lines.join("\n");
}
