import type { TestCaseDetail } from "@/lib/types";

export type Step = TestCaseDetail["steps"][number];
type Phase = "Setup" | "Teardown";
export type Branch = {
  step: Step;
  index: number;
  phase?: Phase;
  children: Branch[];
};
const setup = /^(?:before hooks|before(?:each|all) hook)$/i;
const teardown = /^(?:after hooks|after(?:each|all) hook)$/i;
const assertion = /^(?:expect(?:\s+["'“]|\.|\()|assert(?:ion)?\s+["'“])/i;
function phase(text: string): Phase | undefined {
  if (setup.test(text)) return "Setup";
  if (teardown.test(text)) return "Teardown";
}
function equal(a: Step, b: Step) {
  return a.instruction === b.instruction && a.expectedResult === b.expectedResult;
}

// Only consecutive identical assertions at the same level can be folded.
// Keep every original index and expectation available when expanded.
export function outlineGroups(nodes: Branch[]) {
  const groups: Branch[][] = [];
  for (const node of nodes) {
    const group = groups.at(-1);
    if (group && !node.children.length && !group[0].children.length &&
        assertion.test(node.step.instruction) && equal(group[0].step, node.step)) {
      group.push(node);
    } else groups.push([node]);
  }
  return groups;
}

export function outline(steps: Step[]) {
  const roots: Branch[] = [];
  const stack: Branch[] = [];
  const legacy = steps.length > 0 && steps.every(s => s.qaseDepth == null);
  const automation = steps.some(s => phase(s.instruction)) ||
    steps.filter(s => assertion.test(s.instruction)).length >= 2;
  for (const [index, step] of steps.entries()) {
    const node: Branch = { step, index, phase: phase(step.instruction), children: [] };
    let depth = Math.max(0, Math.min(step.qaseDepth ?? 0, stack.length, 20));
    if (legacy) {
      // Never persist guessed depths. Only group a trailing run of checks
      // when an explicit teardown wrapper and its hook start that suffix.
      const parent = stack[0];
      if (parent && node.phase && parent.phase === node.phase &&
          /^(before|after) hooks$/i.test(parent.step.instruction) &&
          !/ hooks$/i.test(step.instruction)) depth = 1;
      else if (parent?.phase === "Teardown" && stack[1]?.phase === "Teardown" &&
          assertion.test(step.instruction) && (stack.length === 3 ||
            steps.slice(index).every(s => assertion.test(s.instruction)))) depth = 2;
    }
    stack.length = depth;
    const parent = stack.at(-1);
    (parent ? parent.children : roots).push(node);
    stack.push(node);
  }
  return { roots, legacy, automation };
}

// Local mirror of the server's promotion of the deleted parent's descendants.
export function withoutStep(steps: Step[], id: string) {
  const i = steps.findIndex(step => step.id === id);
  if (i < 0) return steps;
  const next = steps.slice();
  const [removed] = next.splice(i, 1);
  if (removed.qaseDepth != null) {
    for (let j = i; j < next.length && (next[j].qaseDepth ?? 0) > removed.qaseDepth; j++) {
      const step = next[j];
      next[j] = { ...step, qaseDepth: (step.qaseDepth ?? 1) - 1 };
    }
  }
  return next;
}
