import { useCallback, useEffect, useRef, useState } from "react";
import type { InspectionMessage, InspectionResult, InspectionTarget } from "@/lib/browser-cloud/inspection";

type StepTarget = Omit<Extract<InspectionTarget, { kind: "selector" }>, "kind"> & { id?: string };
type Selection = { stepId?: string; target: InspectionTarget };
type Point = { x: number; y: number };
type Reply = { selection: Selection; result: InspectionResult };

function stepTarget({ id, selector, executionContext, url }: StepTarget): Selection {
  return { stepId: id, target: { kind: "selector", selector, executionContext, url } };
}

function pointerTarget(point: Point, from: Point | null): Selection {
  if (from && Math.hypot(point.x - from.x, point.y - from.y) > 4) {
    return { target: { kind: "range", ...from, endX: point.x, endY: point.y } };
  }
  return { target: { kind: "point", ...point } };
}

export function useInspection(live: boolean, send: (message: object) => void) {
  const [inspecting, setInspecting] = useState(false);
  const [preview, setPreview] = useState<Selection | null>(null);
  const [pin, setPin] = useState<Selection | null>(null);
  const [reply, setReply] = useState<Reply | null>(null);
  const selection = live ? preview ?? pin : null;
  const result = reply?.selection === selection ? reply?.result : undefined;
  const dragStart = useRef<Point | null>(null);
  const pointer = useRef<InspectionTarget | null>(null);
  const frame = useRef(0);
  const sequence = useRef(0);
  const lastSent = useRef(0);
  const pending = useRef<{ id: number; accept: (response: InspectionResult) => void } | null>(null);

  const receive = useCallback((message: InspectionMessage) => {
    if (pending.current?.id === message.requestId) {
      pending.current.accept(message.result);
      pending.current = null;
    }
  }, []);
  const frameChanged = useCallback(() => { frame.current++; }, []);

  // Throttle moving pointers without starving the last position. Refresh geometry
  // only if the remote screen changed. Retired replies cannot paint a newer target.
  useEffect(() => {
    if (!selection) return;
    let target = selection.target;
    const moving = selection !== pin && target.kind !== "selector";
    let lastFrame = -1;
    const request = () => {
      if (moving && pointer.current) target = pointer.current;
      const id = ++sequence.current;
      lastFrame = frame.current;
      lastSent.current = performance.now();
      pending.current = { id, accept(response) {
        setReply({ selection, result: response });
        // Follow a pinned element when layout moves under the original click.
        if (selection === pin && target.kind === "point" && response.status === "match" && response.selector) {
          target = { kind: "selector", selector: response.selector, executionContext: response.executionContext };
        }
      } };
      send({ type: "inspect", requestId: id, target });
    };
    const first = window.setTimeout(request, Math.max(0, 50 - (performance.now() - lastSent.current)));
    const refresh = window.setInterval(() => {
      if (pending.current && performance.now() - lastSent.current > 4000) {
        pending.current.accept({ status: "unavailable", selector: "", count: 0, rects: [] });
        pending.current = null;
      } else if (!pending.current && !document.hidden &&
        ((moving && pointer.current && pointer.current !== target) ||
          (frame.current !== lastFrame && performance.now() - lastSent.current >= 250))) {
        request();
      }
    }, moving ? 50 : 300);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(refresh);
      pending.current = null;
    };
  }, [selection, pin, send]);

  const clear = useCallback(() => {
    dragStart.current = null;
    pointer.current = null;
    setPin(null);
    setPreview(null);
    setReply(null);
  }, []);
  const interact = useCallback(() => {
    clear();
    setInspecting(false);
  }, [clear]);

  useEffect(() => {
    if (!live || (!inspecting && !selection)) return;
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        interact();
      }
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [live, inspecting, selection, interact]);

  function pinStep(step: StepTarget) {
    setPreview(null);
    setPin(stepTarget(step));
    setInspecting(true);
  }

  return {
    inspecting: live && inspecting, selection, result, pinned: !!selection && selection === pin,
    clear, interact, receive, frameChanged, pinStep,
    inspect() { setInspecting(true); },
    previewStep(step: StepTarget | null) {
      setPreview(step && step.id !== pin?.stepId ? stepTarget(step) : null);
    },
    press(point: Point) { dragStart.current = point; },
    move(point: Point) {
      if (pin && !dragStart.current) return;
      const next = pointerTarget(point, dragStart.current);
      pointer.current = next.target;
      // Preserve the last outline while a newer position is being measured.
      // A new drag, pin or step still invalidates the previous request.
      if (preview?.target.kind !== next.target.kind) setPreview(next);
    },
    release(point: Point) {
      if (dragStart.current) {
        setPin(pointerTarget(point, dragStart.current));
        setPreview(null);
        dragStart.current = null;
      }
    },
    cancelDrag() { dragStart.current = null; pointer.current = null; setPreview(null); },
    scrolled() {
      if (selection?.target.kind === "range" || pin?.target.kind === "range") clear();
    },
  };
}
