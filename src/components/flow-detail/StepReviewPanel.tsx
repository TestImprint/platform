import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { reviewRulesFromAddons, type InstalledAddon } from "@/lib/addons";
import { fetchJson } from "@/lib/fetch-json";
import { reviewSteps } from "@/lib/step-review";
import type { FlowStep } from "@/lib/runner/types";
import { validateSelector } from "./validate-selector";

type Props = {
  workspaceId: string;
  steps: FlowStep[];
  onAssertion?: (selector: string) => void;
};

function DraftAssertion({ onAdd }: { onAdd: (selector: string) => void }) {
  const [selector, setSelector] = useState("");
  const [open, setOpen] = useState(false);
  const syntax = validateSelector(selector);
  const button = "rounded-md border border-cyan-300/30 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-300/10";
  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} className={button + " mt-2"}>Draft assertion</button>;
  }
  return (
    <form className="mt-3 grid gap-2" onSubmit={event => {
      event.preventDefault();
      if (syntax?.kind === "ok") onAdd(selector.trim());
    }}>
      <label className="grid gap-1.5 text-sm text-slate-200">
        Element that should be visible
        <input autoFocus required value={selector} onChange={event => setSelector(event.target.value)}
          autoComplete="off" aria-invalid={syntax?.kind === "error"} spellCheck={false} maxLength={2048} placeholder='[data-qa="confirmation"]'
          className="w-full min-w-0 rounded-md border border-white/15 bg-black/20 px-3 py-2 font-mono text-xs text-white focus:border-cyan-300" />
      </label>
      {syntax?.kind === "error" && <p role="alert" className="text-xs text-rose-200">Enter a valid CSS selector.</p>}
      <p className="text-xs text-slate-400">Adds a visibility check at the end of your draft. Review it before saving.</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={button + " disabled:opacity-45"} disabled={syntax?.kind !== "ok"}>Add to draft</button>
        <button type="button" className="px-2 text-xs text-slate-300 hover:text-white" onClick={() => setOpen(false)}>Cancel assertion</button>
      </div>
    </form>
  );
}

const toolNames = {
  repeat: "Repeat Click Detector",
  http: "Navigation Watch",
  hostname: "Navigation Watch",
  assertion: "Assertion Coach",
};

export function StepReviewPanel({ workspaceId, steps, onAssertion }: Props) {
  const addons = useQuery({
    queryKey: ["addons", workspaceId],
    queryFn: ({ signal }) => fetchJson<{ addons: InstalledAddon[] }>("/api/addons", { signal }),
    staleTime: 0,
    retry: false,
  });
  const notes = useMemo(() => reviewSteps(steps, reviewRulesFromAddons(addons.data?.addons ?? []), true), [addons.data, steps]);
  if (!notes.length) return null;
  return (
    <section aria-label="Add-on review" className="border-b border-white/10 bg-amber-200/[0.025] px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-amber-100">Add-on review</h3>
        <span className="text-xs text-slate-400">{notes.length} {notes.length === 1 ? "suggestion" : "suggestions"} · Optional</span>
      </div>
      <ul className="mt-3 grid max-h-[min(65dvh,28rem)] gap-4 overflow-y-auto overscroll-contain">
        {notes.map(note => (
          <li key={note.kind + note.index} className="flex min-w-0 items-start gap-3 text-sm">
            <button type="button" title="Jump to step" onClick={() => document.getElementById("review-step-" + note.index)?.focus()}
              className="shrink-0 rounded-md bg-cyan-300/10 px-2 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-300/20">
              Step {note.index + 1}
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <strong className="font-medium text-slate-100">{note.title}</strong>
                <span className="text-xs text-slate-400">{toolNames[note.kind]}</span>
              </div>
              <p className="mt-0.5 text-xs leading-5 text-slate-300">{note.detail}</p>
              {note.kind === "assertion" && onAssertion && <DraftAssertion onAdd={onAssertion} />}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
