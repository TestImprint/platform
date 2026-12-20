import type { FlowStep } from "./types";

// Shared by replay, editing, approval, export and the offline audit. Preserve
// historical step IDs and never mutate a stored revision or run definition.
export const assertionKinds = [
  "exists", "visible", "absent", "text_equals", "text_contains", "value_equals", "count", "url",
] as const;

export function normalizeAssertion(step: FlowStep): FlowStep {
  if ((step?.action === "assertion" || step?.action === "assert") && step.assertion_type === "contains_text") {
    return { ...step, action: "assert", assertion_type: "text_contains", value: step.value ?? step.text_content };
  }
  return step;
}

export function assertionCount(value: string): number {
  if (typeof value !== "string" || !/^\d+$/.test(value.trim()) || !Number.isSafeInteger(Number(value))) {
    throw new Error("A count assertion requires a nonnegative integer.");
  }
  return Number(value);
}

export function validateAssertion(step: FlowStep, resolved = false): void {
  if (step.action !== "assert") return;
  // Older recorders omitted the kind for an existence check. No other kind
  // may fall through to existence, even when the selector matches.
  const kind = step.assertion_type ?? "exists";
  if (!assertionKinds.some((type) => type === kind)) throw new Error("Unsupported assertion type.");
  if (kind !== "url" && (typeof step.selector !== "string" || !step.selector.trim())) {
    throw new Error("Element assertions require a selector.");
  }
  const value = step.value;
  if (value != null && typeof value !== "string") throw new Error("Assertion values must be strings.");
  if (kind === "count") {
    if (!resolved && /^\{\{\s*[\w.-]+\s*\}\}$/.test(value || "")) return;
    assertionCount(value ?? "");
  }
  if ((kind === "url" || kind === "text_contains") && !value?.trim()) {
    throw new Error("A substring assertion requires nonempty text.");
  }
  if ((kind === "text_equals" || kind === "value_equals") && value == null) {
    throw new Error("An equality assertion requires an explicit value. Use an empty string to check an empty field.");
  }
}

// Publication supports more targets than the Chromium runner. In particular,
// desktop and device-specific steps must stay editable on those targets.
const publishedActions = new Set([
  "navigate", "launch", "click", "dblclick", "right_click", "file_select", "input", "select",
  "keypress", "wait", "assert", "capture", "js", "api", "mobile", "advanced", "browserContext",
  "webauthn", "native_click", "native_dblclick", "native_rightclick", "native_input",
  "native_keypress", "native_scroll", "screenshot",
]);

export function validatePublishedStep(raw: FlowStep): FlowStep {
  const step = normalizeAssertion(raw);
  if (!step || !publishedActions.has(step.action)) throw new Error("Unsupported step action.");
  validateAssertion(step);
  return step;
}

export function canHealSelector(step: FlowStep): boolean {
  return Boolean(step.selector?.trim()) && !step.executionContext?.framePath?.length &&
    ["click", "dblclick", "right_click", "input", "select", "keypress", "native_click", "native_input", "native_keypress"].includes(step.action);
}
