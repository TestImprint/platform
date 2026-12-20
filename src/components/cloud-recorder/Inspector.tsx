import { useState } from "react";
import type { InspectionRect, InspectionResult } from "@/lib/browser-cloud/inspection";
import type { useInspection } from "./useInspection";

export const viewport = { width: 1280, height: 720 };

const paths = {
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2C6 7 6 17 12 22c6-5 6-15 0-20Z",
  bag: "M4 7h16l1 14H3L4 7ZM8 9V6a4 4 0 1 1 8 0v3",
  server: "M4 3h16q1 0 1 1v5q0 1-1 1H4q-1 0-1-1V4q0-1 1-1Zm0 11h16q1 0 1 1v5q0 1-1 1H4q-1 0-1-1v-5q0-1 1-1ZM7 6.5h.3M7 17.5h.3",
  shield: "M12 2c2 2 6 3 9 3v6q0 7-9 11-9-4-9-11V5q6-1 9-3ZM8 12l3 3 5-6",
  insert: "M5 6h13M5 6v13M5 6l14 14",
  checklist: "m2 6 2 2 4-4m-6 9 2 2 4-4m-6 9 2 2 4-4m4-12h9m-9 7h9m-9 7h9",
  save: "M4 3h12l5 5v12a1 1 0 0 1-1 1H4q-1 0-1-1V4q0-1 1-1Zm3 0v6h9V3M7 21v-8h10v8",
  stop: "M5 5h14v14H5z",
  inspect: "M9 3H4a1 1 0 0 0-1 1v5m12-6h5a1 1 0 0 1 1 1v5M3 15v5a1 1 0 0 0 1 1h5m2-10 10 4-4 2-2 4z",
  cursor: "M5 3l15 8-7 2-3 7z",
  copy: "M9 9h11v12H9z M5 15H3V3h11v2",
  check: "M4 12l5 5 11-11",
  close: "M6 6l12 12M18 6 6 18",
  screen: "M3 4h18v13H3z M8 21h8M12 17v4",
  pin: "M16 3l5 5-6 4-1 5-7-7 5-1z M10.5 13.5 4 20",
  target: "M12 2v5m0 10v5M2 12h5m10 0h5M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  edit: "M4 16 16 4a2.83 2.83 0 0 1 4 4L8 20l-5 1z M14 6l4 4",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
} as const;

export function ToolIcon({ icon, size = 16 }: { icon: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" className="shrink-0" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7}><path d={paths[icon]} /></svg>;
}

type Inspector = ReturnType<typeof useInspection>;

export function ModeSwitch({ tools }: { tools: Inspector }) {
  return (
    <div role="group" aria-label="Recorder mode" className="inline-flex gap-0.5 rounded-lg border border-white/10 bg-black/25 p-0.5">
      {(["Interact", "Inspect"] as const).map((label) => {
        const inspect = label === "Inspect";
        return (
          <button key={label} type="button" aria-pressed={inspect === tools.inspecting}
            onClick={inspect ? tools.inspect : tools.interact}
            title={inspect ? "Pick an element or drag across text without recording" : "Send clicks and typing to the browser"}
            className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-white aria-pressed:bg-cyan-400/15 aria-pressed:text-cyan-200">
            <ToolIcon icon={inspect ? "inspect" : "cursor"} />{label}
          </button>
        );
      })}
    </div>
  );
}

// Percentages keep the hit boxes aligned with the same 16:9 canvas at any zoom.
function position({ x, y, width, height }: InspectionRect) {
  return { left: x / viewport.width * 100 + "%", top: y / viewport.height * 100 + "%",
    width: width / viewport.width * 100 + "%", height: height / viewport.height * 100 + "%" };
}

export function TargetOverlay({ result, step, range }: { result?: InspectionResult; step?: number; range: boolean }) {
  if (!result || result.status !== "match") return null;
  const first = result.rects[0];
  const many = result.count > 1;
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      {!many && result.textRects?.map((rect, i) => (
        <div key={i} data-inspection-text="" style={position(rect)}
          className={`absolute rounded-[2px] ${range ? "bg-sky-400/45 ring-1 ring-sky-600/50" : "bg-cyan-400/20"}`} />
      ))}
      {result.rects.map((rect, i) => (
        <div key={i} data-inspection-box="" style={position(rect)}
          className={`absolute rounded-[3px] ring-1 ring-inset ring-white/60 outline-2 ${many ? "bg-amber-400/10 outline-amber-500" : range ? "outline-dashed outline-cyan-600/70" : "bg-cyan-400/10 outline-cyan-600"}`} />
      ))}
      {first && !many && (
        <span className="absolute max-w-[45%] truncate rounded bg-cyan-900 px-2 py-1 font-mono text-[11px] font-semibold leading-4 text-white shadow-md"
          style={{ left: `clamp(3px, ${first.x / viewport.width * 100}%, max(3px, 100% - 120px))`,
            top: first.y > 100 ? `max(2px, calc(${first.y / viewport.height * 100}% - 27px))`
              : `min(calc(100% - 26px), calc(${(first.y + first.height) / viewport.height * 100}% + 3px))` }}>
          {step ? `#${step} · ` : ""}{range ? "Text" : result.tag ? `<${result.tag}>` : "Element"}
        </span>
      )}
    </div>
  );
}

function Copy({ label, value }: { label: "text" | "selector" | "suggestion"; value: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch { setState("failed"); }
    window.setTimeout(() => setState("idle"), 1800);
  }
  return (
    <button type="button" onClick={copy} aria-label={`Copy ${label}`} title={`Copy ${label}`}
      className="flex shrink-0 items-center gap-1.5 rounded-md border border-white/10 px-2 py-1.5 text-xs text-slate-300 hover:bg-white/5 hover:text-white">
      <ToolIcon icon={state === "copied" ? "check" : "copy"} size={14} />
      <span aria-live="polite">{state === "failed" ? "Copy failed" : state === "copied" ? "Copied" : `Copy ${label}`}</span>
    </button>
  );
}

const notices = {
  invalid: "Invalid CSS selector",
  missing: "No match on this page",
  offscreen: "Outside the visible area",
  "wrong-tab": "Recorded in another tab",
  "wrong-page": "Recorded on another page",
  unavailable: "Preview unavailable",
};

export function SelectionBar({ tools, step, onChooseSelector, onReviewSuggestion }: {
  tools: Inspector; step?: number; onChooseSelector?: (selector: string) => void;
  onReviewSuggestion?: (selector: string) => void;
}) {
  const { result, selection, pinned, inspecting } = tools;
  const range = selection?.target.kind === "range";
  const selector = result?.selector || (selection?.target.kind === "selector" ? selection.target.selector : "");
  const match = result?.status === "match" && result.count === 1;
  const advice = pinned ? result?.advice : undefined;
  const suggestion = match ? advice?.suggestion : undefined;
  const description = !result ? "Locating…" : result.status !== "match" ? notices[result.status]
    : match ? "1 match" : `${result.count} matches · refine the selector`;
  return (
    <div className="flex min-h-[96px] flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/10 bg-white/[0.015] px-4 py-3 text-xs">
      {!selection ? (
        <div className="flex items-center gap-3 text-slate-400">
          <ToolIcon icon={inspecting ? "inspect" : "target"} size={19} />
          <div>
            <p className="mb-1 font-medium text-slate-200">{inspecting ? "Click an element or drag across text" : "Highlight a recorded target"}</p>
            <p>{inspecting ? "Inspecting won’t add steps. Press Esc to interact again." : "Hover a selector to preview it. Click to keep it highlighted."}</p>
          </div>
        </div>
      ) : (
        <>
          <div className="min-w-0 flex-[1_1_200px]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-300">
              <span className="flex items-center gap-1.5 font-medium text-cyan-200">
                <ToolIcon size={14} icon={pinned ? "pin" : "target"} />
                {step ? `Step ${step}` : range ? "Selected text" : pinned ? "Selected element" : "Preview"}
              </span>
              <span aria-live={pinned ? "polite" : "off"} className={match ? "text-emerald-300" : result ? "text-amber-300" : "text-slate-400"}>{description}</span>
            </div>
            {selector && <code className="mt-1.5 block max-h-20 select-all overflow-y-auto break-all text-slate-100">{selector}</code>}
            {match && result.text && <p className="mt-1 line-clamp-2 break-words text-slate-400" title={result.text}>{result.text}</p>}
          </div>
          {pinned && <div className="flex flex-wrap items-center gap-2">
            {match && result.text && <Copy label="text" value={result.text} />}
            {selector && <Copy label="selector" value={selector} />}
            {match && selector && onChooseSelector && <button type="button" className="rounded-md bg-cyan-400/15 px-2 py-1.5 text-cyan-200 hover:bg-cyan-400/25" onClick={() => onChooseSelector(selector)}>Use selector</button>}
            <button type="button" className="rounded p-1.5 text-slate-400 hover:bg-white/10 hover:text-white" onClick={tools.clear} aria-label="Clear highlight" title="Clear highlight"><ToolIcon icon="close" /></button>
          </div>}
          {advice && (advice.multiple || advice.positional || suggestion) && (
            <aside aria-label="Selector advice" className="min-w-0 basis-full space-y-2 border-t border-white/10 pt-2.5 leading-5">
              {advice.multiple && <p className="text-amber-200">This selector matches several elements. Narrow it to one before saving.</p>}
              {advice.positional && <p className="text-amber-200">This selector depends on position. Reordering the page could change the target.</p>}
              {suggestion && <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-[1_1_180px]">
                  <p className="flex items-center gap-1.5 font-medium text-cyan-200"><ToolIcon icon="target" size={14} />Unique test attribute</p>
                  <code className="block select-all break-all text-slate-100">{suggestion}</code>
                </div>
                <Copy label="suggestion" value={suggestion} />
                {onReviewSuggestion && <button type="button" onClick={() => onReviewSuggestion(suggestion)}
                  className="rounded-md bg-cyan-300 px-2.5 py-1.5 font-semibold text-slate-950 hover:bg-cyan-200">
                  Try in editor
                </button>}
              </div>}
            </aside>
          )}
        </>
      )}
    </div>
  );
}
