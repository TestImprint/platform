import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { renderSnapshotDocument, type StepSnapshot } from "@/lib/snapshots";
import type { StepResult } from "../RunDetailClient";
import type { ReviewStep } from "@/lib/run-review";
import type { StepComparison } from "@/lib/run-comparison";
import type { Capture } from "./SnapshotExplorer";

export function imageUrl(runId: string, step: StepResult) {
  return step.screenshotPath ? `/api/runs/${runId}/steps/${step.stepIndex}/image` : step.screenshot || null;
}

type Source = "previous" | "passing" | "states";
type Frame = { label: string; src?: string; snapshot?: StepSnapshot };

// Assertions frequently have the same screenshot as the action immediately
// before them. Compare encoded images only on demand and stop on navigation.
async function previousImage(runId: string, items: ReviewStep[], step: StepResult, signal: AbortSignal) {
  const read = async (src: string) => {
    const response = await fetch(src, { signal });
    if (response.status === 404 || response.status === 410) return null;
    if (!response.ok) throw new Error("Could not read the recorded screenshot.");
    return new Uint8Array(await response.arrayBuffer());
  };
  const current = imageUrl(runId, step);
  const bytes = current && (await read(current));
  if (!bytes) throw new Error("The selected screenshot is no longer available.");
  for (let j = items.findIndex((item) => item.step.stepIndex === step.stepIndex) - 1; j >= 0; j--) {
    const prior = items[j].step;
    const src = imageUrl(runId, prior);
    if (!src) continue;
    const image = await read(src);
    if (image && (image.length !== bytes.length || image.some((v, index) => v !== bytes[index]))) {
      return { src, label: "Step " + (prior.stepIndex + 1) };
    }
  }
  return null;
}

function FrozenFrame({ snapshot, label }: { snapshot: StepSnapshot; label: string }) {
  const container = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const { width, height } = snapshot.viewport;
  const html = useMemo(() => renderSnapshotDocument(snapshot), [snapshot]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setScale(Math.min(entry.contentRect.width / width, entry.contentRect.height / height)),
    );
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, [width, height]);
  return (
    <div ref={container} className="rr-frozen">
      <iframe
        title={label}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={html}
        tabIndex={-1}
        style={{ width, height, transform: `translate(-50%,-50%) scale(${scale})` }}
      />
    </div>
  );
}

function ImageBoard({ first, second, expand }: { first: Frame; second?: Frame; expand: () => void }) {
  const [split, setSplit] = useState(50);
  const [missing, setMissing] = useState(false);
  if (missing)
    return (
      <p className="rr-notice">
        A screenshot is unavailable or has expired. Check the retained snapshots and event log.
      </p>
    );
  const frame = ({ src, snapshot, label }: Frame) =>
    snapshot ? (
      <FrozenFrame snapshot={snapshot} label={label} />
    ) : (
      <img alt={label} src={src} draggable={false} onError={() => setMissing(true)} />
    );
  return (
    <div className="rr-board" style={{ "--split": split + "%" } as CSSProperties}>
      {second ? (
        <>
          <div className="rr-layer">{frame(first)}</div>
          <div className="rr-layer rr-layer-right">{frame(second)}</div>
          <b className="rr-left">{first.label}</b>
          <b className="rr-right">{second.label}</b>
          <span className="rr-handle" aria-hidden="true">
            <span>↔</span>
          </span>
          <input
            type="range"
            aria-label="Drag to compare evidence"
            aria-valuetext={split + "% " + first.label + ", " + (100 - split) + "% " + second.label}
            min="0"
            max="100"
            value={split}
            onChange={(e) => setSplit(Number(e.target.value))}
          />
        </>
      ) : (
        <button className="rr-image-btn" onClick={expand} aria-label="Enlarge step screenshot">
          {frame(first)}
        </button>
      )}
    </div>
  );
}

export default function RunImages({
  runId,
  items,
  step,
  comparison,
  captures,
  compare,
  live,
}: {
  runId: string;
  items: ReviewStep[];
  step: StepResult;
  comparison?: StepComparison;
  captures: Capture[];
  compare: boolean;
  live: boolean;
}) {
  const [mode, setMode] = useState<Source>("previous");
  const dialog = useRef<HTMLDialogElement>(null);
  const src = imageUrl(runId, step);
  const before = captures.findLast((c) => c.phase === "before" && c.kind === "dom");
  const after = captures.findLast((c) => c.phase === "after" && c.kind === "dom");
  const canCompareStates = !!(before && after);
  const hasEarlier =
    !!src && items.some((item) => item.step.stepIndex < step.stepIndex && imageUrl(runId, item.step));
  const source = mode === "previous" && !hasEarlier ? (canCompareStates ? "states" : "passing") : mode;
  const previous = useQuery({
    queryKey: ["earlier-screenshot", runId, step.stepIndex],
    retry: false,
    staleTime: Infinity,
    queryFn: ({ signal }) => previousImage(runId, items, step, signal),
    enabled: compare && source === "previous" && hasEarlier,
  });
  const states = useQuery({
    queryKey: ["step-states", runId, before?.id, after?.id],
    retry: false,
    staleTime: Infinity,
    queryFn: ({ signal }) =>
      Promise.all(
        [before, after].map((c) =>
          fetchJson<{ snapshot: StepSnapshot }>(`/api/runs/${runId}/inspector/snapshots/${c!.id}`, { signal }),
        ),
      ),
    enabled: compare && source === "states" && canCompareStates,
  });
  const current: Frame = { label: "Step " + (step.stepIndex + 1), src: src || undefined };
  let first: Frame | undefined,
    second: Frame | undefined,
    note = "";
  if (!compare) {
    if (src)
      first = {
        ...current,
        label:
          step.action === "mobile" ? "Native step screenshot" : "Screenshot after " + current.label.toLowerCase(),
      };
    else note = live ? "Waiting for a screenshot…" : "No screenshot retained for this step.";
  } else if (source === "states") {
    if (states.data) {
      first = { label: "Before", snapshot: states.data[0].snapshot };
      second = { label: "After", snapshot: states.data[1].snapshot };
    } else
      note = !canCompareStates
        ? "This step has no pair of page captures."
        : states.error?.message || "Restoring page captures…";
  } else if (source === "passing") {
    if (comparison?.baselineImageUrl && src) {
      first = { label: "Last pass · step " + (comparison.baselineStepIndex + 1), src: comparison.baselineImageUrl };
      second = current;
    } else note = "A matching pair of screenshots is unavailable. Check the run comparison above.";
  } else if (previous.data) {
    first = previous.data;
    second = current;
  } else
    note =
      previous.error?.message ||
      (previous.isPending
        ? "Looking for the last different screenshot…"
        : "No earlier different screenshot is available.");
  const expand = () => {
    if (dialog.current?.open) dialog.current.close();
    else {
      setExpanded(true);
      dialog.current?.showModal();
    }
  };
  const board = first && (
    <ImageBoard
      key={step.stepIndex + "-" + (compare ? source : "image")}
      first={first}
      second={second}
      expand={expand}
    />
  );
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="rr-pictures">
      <div className="rr-picture-tools">
        {compare ? (
          <select aria-label="Compare against" value={source} onChange={(e) => setMode(e.target.value as Source)}>
            <option value="previous" disabled={!hasEarlier}>
              Last different screenshot
            </option>
            <option value="states" disabled={!canCompareStates}>
              Before and after · frozen DOM
            </option>
            <option value="passing">Last passing run</option>
          </select>
        ) : (
          <span>After step {step.stepIndex + 1}</span>
        )}
        {first && (
          <button
            className="rr-btn"
            type="button"
            onClick={expand}
            aria-label="Expand screenshot"
            title="Expand screenshot"
          >
            <svg
              aria-hidden="true"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              stroke="currentColor"
              fill="none"
              strokeWidth="2"
            >
              <path d="M9 3H3v6M15 3h6v6M9 21H3v-6M15 21h6v-6" />
            </svg>
          </button>
        )}
      </div>
      <div className="rr-stage">
        {board || (
          <p className="rr-notice" role="status">
            {note}
          </p>
        )}
      </div>
      <dialog ref={dialog} className="rr-full" aria-label="Expanded evidence" onClose={() => setExpanded(false)}>
        <div>
          <button className="rr-btn" type="button" onClick={expand}>
            Close preview
          </button>
        </div>
        {expanded && <div className="rr-stage">{board}</div>}
      </dialog>
    </div>
  );
}
