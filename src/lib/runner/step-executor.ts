import type { Page, Frame, Browser, BrowserContextOptions } from "playwright";
import { advancedChildren, type AdvancedResult, type RunnerLabResources } from "./advanced-types";
import type { NetworkMockController } from "./advanced-network";
import { executeAdvancedStep } from "./advanced-runtime";
import { browserScope, prepareBrowserStep, executeBrowserContext, type BrowserJourneyState } from "../browser-cloud/context";
import { executeWebAuthn } from "../browser-cloud/webauthn";
import type { FlowStep } from "./types";
import { assertionCount, canHealSelector, normalizeAssertion, validateAssertion } from "./assertions";
import { executeApiStep, interpolateRuntime, type ApiExecutionContext } from "./api-steps";

const STEP_TIMEOUT = 10_000;

export type RunnerContext = ApiExecutionContext & {
  browserJourney?: BrowserJourneyState; contextResults?: Record<string, Record<string, unknown>>;
  workspaceId?: string; runId?: string; sensitiveSelectors?: string[];
  runnerLab?: RunnerLabResources; advancedResults?: Record<string, AdvancedResult>;
  browser?: Browser; actorContextOptions?: BrowserContextOptions; networkMockController?: NetworkMockController;
  sharedVariables?: Record<string, string>; actorName?: string; advancedPath?: string;
  advancedBudget?: { remaining: number }; advancedDeadline?: number;
  barrier?: (name: string, timeout: number) => Promise<void>;
  beforeAdvancedStep?: (page: Page, step: FlowStep, path: string) => Promise<void>;
  afterAdvancedStep?: (page: Page, step: FlowStep, path: string, status: "passed" | "failed") => Promise<void>;
};

export function createRunnerContext(options: Partial<RunnerContext> = {}): RunnerContext {
  return { vars: {}, secretValues: [], apiResults: {}, contextResults: {}, ...options };
}

function interpolate(raw: string | undefined, context: RunnerContext): string {
  return interpolateRuntime(raw || "", context.vars);
}

function timeoutFromValue(value: string | undefined, fallback = STEP_TIMEOUT): number {
  const parsed = Number.parseInt(value || "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function readElementValue(page: Page | Frame, selector: string): Promise<string> {
  const target = page.locator(selector).first();
  try {
    return await target.inputValue({ timeout: STEP_TIMEOUT });
  } catch {}

  try {
    return (await target.innerText({ timeout: STEP_TIMEOUT })).trim();
  } catch {}

  const text = await target.textContent({ timeout: STEP_TIMEOUT });
  return (text || "").trim();
}

async function executeAssert(
  page: Page | Frame,
  step: FlowStep,
  context: RunnerContext,
): Promise<void> {
  validateAssertion(step);
  const expected = interpolate(step.value, context);
  validateAssertion({ ...step, value: expected }, true);
  if (step.assertion_type === "url") {
    if (!page.url().includes(expected)) throw new Error("URL did not contain the expected text.");
    return;
  }
  const targets = page.locator(step.selector);
  const target = targets.first();
  switch (step.assertion_type ?? "exists") {
    case "absent":
      if (await targets.count() !== 0) throw new Error("Expected element to be absent.");
      break;
    case "visible":
      await target.waitFor({ state: "visible", timeout: STEP_TIMEOUT });
      if (expected && !(await target.innerText({ timeout: STEP_TIMEOUT })).includes(expected)) {
        throw new Error("Visible element did not contain the expected text.");
      }
      break;

    case "text_equals": {
      const actual = await readElementValue(page, step.selector);
      if (actual !== expected) {
        throw new Error("Element text did not match the expected text.");
      }
      break;
    }

    case "text_contains": {
      const actual = await readElementValue(page, step.selector);
      if (!actual.includes(expected)) {
        throw new Error("Element did not contain the expected text.");
      }
      break;
    }

    case "value_equals": {
      const actual = await target.inputValue({ timeout: STEP_TIMEOUT });
      if (actual !== expected) {
        throw new Error("Input value did not match the expected value.");
      }
      break;
    }

    case "count": {
      const expectedCount = assertionCount(expected);
      const actual = await targets.count();
      if (actual !== expectedCount) {
        throw new Error(`Expected count ${expectedCount}, got ${actual}`);
      }
      break;
    }

    case "exists": {
      const count = await targets.count();
      if (count < 1) {
        throw new Error("Expected element to exist.");
      }
      break;
    }
    default: throw new Error("Unsupported assertion type.");
  }
}

export async function executeStep(
  page: Page,
  step: FlowStep,
  context: RunnerContext = createRunnerContext(),
): Promise<void> {
  step = normalizeAssertion(step);
  // API and inbox operations can run without an active page or frame.
  if (step.action === "api") return executeApiStep(step, context);
  if (step.action === "advanced" && !step.executionContext &&
      (step.advanced?.kind === "inboxWait" || step.advanced?.kind === "inboxTotp")) {
    return executeAdvancedStep(page, step, context);
  }
  page = await prepareBrowserStep(page, step, context);
  const scope = await browserScope(page, context);
  step = { ...step, selector: interpolate(step.selector, context) };
  switch (step.action) {
    case "browserContext": await executeBrowserContext(page, step, context); break;
    case "webauthn": await executeWebAuthn(page, step, context); break;
    case "advanced":
      await executeAdvancedStep(page, step, context);
      break;
    case "navigate":
      await scope.goto(interpolate(step.value || step.url, context), {
        waitUntil: "domcontentloaded",
        timeout: STEP_TIMEOUT * 3,
      });
      break;

    case "launch":
      await scope.goto(interpolate(step.value || step.url, context), {
        waitUntil: "domcontentloaded",
        timeout: STEP_TIMEOUT * 3,
      });
      break;

    case "dblclick":
      await scope.locator(step.selector).first().dblclick({ timeout: STEP_TIMEOUT });
      break;
    case "right_click":
      await scope.locator(step.selector).first().click({ button: "right", timeout: STEP_TIMEOUT });
      break;
    case "file_select":
      throw new Error("A recorded file name cannot supply file contents. Use a file upload step with a configured artifact.");
    case "click":
    case "native_click": {
      // Recorder emits `value: "checked" | "unchecked"` for checkboxes/radios so replay
      // is state-based (idempotent) instead of relying on a bare click toggle.
      const target = scope.locator(step.selector).first();
      if (step.value === "checked") {
        await target.setChecked(true, { timeout: STEP_TIMEOUT });
      } else if (step.value === "unchecked") {
        await target.setChecked(false, { timeout: STEP_TIMEOUT });
      } else {
        await target.click({ timeout: STEP_TIMEOUT });
      }
      break;
    }

    case "input":
    case "native_input": {
      const target = scope.locator(step.selector).first();
      const value = interpolate(step.value, context);
      let sensitive = step.sensitive === true || context.secretValues.some((secret) => secret && value.includes(secret));
      try { sensitive ||= (await target.getAttribute("type", { timeout: 200 })) === "password"; } catch { sensitive = true; }
      if (sensitive) { if (value && !context.secretValues.includes(value)) context.secretValues.push(value); context.sensitiveSelectors ??= []; if (!context.sensitiveSelectors.includes(step.selector)) context.sensitiveSelectors.push(step.selector); }
      await target.fill(value, {
        timeout: STEP_TIMEOUT,
      });
      break;
    }

    case "select":
      await scope.locator(step.selector).first().selectOption(interpolate(step.value, context), {
        timeout: STEP_TIMEOUT,
      });
      break;

    case "keypress":
    case "native_keypress":
      if (!step.value) throw new Error("A keypress requires a key.");
      {
        const key = interpolate(step.value, context);
        // Focus the recorded element first so the key event targets the right node
        // (e.g. Enter on a search input → form submit). Falling back to page-level
        // keyboard.press if no selector is present.
        if (step.selector) {
          await scope.locator(step.selector).first().press(key, { timeout: STEP_TIMEOUT });
        } else {
          await page.keyboard.press(key);
        }
      }
      break;

    case "wait":
      if (step.selector) {
        await scope.locator(step.selector).first().waitFor({
          state: "visible",
          timeout: timeoutFromValue(step.value),
        });
      } else {
        await page.waitForTimeout(timeoutFromValue(step.value, 500));
      }
      break;

    case "assert":
      await executeAssert(scope, step, context);
      break;

    case "capture":
      if (!step.capture_name) throw new Error("A capture requires a variable name.");
      {
        const captured = await readElementValue(scope, step.selector);
        context.vars[step.capture_name] = captured;
        if (captured && step.sensitive !== false) { if (!context.secretValues.includes(captured)) context.secretValues.push(captured); context.sensitiveSelectors ??= []; if (!context.sensitiveSelectors.includes(step.selector)) context.sensitiveSelectors.push(step.selector); }
      }
      break;

    case "js":
      if (!step.value?.trim()) throw new Error("A script step requires code.");
      await scope.evaluate((source) => {
        return new Function(source)();
      }, interpolate(step.value, context));
      break;

    default:
      throw new Error("Unsupported browser step action.");
  }
}

export async function executeStepWithSelector(
  page: Page,
  step: FlowStep,
  overrideSelector: string,
  context: RunnerContext = createRunnerContext(),
): Promise<void> {
  if (!canHealSelector(step)) throw new Error("Selector healing is disabled for this step.");
  const modified = { ...step, selector: overrideSelector };
  await executeStep(page, modified, context);
}

/** Identify sensitive child targets before any debugger or DOM capture observes their previous values. */
export function collectSensitiveStepSelectors(step: FlowStep, context: RunnerContext, depth = 0): string[] {
  if (depth > 8) return [];
  const selector = interpolate(step.selector, context);
  const raw = step.value || ""; const resolved = interpolate(raw, context);
  const privateValue = step.sensitive === true || step.action === "capture" && step.sensitive !== false || ["input", "native_input"].includes(step.action) && (/\{\{[\s\w.-]+\}\}/.test(raw) || context.secretValues.some((secret) => secret && resolved.includes(secret)));
  return [...new Set([...(selector && privateValue ? [selector] : []), ...advancedChildren(step).flatMap((child) => collectSensitiveStepSelectors(child, context, depth + 1))])];
}
