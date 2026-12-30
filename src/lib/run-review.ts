import type { StepResult } from "../components/RunDetailClient";
import { redact } from "./ai-mask";
import { normalizeAssertion } from "./runner/assertions";
import type { FlowStep } from "./runner/types";
import type { SnapshotNode, StepSnapshot } from "./snapshots";

export type ReviewStep = {
  step: StepResult;
  label: string;
  isCheck: boolean;
  expected: string | null;
  phase: string;
};

// One short form for the step list and the timeline.
export function stepDuration({ status, duration }: Pick<StepResult, "status" | "duration">) {
  if (status === "skipped") return "Skipped";
  if (duration == null) return "—";
  return duration < 1000 ? duration + "ms" : (duration / 1000).toFixed(1) + "s";
}

function frozenSteps(raw?: string | null): FlowStep[] {
  if (!raw) return [];
  try {
    const steps = JSON.parse(raw)?.steps;
    return Array.isArray(steps) ? steps : [];
  } catch {
    return [];
  }
}

// Never join a partial/retried result by its position in the results array.
function definitionFor(step: StepResult, definitions: FlowStep[]) {
  const candidate = definitions[step.stepIndex];
  if (!step.stepId || candidate?.id !== step.stepId) return;
  const definition = normalizeAssertion(candidate);
  if (definition.action === step.action || (definition.action === "assert" && step.action === "assertion")) {
    return definition;
  }
}

const inputs = new Set(["input", "native_input", "select", "keypress", "native_keypress", "file_select"]);
const privateField = /password|passwd|passcode|credential|secret|api[ _-]?key|token|one[ _-]?time|\botp\b|\bcvv\b/i;

function safeText(definitions: FlowStep[]) {
  // An input is sometimes echoed in a later assertion or in recorded text.
  const hidden = new Set<string>();
  for (const def of definitions) {
    if (
      !def ||
      !(
        inputs.has(def.action) ||
        def.sensitive ||
        def.mobile?.secret ||
        def.mobile?.command === "type" ||
        def.assertion_type === "value_equals" ||
        privateField.test(def.selector)
      )
    )
      continue;
    for (const value of [def.value, def.mobile?.value, def.mobile?.assertion?.expected]) {
      if (typeof value === "string" && value.trim()) hidden.add(value.trim().toLowerCase());
    }
  }
  return (value: unknown) => {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > 240 ||
      /\{\{|\$\{|\[REDACTED\]|\b[a-z\d_-]{32,}\b/i.test(value)
    )
      return "";
    const clean = redact(value);
    if (clean !== value.trim()) return "";
    const lower = clean.toLowerCase();
    for (const input of hidden) {
      if (lower === input || (input.length >= 3 && lower.includes(input))) return "";
    }
    return clean;
  };
}

// Use simple identifiers as fallback names. Keep CSS syntax out of labels.
function targetLabel(selector: string, safe: (value: unknown) => string) {
  const name =
    selector === "body"
      ? "page"
      : (selector.match(/\[(?:data-test(?:id|-id)?|data-cy|aria-label|name)=["']([\w -]{1,70})["']\]/i)?.[1] ??
        selector.match(/^[.#]([\w-]{1,70})$/)?.[1]);
  return safe(name)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
}

function assertion(def: FlowStep, target: string, safe: (value: unknown) => string): [string, string | null] {
  const value = safe(def.value);
  const quoted = value ? `“${value}”` : "the configured text";
  const subject = target || "element";
  const name = subject[0].toUpperCase() + subject.slice(1);
  const shortText = value && value.length <= 64;
  switch (def.assertion_type ?? "exists") {
    case "exists":
      return [name + " exists", "Element exists"];
    case "absent":
      return [name + " is absent", "No matching element"];
    case "visible":
      return [
        shortText ? name + " shows " + quoted : name + " is visible",
        value ? "Visible text " + quoted : def.value ? "Configured text is visible" : "Element is visible",
      ];
    case "text_equals":
      return [
        shortText ? name + " reads " + quoted : "Check " + subject + " text",
        def.value === "" ? "Empty text" : value ? "Exact text " + quoted : "Exact text match",
      ];
    case "text_contains":
      return [shortText ? name + " contains " + quoted : "Check " + subject + " text", "Text contains " + quoted];
    case "value_equals":
      return [
        "Check " + (target || "field") + " value",
        def.value === "" ? "Empty field" : "Field value matches the configured input",
      ];
    case "count":
      return [
        "Check " + subject + " count",
        /^\d+$/.test(value)
          ? `Exactly ${value} matching element${value === "1" ? "" : "s"}`
          : "Configured element count",
      ];
    case "url":
      return [
        "Check page URL",
        value && !/[?#@]/.test(value) ? "URL contains " + quoted : "URL contains the configured text",
      ];
    default:
      return ["Check " + subject, null];
  }
}

const actions = new Map(
  Object.entries({
    navigate: "Open page",
    launch: "Launch app",
    wait: "Wait",
    capture: "Capture value",
    js: "Run script",
    click: "Click",
    dblclick: "Double-click",
    right_click: "Right-click",
    file_select: "Choose file",
    input: "Enter",
    select: "Select",
    keypress: "Press key",
    screenshot: "Capture screenshot",
    api: "Send API request",
    mobile: "Mobile action",
    advanced: "Advanced step",
    browserContext: "Change browser context",
    webauthn: "Use authenticator",
    external_test: "External test",
    native_scroll: "Scroll",
    native_rightclick: "Right-click",
  }),
);

function describe(step: StepResult, def: FlowStep | undefined, safe: (value: unknown) => string) {
  const action = step.action;
  const browserCheck = action === "assert" || action === "assertion";
  const mobileCheck =
    action === "mobile" && typeof def?.mobile?.command === "string" && def.mobile.command.startsWith("assert");
  const api = action === "api" ? def?.api?.assertions : undefined;
  const isCheck =
    browserCheck ||
    !!mobileCheck ||
    !!(api?.status || api?.json?.length || api?.schema || api?.xml?.length || api?.soapFault) ||
    (action === "advanced" && ["networkAssert", "downloadCheck"].includes(def?.advanced?.kind ?? "")) ||
    (action === "webauthn" && def?.webauthn?.command === "assertCredentials");
  const selector = typeof step.selector === "string" ? step.selector : "";
  const sensitive = def?.sensitive || def?.mobile?.secret || privateField.test(selector);
  const target = sensitive ? "" : targetLabel(selector, safe);
  const title =
    sensitive || inputs.has(action) || def?.mobile?.command === "type"
      ? ""
      : safe(def?.text_content) || safe(def?.accessible_name);
  let label = actions.get(action.replace(/^native_(input|keypress|click|dblclick)$/, "$1")) || "Run step";
  let expected: string | null = null;
  if (browserCheck) {
    if (def && !sensitive) {
      const [fallback, condition] = assertion(def, target, safe);
      label = title && title !== def.value ? title : fallback;
      expected = condition;
    } else label = sensitive ? "Check protected field" : "Check " + (target || "element");
  } else if (action === "input" || action === "native_input") {
    label = "Enter " + (sensitive ? "protected value" : target || "field value");
  } else if (action === "api") {
    const method = def?.api?.method;
    const status = api?.status;
    if (method && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method)) label = method + " request";
    if (!sensitive && typeof status === "number") expected = "HTTP status " + status;
    else if (isCheck) expected = "Response meets configured checks";
    label = title || label;
  } else if (isCheck) {
    label =
      title ||
      (mobileCheck
        ? "Check mobile app"
        : action === "webauthn"
          ? "Check authenticator"
          : def?.advanced?.kind === "downloadCheck"
            ? "Check download"
            : "Check network requests");
  } else if (
    title &&
    ["navigate", "click", "dblclick", "right_click", "native_click", "native_dblclick"].includes(action)
  ) {
    label = title;
  } else if (["click", "dblclick", "native_click", "native_dblclick", "right_click", "select"].includes(action)) {
    label += " " + (target || (action === "select" ? "option" : "element"));
  }
  return { step, label, expected, isCheck, target };
}

// Use task transitions rather than a route, product, or step-number map.
// Assertions normally stay with the action they verify.
function transition({ label, target, step, isCheck }: ReturnType<typeof describe>) {
  const hint = (label + " " + target).toLowerCase();
  if (/\b(order review|review order|checkout summary|order summary)\b/.test(hint) && !/\bcontinue\b/.test(hint))
    return "Order review";
  if (/\b(order confirmation|order confirmed|order complete|finish|place order|submit order)\b/.test(hint))
    return "Confirmation & reset";
  if (isCheck) return;
  if (/\b(log ?out|sign ?out)\b/.test(hint)) return "Sign out";
  if (/\b(log ?in|sign ?in|username)\b/.test(hint)) return "Sign in";
  if (/\b(sign ?up|register|create account)\b/.test(hint)) return "Registration";
  if (/\b(checkout|check out|shipping address|delivery address)\b/.test(hint)) return "Checkout details";
  if (/\b(payment|billing|pay now)\b/.test(hint)) return "Payment";
  if (/\b(add to (cart|basket)|view cart|edit cart|remove from cart)\b/.test(hint)) return "Edit cart";
  if (/\b(search|filter|sort results)\b/.test(hint)) return "Search & filter";
  if (step.action === "api") return "API requests";
}

export function reviewSteps(steps: StepResult[], executionDefinition?: string | null): ReviewStep[] {
  const definitions = frozenSteps(executionDefinition);
  const safe = safeText(definitions);
  const rows = steps.map((step) => describe(step, definitionFor(step, definitions), safe));
  let phase = rows.slice(0, 4).map(transition).find(Boolean) || "Test steps";
  let start = 0;
  const occurrences = new Map<string, number>([[phase, 1]]);
  return rows.map((row, index) => {
    const next = transition(row);
    const navigation = row.step.action === "navigate" && index > start;
    if ((next && phase !== next) || navigation || index - start >= 15) {
      phase = next || (navigation ? row.label : phase);
      start = index;
      occurrences.set(phase, (occurrences.get(phase) || 0) + 1);
    }
    const occurrence = occurrences.get(phase) || 1;
    const { step, label, expected, isCheck } = row;
    return { step, label, expected, isCheck, phase: occurrence > 1 ? `${phase} · ${occurrence}` : phase };
  });
}

const isHidden = (node: SnapshotNode) =>
  node.style.display === "none" ||
  ["hidden", "collapse"].includes(node.style.visibility) ||
  !(node.rect.width > 0 && node.rect.height > 0);

// node.text holds only an element's own text. The runner reads what is rendered.
function renderedText(target: SnapshotNode, nodes: SnapshotNode[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const read = (node: SnapshotNode, depth: number): string =>
    node.children
      .map((child) => {
        if (typeof child === "string") return child;
        const next = byId.get(child.ref);
        return !next || depth > 80 || next.style.display === "none" ? "" : read(next, depth + 1);
      })
      .join("");
  return (read(target, 0) || target.text || "").replace(/\s+/g, " ").trim();
}

// Captures resolve targets with querySelectorAll, so they miss the selectors
// only Playwright understands.
const playwrightOnly = /^\s*(?:\/\/|\.\.|\(|["'])|^[\w:-]+=|>>|:(?:has-text|text|visible|nth-match|above|below|near|left-of|right-of)\b/;

// Runner errors leave the actual value out on purpose, so read it from the
// capture taken after the step. Null means the capture cannot answer.
export function capturedActual({ step, isCheck, expected }: ReviewStep, snapshot: StepSnapshot): string | null {
  if (!isCheck || !expected || snapshot.kind !== "dom") return null;
  if (expected.startsWith("URL ")) return snapshot.url ? snapshot.url + " (query and hash not captured)" : null;
  if (/element count$|^Exactly \d+ matching/.test(expected)) {
    const count = /got (\d+)$/.exec(step.errorMessage ?? "")?.[1];
    return count ? `${count} matching element${count === "1" ? "" : "s"}` : null;
  }
  if (!step.selector) return null;
  const target = snapshot.nodes.find((node) => snapshot.targetNodeIds.includes(node.id));
  if (!target)
    return snapshot.truncated || playwrightOnly.test(step.selector) ? null : "No matching element in the capture";
  if (/^(?:Element is visible|Visible text|Configured text is visible)/.test(expected) && isHidden(target))
    return "Element is hidden";
  if (["Element exists", "Element is visible", "No matching element"].includes(expected)) return "Element found";
  if (["input", "textarea", "select"].includes(target.tag)) return target.attrs.value || "Empty";
  return renderedText(target, snapshot.nodes) || "Empty";
}
