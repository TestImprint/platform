import type { ReviewRules } from "./addons";
import type { FlowStep } from "./runner/types";

type Step = Omit<FlowStep, "id">;
export type ReviewNote = {
  index: number;
  kind: "repeat" | "http" | "hostname" | "assertion";
  title: string;
  detail: string;
};

const interactions = new Set(["click", "input", "keypress", "navigate", "select"]);

function pageAddress(step: Step) {
  const address = step.action === "navigate" ? step.value || step.url : step.url;
  if (typeof address !== "string" || !/^https?:\/\//i.test(address) || address.includes("{{")) return;
  try {
    return new URL(address);
  } catch {
    // Partial URLs are expected while typing in the step editor.
    return;
  }
}

// Review recorded metadata locally. Neither the input nor the output is sent
// to an add-on, and no URL, selector or entered value appears in a note.
export function reviewSteps(steps: readonly Step[], rules: ReviewRules, complete: boolean): ReviewNote[] {
  const { repeatClicks, navigationWatch, assertionCoach } = rules;
  const notes: ReviewNote[] = [];
  if (!repeatClicks && !navigationWatch && !assertionCoach) return notes;

  const pages = new Map<string, { hostname: string; protocol: string }>();
  let previousContext = "";
  let lastAction = -1;
  let lastAssertion = -1;
  let tab = "main";
  steps.forEach((step, index) => {
    if (step.action === "browserContext") {
      const context = step.browserContext;
      if (context?.command === "closeTab") tab = context.returnTo || "main";
      else if (context?.name) tab = context.name;
      return;
    }
    if (step.action === "assert") lastAssertion = index;
    if (interactions.has(step.action)) lastAction = index;
    if (step.sensitive || !(interactions.has(step.action) || step.action === "assert")) return;

    const key = JSON.stringify([step.executionContext?.tab || tab, step.executionContext?.framePath || []]);
    const previous = steps[index - 1];
    if (repeatClicks && step.action === "click" && previous?.action === "click" &&
        !previous.sensitive && key === previousContext && step.selector && step.selector === previous.selector &&
        step.url && step.url === previous.url && previous.timestamp > 0) {
      const gap = step.timestamp - previous.timestamp;
      if (gap >= 0 && gap <= repeatClicks.windowMs) {
        notes.push({ index, kind: "repeat", title: "Possible repeat click",
          detail: "Same target as step " + index + ", " + gap + " ms later. Keep both if you intended a double-click." });
      }
    }
    previousContext = key;

    if (!navigationWatch) return;
    const page = pageAddress(step);
    if (!page) return;
    const last = pages.get(key);
    const changed = !!last && last.hostname !== page.hostname;
    if (changed && navigationWatch.warnOnHostChange) {
      notes.push({ index, kind: "hostname", title: "Hostname changed",
        detail: "Check that this step belongs on the new site." });
    }
    if (navigationWatch.warnOnHttp && page.protocol === "http:" && (changed || last?.protocol !== "http:")) {
      notes.push({ index, kind: "http", title: "Page uses HTTP",
        detail: "Check the address before entering test data." });
    }
    pages.set(key, { hostname: page.hostname, protocol: page.protocol });
  });

  if (complete && assertionCoach && lastAction >= 0 &&
      (lastAssertion < 0 || (assertionCoach.checkAfterLastAction && lastAssertion < lastAction))) {
    notes.push({ index: lastAction, kind: "assertion",
      title: lastAssertion < 0 ? "No browser assertion" : "Final action is unchecked",
      detail: "Add a check for the expected result, such as a visible confirmation." });
  }
  return notes;
}
