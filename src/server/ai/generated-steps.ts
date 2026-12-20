import type { Page } from "playwright";
import { validatePublishedStep } from "../../lib/runner/assertions";
import { executeStep } from "../../lib/runner/step-executor";
import type { FlowStep } from "../../lib/runner/types";

// Verify against the current page using the same check that replay will use.
// A failed attempt belongs in the trace, never in the list of captured steps.
export async function captureTextAssertion(page: Page, id: string, text: unknown): Promise<FlowStep> {
  if (typeof text !== "string" || !text.trim()) throw new Error("assert_text requires nonempty text.");
  const step: FlowStep = {
    id, action: "assert", selector: "body", tag_name: "body", source: "ai",
    timestamp: Date.now(), url: "", assertion_type: "text_contains", value: text,
  };
  try {
    await executeStep(page, step);
  } catch {
    // Do not send page contents or dynamic values to the provider on failure.
    throw new Error("Assertion failed. The expected text was not visible on the page.");
  }
  return step;
}

export function generatedSteps(steps: FlowStep[], partial: boolean): FlowStep[] {
  if (!Array.isArray(steps) || steps.length === 0) throw new Error("Generation has no captured steps.");
  const ids = new Set<string>();
  const validated = steps.map((raw) => {
    const step = validatePublishedStep(raw);
    if (typeof step.id !== "string" || !step.id.trim() || ids.has(step.id)) {
      throw new Error("Generated steps require distinct identifiers.");
    }
    ids.add(step.id);
    if (!["navigate", "click", "input", "assert"].includes(step.action) ||
        (step.action !== "assert" && step.assertion_type != null) ||
        step.advanced || step.executionContext || step.browserContext || step.webauthn || step.api || step.mobile) {
      throw new Error("Unsupported generated step.");
    }
    if (step.action === "navigate") {
      const destination = step.value || step.url;
      if (typeof destination !== "string" || !URL.canParse(destination) || !/^https?:$/.test(new URL(destination).protocol)) {
        throw new Error("Generated navigation requires an HTTP or HTTPS URL.");
      }
    }
    if (["click", "input"].includes(step.action) && (typeof step.selector !== "string" || !step.selector.trim())) {
      throw new Error("A generated interaction requires a selector.");
    }
    if (step.action === "input" && typeof step.value !== "string") throw new Error("Generated input requires a string.");
    return step;
  });
  if (!partial && validated.at(-1)?.action !== "assert") {
    throw new Error("A completed generation must end with an assertion.");
  }
  return validated;
}
