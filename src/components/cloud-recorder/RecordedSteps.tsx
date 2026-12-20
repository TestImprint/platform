import { useEffect, useRef } from "react";
import type { ReviewNote } from "@/lib/step-review";
import { ToolIcon } from "./Inspector";
import type { useInspection } from "./useInspection";

export type RecordedStep = {
  id?: string;
  action: string;
  selector: string;
  value?: string;
  tag_name: string;
  text_content?: string;
  timestamp: number;
  url: string;
  source: string;
  sensitive?: boolean;
  browserContext?: import("@/lib/browser-cloud/context").BrowserContextAction;
  executionContext?: import("@/lib/browser-cloud/context").BrowserExecutionContext;
};

export function hasTarget(step: RecordedStep) {
  return !!step.selector && step.action !== "navigate" && step.action !== "browserContext";
}

type Props = {
  steps: RecordedStep[];
  review: Map<number, ReviewNote[]>;
  live: boolean;
  tools: ReturnType<typeof useInspection>;
  selectedIndex: number;
  pin: (step: RecordedStep) => void;
  beginEdit: (step: RecordedStep) => void;
  deleteStep: (id: string) => void;
  editingId: string | null;
  editSelector: string;
  editValue: string;
  updateSelector: (step: RecordedStep, value: string) => void;
  setEditValue: (value: string) => void;
  saveEdit: () => void;
  cancelEdit: () => void;
};

export default function RecordedSteps({
  steps,
  review,
  live,
  tools,
  selectedIndex,
  pin,
  beginEdit,
  deleteStep,
  editingId,
  editSelector,
  editValue,
  updateSelector,
  setEditValue,
  saveEdit,
  cancelEdit,
}: Props) {
  const list = useRef<HTMLDivElement>(null);
  const lastStepId = steps.at(-1)?.id;
  useEffect(() => {
    if (list.current && lastStepId && !editingId && live) list.current.scrollTop = list.current.scrollHeight;
  }, [lastStepId, editingId, live]);
  return (
    <>
      <header className="cr-steps-head">
        <h2 id="cr-step-title">Recorded steps</h2>
        <span aria-live="polite">{steps.length}</span>
        {review.size > 0 && (
          <button
            type="button"
            className="cr-warnings"
            title="Jump to the first flagged step"
            onClick={() => list.current?.querySelector<HTMLElement>("[data-step-review]")?.focus()}
          >
            {review.size} to review
          </button>
        )}
      </header>
      <div className="cr-scroll" ref={list}>
        {steps.length === 0 && (
          <p className="cr-empty">{live ? "Interact with the page to add steps." : "No steps recorded."}</p>
        )}
        <ol aria-label="Recorded steps">
          {steps.map((step, i) => {
            const isEditing = editingId === step.id;
            const selected = selectedIndex === i;
            const target = live && hasTarget(step);
            const label =
              step.action === "navigate"
                ? step.value
                : step.action === "browserContext"
                  ? step.browserContext?.name
                  : step.selector || (step.sensitive ? "••••••" : step.value);
            const title =
              step.sensitive || !hasTarget(step) ? "" : step.text_content?.trim().split(/\r?\n/, 1)[0];
            return (
              <li key={step.id || i} data-active={selected || isEditing} data-kind={step.action}>
                <div className="cr-step-title">
                  <span className="cr-index">{i + 1}</span>
                  <strong>{step.action}</strong>
                  {title && (
                    <span className="cr-step-target" title={title}>
                      {title}
                    </span>
                  )}
                  {!isEditing && (
                    <div className="cr-actions">
                      <button
                        type="button"
                        onClick={() => beginEdit(step)}
                        aria-label="Edit step"
                        title="Edit step"
                      >
                        <ToolIcon icon="edit" size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={() => step.id && deleteStep(step.id)}
                        aria-label="Delete step"
                        title="Delete step"
                      >
                        <ToolIcon icon="trash" size={15} />
                      </button>
                    </div>
                  )}
                </div>
                {isEditing ? (
                  <form
                    className="cr-editor"
                    onSubmit={(event) => {
                      event.preventDefault();
                      saveEdit();
                    }}
                  >
                    <label>
                      Selector
                      <input
                        aria-label="Step selector"
                        className="cr-field"
                        value={editSelector}
                        onChange={(e) => updateSelector(step, e.target.value)}
                        spellCheck={false}
                      />
                    </label>
                    <label>
                      Value
                      <input
                        aria-label="Step value"
                        className="cr-field"
                        value={editValue}
                        type={step.sensitive ? "password" : "text"}
                        autoComplete="off"
                        onChange={(e) => setEditValue(e.target.value)}
                      />
                    </label>
                    <div>
                      <button className="cr-button cr-primary" type="submit">
                        Save
                      </button>
                      <button className="cr-button" type="button" onClick={cancelEdit}>
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    {target ? (
                      <button
                        type="button"
                        aria-label={`Highlight step ${i + 1}: ${step.selector}`}
                        aria-pressed={selected && tools.pinned}
                        title={step.selector}
                        onPointerEnter={(e) => {
                          if (e.pointerType === "mouse") tools.previewStep(step);
                        }}
                        onPointerLeave={() => tools.previewStep(null)}
                        onFocus={(e) => {
                          if (e.currentTarget.matches(":focus-visible")) tools.previewStep(step);
                        }}
                        onBlur={() => tools.previewStep(null)}
                        onClick={() => {
                          if (selected && tools.pinned) tools.clear();
                          else pin(step);
                        }}
                        className="cr-highlight"
                      >
                        <ToolIcon size={14} icon={selected && tools.pinned ? "pin" : "target"} />
                        <span>{label}</span>
                      </button>
                    ) : (
                      <p className="cr-code" title={label}>
                        {label}
                      </p>
                    )}
                    {step.value && hasTarget(step) && (
                      <p className="cr-code">= {step.sensitive ? "••••••" : step.value}</p>
                    )}
                    {review.get(i)?.map((note) => (
                      <div key={note.kind} data-step-review={note.kind} tabIndex={-1} className="cr-review">
                        <strong>{note.title}</strong>
                        <p>
                          {note.kind === "assertion"
                            ? "Save this flow, then add an assertion to verify the result."
                            : note.detail}
                        </p>
                      </div>
                    ))}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </>
  );
}
