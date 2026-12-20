import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import rrwebPlayer from "rrweb-player";
import "rrweb-player/dist/style.css";
import { flowSnapshotQueryOptions, type FlowSnapshotResponse } from "@/lib/api";
import type { FlowStep } from "@/lib/runner/types";

/**
 * Time-travel DOM scrubber for a recorded flow.
 *
 * Loads the gzipped rrweb event stream the recorder/agent captured and
 * mounts an rrweb-player. Each recorded FlowStep maps to an event-stream
 * offset (a "checkpoint"); clicking a step in the sidebar jumps the player
 * to that exact moment of the recording.
 */

type Props = {
  flowId: string;
  steps: FlowStep[];
};

export default function FlowReplayTab({ flowId, steps }: Props) {
  const { data: snapshot, isLoading, error } = useQuery(flowSnapshotQueryOptions(flowId));

  if (isLoading) {
    return <p className="text-sm text-slate-400">Loading recording…</p>;
  }
  if (error) {
    return (
      <div className="rounded-lg border border-rose-500/20 bg-rose-500/5 p-4 text-sm text-rose-200">
        Failed to load recording: {error instanceof Error ? error.message : String(error)}
      </div>
    );
  }
  if (!snapshot) {
    return (
      <div className="rounded-lg border border-white/10 bg-white/[0.02] p-6 text-sm text-slate-300">
        <p className="font-medium text-white mb-1">No recording for this flow</p>
        <p className="text-slate-400 text-xs">
          Time-travel replay is captured automatically for flows recorded in the cloud
          recorder and AI-generated flows. Imported and Chrome-extension flows will gain
          replay support in a future release.
        </p>
      </div>
    );
  }
  return <Player snapshot={snapshot} steps={steps} />;
}

function Player({ snapshot, steps }: { snapshot: FlowSnapshotResponse; steps: FlowStep[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<rrwebPlayer | null>(null);
  const [activeStepIdx, setActiveStepIdx] = useState<number | null>(null);
  const [hostWidth, setHostWidth] = useState<number>(0);

  // Pair recorded steps with their event-stream checkpoints. Steps without a
  // matching checkpoint (e.g. assertions captured after the buffer drained)
  // are still listed but un-clickable.
  const stepWithCheckpoints = useMemo(() => {
    const map = new Map<number, { eventOffset: number }>();
    for (const cp of snapshot.stepCheckpoints) {
      map.set(cp.stepIndex, { eventOffset: cp.eventOffset });
    }
    return steps.map((s, i) => ({ step: s, checkpoint: map.get(i) }));
  }, [steps, snapshot.stepCheckpoints]);

  // Track the host's width so the player can fill the column on first paint
  // and adapt when the user resizes the window.
  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;
    setHostWidth(host.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) setHostWidth(Math.round(w));
    });
    ro.observe(host);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;
    if (!Array.isArray(snapshot.events) || snapshot.events.length === 0) return;
    if (hostWidth <= 0) return;

    // Fit the recording into the available column while preserving its
    // aspect ratio. Cap the height so a wide column doesn't produce a
    // letterboxed player taller than the viewport — when capped, derive
    // width back from the height so the recording stays centered.
    const aspect = snapshot.viewport.height / snapshot.viewport.width;
    const MAX_HEIGHT = 560;
    let targetWidth = Math.max(320, hostWidth);
    let targetHeight = Math.round(targetWidth * aspect);
    if (targetHeight > MAX_HEIGHT) {
      targetHeight = MAX_HEIGHT;
      targetWidth = Math.round(targetHeight / aspect);
    }

    // Clean up any prior instance — React strict-mode in dev mounts twice,
    // and we re-mount on width change to push the new size through.
    host.innerHTML = "";
    const player = new rrwebPlayer({
      target: host,
      props: {
        events: snapshot.events as Array<{ timestamp: number; type: number; data: unknown }>,
        width: targetWidth,
        height: targetHeight,
        autoPlay: false,
        showController: true,
        skipInactive: true,
      },
    });
    playerRef.current = player;
    return () => {
      // rrweb-player exposes $destroy via its Svelte runtime — present at
      // runtime but not in the type definitions.
      (player as unknown as { $destroy: () => void }).$destroy();
      playerRef.current = null;
    };
  }, [snapshot, hostWidth]);

  const jumpToStep = (idx: number) => {
    const cp = stepWithCheckpoints[idx]?.checkpoint;
    const player = playerRef.current;
    if (!player || !cp) return;
    // rrweb player goto takes a millisecond offset from the first event.
    const events = snapshot.events as Array<{ timestamp: number }>;
    const first = events[0]?.timestamp ?? 0;
    const target = events[cp.eventOffset]?.timestamp;
    if (typeof target !== "number") return;
    const offsetMs = Math.max(0, target - first);
    player.goto(offsetMs, false);
    setActiveStepIdx(idx);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)] gap-4">
      {/* Step timeline */}
      <aside className="rounded-xl border border-white/10 bg-white/[0.02] p-3 self-start max-h-[640px] overflow-y-auto overflow-x-hidden min-w-0">
        <p className="px-2 mb-2 text-[10px] font-bold uppercase tracking-widest text-slate-500">
          Steps · click to scrub
        </p>
        {stepWithCheckpoints.length === 0 ? (
          <p className="px-2 py-3 text-xs text-slate-500">No steps recorded.</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {stepWithCheckpoints.map(({ step, checkpoint }, i) => {
              const isActive = activeStepIdx === i;
              const clickable = !!checkpoint;
              return (
                <li key={`${step.id}-${i}`}>
                  <button
                    type="button"
                    disabled={!clickable}
                    onClick={() => jumpToStep(i)}
                    className={`w-full text-left px-2 py-1.5 rounded-md text-xs transition-colors ${
                      isActive
                        ? "bg-cyan-500/15 text-cyan-200"
                        : clickable
                          ? "text-slate-300 hover:bg-white/[0.04]"
                          : "text-slate-500 cursor-not-allowed"
                    }`}
                    title={clickable ? "Jump to this moment" : "No replay checkpoint for this step"}
                  >
                    <div className="flex items-baseline gap-1.5">
                      <span className="font-mono text-[10px] text-slate-500 shrink-0">#{i + 1}</span>
                      <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400 shrink-0">
                        {step.action}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-slate-200 text-[11px]">
                      {step.value
                        ? `"${truncate(step.value, 40)}"`
                        : truncate(step.text_content || step.selector || "", 50)}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="px-2 mt-3 text-[10px] text-slate-500">
          {Math.round(snapshot.durationMs / 1000)}s recording · {snapshot.events.length} events
        </p>
      </aside>

      {/* rrweb-player mount point — host width drives player sizing */}
      <div className="rounded-xl border border-white/10 bg-black/40 overflow-hidden min-w-0">
        <div ref={containerRef} className="testimprint-rrweb-player w-full" />
      </div>
    </div>
  );
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + "…";
}
