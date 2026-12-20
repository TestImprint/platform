import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";

type Step = { target: string; title: string; body: string };
type ChangeTarget = (target?: string) => void;

function useTourSteps(): Step[] {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const compact = user?.compactMode;
  const cases = compact ? "Test Cases" : "Test library → Test Cases";
  return [
    {
      target: "Workspace",
      title: "Choose your workspace",
      body: "Check the team name here or switch workspaces. Each team has its own tests and results. This tour keeps your page open.",
    },
    {
      target: "Dashboard",
      title: "Start with your dashboard",
      body: compact
        ? "Compact view shows assigned failures and active runs. Choose More tools for other workflows, or return to Full in Settings → Profile."
        : "Follow the first test guide, then check run activity and recent results. Your work queue shows failures, active runs, reviews and release blockers.",
    },
    {
      target: "Tests",
      title: "Find automated tests",
      body: can(workspace, "flows:write")
        ? "Open Tests to edit a browser flow. Choose New API test to send a request and check the response."
        : "Open Tests to browse your team’s browser flows and API checks. Select a test to inspect the steps and assertions.",
    },
    {
      target: "Test Cases",
      title: "Explore test cases",
      body: can(workspace, "cases:write")
        ? "In " + cases + ", use Import for Playwright, pytest or .NET tests. Choose Export to download cases."
        : "Open " + cases + " to read the steps and expected results or export cases. Importing tests requires the Edit test cases permission.",
    },
    {
      target: "Suites",
      title: "Group tests into suites",
      body: (can(workspace, "suites:write")
        ? "Open Suites to create a group of tests for a workflow like checkout."
        : "Open Suites to see which tests your team groups together.")
        + (can(workspace, "runs:execute") ? " Run the suite to check them together." : ""),
    },
    {
      target: "Runs",
      title: "Inspect a run",
      body: "Open Runs and select a result. Follow the steps in order and look at the screenshots or request details to see what happened.",
    },
    {
      target: "Failures",
      title: "Investigate failures",
      body: can(workspace, "runs:review")
        ? "Compare affected runs in Failures. Review the evidence before you assign an owner or resolve the issue."
        : "Open Failures to see recurring problems and follow the evidence back to the affected runs.",
    },
    {
      target: "Releases",
      title: "Check release readiness",
      body: (compact ? "Under More tools, open Releases" : "Check Releases") + " for planned tests, passing results and problems that could hold up sign-off.",
    },
    {
      target: "Search",
      title: "Search your workspace",
      body: "Use Ctrl K or ⌘ K to find a test or run. Open Help and preferences → Take a tour to revisit this guide.",
    },
  ];
}

// Only scroll the sidebar. Scrolling an anchor into view on the whole page
// would move the underlying editor when the tour ends.
function positionGuide(anchor: HTMLElement | null, highlight: HTMLElement, panel: HTMLElement) {
  const nav = anchor?.closest("nav");
  if (anchor && nav) {
    const bounds = nav.getBoundingClientRect();
    const item = anchor.getBoundingClientRect();
    if (item.top < bounds.top || item.bottom > bounds.bottom) {
      nav.scrollTop += item.top - bounds.top - (bounds.height - item.height) / 2;
    }
  }

  const margin = 12;
  const gap = 18;
  const { clientWidth: width, clientHeight: height } = panel.parentElement!;
  const rect = anchor?.getBoundingClientRect();
  const clamp = (n: number, max: number) => Math.max(margin, Math.min(n, max - margin));
  const maxWidth = Math.min(364, width - 2 * margin);
  panel.style.width = `${maxWidth}px`;
  panel.style.maxHeight = `${height - 2 * margin}px`;

  if (!rect?.width || rect.top < 0 || rect.bottom > height) {
    // A missing target should never stop someone from continuing or closing.
    Object.assign(highlight.style, { width: "0", height: "0" });
    panel.style.left = `${(width - maxWidth) / 2}px`;
    panel.style.top = `${(height - panel.offsetHeight) / 2}px`;
    return;
  }

  Object.assign(highlight.style, {
    left: `${rect.left - 3}px`, top: `${rect.top - 3}px`,
    width: `${rect.width + 6}px`, height: `${rect.height + 6}px`,
  });
  const right = width - rect.right - gap - margin;
  if (right >= 268) {
    panel.style.width = `${Math.min(maxWidth, right)}px`;
    panel.style.left = `${rect.right + gap}px`;
    panel.style.top = `${clamp(rect.top + (rect.height - panel.offsetHeight) / 2, height - panel.offsetHeight)}px`;
  } else {
    // Use the larger space above or below the anchor on narrow screens.
    const below = height - rect.bottom >= rect.top;
    const available = (below ? height - rect.bottom : rect.top) - gap - margin;
    panel.style.maxHeight = `${Math.max(160, available)}px`;
    panel.style.left = `${clamp(rect.right - maxWidth, width - maxWidth)}px`;
    panel.style.top = `${below ? rect.bottom + gap : rect.top - gap - panel.offsetHeight}px`;
  }
}

function TourDialog({ steps, index, onChange }: { steps: Step[]; index: number; onChange: ChangeTarget }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const highlight = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const step = steps[index];
  const previous = () => {
    // Back becomes disabled on the first step.
    if (index === 1) next.current?.focus();
    if (index > 0) onChange(steps[index - 1].target);
  };
  const advance = () => onChange(steps[index + 1]?.target);

  useLayoutEffect(() => {
    const modal = dialog.current!;
    const nav = document.querySelector("#workspace-sidebar nav");
    const scroll = nav?.scrollTop;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    modal.showModal();
    next.current?.focus();
    return () => {
      modal.close();
      document.body.style.overflow = overflow;
      if (nav && scroll != null) nav.scrollTop = scroll;
    };
  }, []);

  useLayoutEffect(() => {
    const anchor = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
    const position = () => positionGuide(anchor, highlight.current!, panel.current!);
    const observer = new ResizeObserver(position);
    observer.observe(dialog.current!);
    position();
    if (anchor) observer.observe(anchor);
    return () => observer.disconnect();
  }, [step.target]);

  function handleKey(event: KeyboardEvent<HTMLDialogElement>) {
    event.stopPropagation();
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
    } else if (event.key === "Tab") {
      if (event.shiftKey && document.activeElement === close.current) {
        event.preventDefault();
        next.current?.focus();
      } else if (!event.shiftKey && document.activeElement === next.current) {
        event.preventDefault();
        close.current?.focus();
      }
    } else if (!event.altKey && !event.metaKey && !event.ctrlKey && ["ArrowRight", "ArrowLeft"].includes(event.key)) {
      event.preventDefault();
      if (event.key === "ArrowRight") advance();
      else previous();
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label="Workspace tour"
      aria-describedby="tour-step"
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-transparent p-0 text-slate-100 backdrop:bg-transparent"
      onCancel={(event) => { event.preventDefault(); onChange(); }}
      onKeyDown={handleKey}
    >
      <div
        ref={highlight}
        aria-hidden="true"
        className="pointer-events-none absolute rounded-[10px]"
        style={{ boxShadow: "0 0 0 2px #67e8f9, 0 0 0 150vmax rgb(3 7 15 / 74%)" }}
      />
      <div ref={panel} className="absolute flex flex-col overflow-hidden rounded-xl border border-white/15 bg-[var(--workspace-panel)] shadow-2xl">
        <button ref={close} type="button" aria-label="Close tour" onClick={() => onChange()} className="absolute right-3 top-2.5 grid size-8 place-items-center rounded-md text-slate-400 hover:bg-white/10 hover:text-white">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="m3 3 10 10M13 3 3 13" /></svg>
        </button>
        <div id="tour-step" aria-live="polite" aria-atomic="true" className="flex min-h-0 flex-col">
          <p className="px-5 pt-4 text-xs font-semibold tracking-widest text-cyan-300 uppercase">Step {index + 1} of {steps.length}</p>
          <div aria-hidden="true" className="mx-5 mt-3 flex gap-1">
            {steps.map(({ target }, i) => <span key={target} className={`h-1 flex-1 rounded-full ${i <= index ? "bg-cyan-300" : "bg-white/10"}`} />)}
          </div>
          <div key={step.target} className="overflow-y-auto px-4 py-3 sm:px-5 sm:py-4">
            <h2 className="font-display text-xl font-semibold tracking-tight text-white">{step.title}</h2>
            <p className="mt-1.5 text-sm text-slate-300 sm:leading-relaxed">{step.body}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0 border-t border-white/10 px-3 py-2 text-sm sm:px-4 sm:py-3 font-medium">
          <button type="button" className="mr-auto min-h-9 rounded-md px-1 text-slate-400 hover:text-white" onClick={() => onChange()}>Skip tour</button>
          <button type="button" disabled={!index} className="min-h-9 rounded-md px-3 hover:bg-white/5 disabled:opacity-40" onClick={previous}>Back</button>
          <button ref={next} type="button" className="min-h-9 min-w-20 rounded-md bg-cyan-300 px-3 font-semibold text-slate-950 hover:bg-cyan-200" onClick={advance}>
            {index === steps.length - 1 ? "Finish" : "Next"}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export default function WorkspaceTour({ target, onChange }: { target?: string; onChange: ChangeTarget }) {
  const steps = useTourSteps();
  const index = steps.findIndex((step) => step.target === target);
  return index >= 0 ? <TourDialog steps={steps} index={index} onChange={onChange} /> : null;
}
