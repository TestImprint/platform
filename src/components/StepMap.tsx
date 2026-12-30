import { useEffect, useRef } from "react";
import { stepDuration } from "@/lib/run-review";

type Step = { action: string; stepIndex: number; status: string; duration: number | null };
type Props = { steps: Step[]; selected?: number; onSelect: (index: number) => void };

/** One segment per step, sized by duration. Selecting a segment opens its step. */
export default function StepMap({ steps, selected, onSelect }: Props) {
  const track = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const parent = track.current;
    const active = parent?.querySelector<HTMLElement>("[aria-current=step]");
    if (!parent || !active) return;
    const bounds = parent.getBoundingClientRect(), box = active.getBoundingClientRect();
    if (box.left < bounds.left || box.right > bounds.right)
      parent.scrollLeft += box.left - bounds.left - (bounds.width - box.width) / 2;
  }, [selected]);
  if (!steps.length) return null;
  return <section className="ws-map" aria-label="Run timeline">
    <header>
      <strong>Run timeline</strong>
      <span>Sized by duration</span>
    </header>
    <div className="ws-track" ref={track}>
      {steps.map((step, position) => {
        const ms = step.status === "skipped" ? 0 : step.duration || 0;
        const time = stepDuration(step);
        const label = ["Jump to step " + (step.stepIndex + 1), step.action, step.status, ms > 0 && time].filter(Boolean).join(" · ");
        return <button type="button" key={position} title={label} aria-label={label}
          data-tone={step.status} data-stub={!ms}
          aria-current={step.stepIndex === selected ? "step" : undefined}
          style={ms ? { flexGrow: ms } : undefined}
          onClick={() => onSelect(step.stepIndex)}>
          {step.stepIndex + 1}{ms > 0 && " · " + time}
        </button>;
      })}
    </div>
  </section>;
}
