import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { TestCaseDetail } from "@/lib/types";
import { outline, outlineGroups, type Branch, type Step } from "./outline";
import { hint, qasePost, secondary } from "./shared";
import ManualDraft from "./ManualDraft";

type Props = {
  testCase: TestCaseDetail;
  steps: Step[];
  setSteps: (steps: Step[]) => void;
  editable: boolean;
  children: ReactNode;
};

function StepText({ step }: { step: Step }) {
  return <div className="min-w-0 flex-1 whitespace-pre-wrap text-sm leading-6 text-white [overflow-wrap:anywhere]">
    {step.instruction}
    {step.expectedResult && <p className="mt-0.5 text-xs leading-5 text-slate-300">
      <span className="mr-2 font-semibold text-emerald-300">Expected</span>{step.expectedResult}
    </p>}
  </div>;
}

function number(node: Branch) {
  return <span className="min-w-6 shrink-0 text-right font-mono text-xs leading-6 tabular-nums text-slate-400">{node.index + 1}</span>;
}

function StepTree({ nodes, depth = 0 }: { nodes: Branch[]; depth?: number }) {
  return <ol className={"min-w-0 divide-y divide-white/5 " + (depth && depth <= 4 ? "ml-3 border-l border-white/10 sm:ml-6" : "")}>
    {outlineGroups(nodes).map(group => {
      const first = group[0];
      const repeated = group.length > 1;
      const phase = depth === 0 ? first.phase : undefined;
      const expandable = first.children.length > 0 || repeated || phase;
      if (!expandable) return <li key={first.step.id} className="flex gap-3 px-2 py-3">
        {number(first)}<StepText step={first.step} />
      </li>;
      return <li key={first.step.id}>
        <details className="[&[open]>summary>svg]:rotate-90" open={!phase && !repeated}>
          <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-3 hover:bg-white/5 focus-visible:outline-cyan-400 [&::-webkit-details-marker]:hidden">
            <svg aria-hidden="true" className="ml-2 size-4 shrink-0 text-slate-400 transition-transform motion-reduce:transition-none" viewBox="0 0 16 16" fill="none">
              <path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            {phase ? <span className="min-w-0 flex-1 text-sm font-semibold text-white">{phase}
              <span className="ml-2 text-xs font-normal text-slate-400">{first.step.instruction}</span>
            </span> : <StepText step={first.step} />}
            {repeated && <span className="rounded-md border border-cyan-400/20 bg-cyan-400/10 px-2 py-1 text-xs font-semibold text-cyan-200">{group.length} checks</span>}
            {!repeated && !phase && <span className={hint}>Step {first.index + 1}</span>}
          </summary>
          {phase && <div className="flex gap-3 px-2 py-2">{number(first)}<StepText step={first.step} /></div>}
          {repeated ? <ol className="ml-3 border-l border-white/10 sm:ml-6">
            {group.map(node => <li key={node.step.id} className="flex gap-3 px-2 py-1.5">{number(node)}<StepText step={node.step} /></li>)}
          </ol> : first.children.length > 0 && <StepTree nodes={first.children} depth={depth + 1} />}
        </details>
      </li>;
    })}
  </ol>;
}

export function CaseSteps({ testCase, steps, setSteps, editable, children }: Props) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error?: boolean; text: string }>();
  const cache = useQueryClient();
  const ref = testCase.externalId?.match(/^qase:([A-Z]{2,10}):([0-9]+)$/);
  if (!ref || !testCase.qaseCaseId || Number(ref[2]) !== testCase.qaseCaseId || !steps.length) {
    return <>
      <div className="border-b border-white/5 bg-white/[0.02] px-6 py-5">
        <h2 className="font-display text-lg font-bold text-white">Manual Steps</h2>
      </div>
      {children}
    </>;
  }
  const { roots, automation, legacy } = outline(steps);
  const reference = ref[1] + "-" + ref[2];

  async function restore() {
    if (busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await qasePost<{ steps: Step[] }>("cases/" + testCase.id + "/restore-nesting", {});
      setSteps(result.steps);
      setNotice({ text: result.steps.some(step => step.qaseDepth) ? "Original Qase nesting restored." : "Qase confirmed these steps have no nesting." });
      void cache.invalidateQueries({ queryKey: ["test-cases", testCase.id] });
    } catch (err) {
      setNotice({ error: true, text: err instanceof Error ? err.message : "Could not check the original steps." });
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label="Qase steps">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-white/[0.02] px-4 py-4 sm:px-6">
      <div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="font-display text-lg font-bold text-white">Test steps</h2>
          <span className="font-mono text-xs font-medium text-cyan-200">{reference}</span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
          {automation && <span className="font-medium text-cyan-300" title="Detected from hook and assertion names. This does not change the automation status.">Automation detected</span>}
          <span>{steps.length} {steps.length === 1 ? "step" : "steps"}</span>
        </div>
      </div>
      <div role="group" aria-label="Step view" className="inline-flex rounded-lg border border-white/10 bg-black/10 p-1">
        {["Grouped", "All steps"].map((label, index) => <button type="button" key={label}
          aria-pressed={all === !!index} disabled={busy} onClick={() => setAll(!!index)}
          className="rounded-md px-3 py-1.5 text-xs! font-semibold text-slate-400 hover:text-white aria-pressed:bg-cyan-400/15 aria-pressed:text-cyan-200">{label}</button>)}
      </div>
    </header>
    {all ? children : <div className="px-3 py-1 sm:px-5">
      <StepTree nodes={roots} />
      {(legacy || notice) && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-1 py-3">
        <p role={notice?.error ? "alert" : "status"} className={(notice?.error ? "text-rose-300" : hint) + " min-w-[min(100%,15rem)] flex-1 text-xs"}>
          {notice?.text || (editable ? "Grouped by step names. Restore nesting checks Qase and saves the hierarchy only if every step matches." : "Groups are inferred from the imported step names.")}
        </p>
        {legacy && editable && <button type="button" className={secondary} disabled={busy} onClick={restore}>{busy ? "Checking Qase…" : "Restore nesting"}</button>}
      </div>}
    </div>}
    {editable && <ManualDraft key={testCase.id} testCase={testCase} reference={reference} />}
  </section>;
}
