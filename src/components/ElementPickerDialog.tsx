import { useEffect, useRef, useState } from "react";

/**
 * Modal that opens a server-side Playwright session, streams its viewport
 * via CDP screencast, and lets the user click an element to capture its
 * CSS selector. Resolves with the selector string the server's selector-
 * builder produced (same logic the cloud recorder uses for clicks).
 *
 * The user enters or pre-fills a URL, hits Open, and the screencast appears.
 * The next click in the viewport returns the selector and closes the modal.
 * Cancel closes without picking.
 */

type Props = {
  initialUrl: string;
  onPick: (selector: string) => void;
  onClose: () => void;
};

type ServerMessage =
  | { type: "frame"; data: string; metadata: unknown; sessionId: number }
  | { type: "selected"; selector: string }
  | {
      type: "hover";
      selector: string;
      rect: { x: number; y: number; width: number; height: number };
    };

type Hover = {
  selector: string;
  rect: { x: number; y: number; width: number; height: number };
};

const VIEWPORT = { width: 1280, height: 720 };

export default function ElementPickerDialog({ initialUrl, onPick, onClose }: Props) {
  const [url, setUrl] = useState(initialUrl);
  const [status, setStatus] = useState<"idle" | "connecting" | "live" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The viewport's actual rendered width on screen — used to scale the
  // overlay rectangle from page-coordinate space (1280×720) into the
  // canvas's CSS-pixel space. Updated on resize via ResizeObserver.
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const [renderedSize, setRenderedSize] = useState({ width: VIEWPORT.width, height: VIEWPORT.height });
  const wsRef = useRef<WebSocket | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  // Throttle mousemove sends to ~30Hz so we don't drown the WS in noise.
  const lastMoveSentAtRef = useRef(0);
  if (!imgRef.current && typeof Image !== "undefined") {
    imgRef.current = new Image();
  }

  // Decode base64 JPEG frames into the canvas. Same approach the cloud
  // recorder uses; reusing a single Image avoids per-frame allocations.
  function drawFrame(dataUrl: string) {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    img.onload = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    };
    img.src = `data:image/jpeg;base64,${dataUrl}`;
  }

  // Tear down the WS on unmount so closing the dialog mid-pick doesn't
  // leave a Playwright browser orphaned on the server.
  useEffect(() => {
    return () => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "stop" }));
        } catch {}
        ws.close();
      }
      wsRef.current = null;
    };
  }, []);

  // Track the canvas's CSS dimensions so the overlay rectangle (which
  // arrives in 1280×720 page coordinates) can be drawn at the right scale.
  useEffect(() => {
    const el = canvasContainerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setRenderedSize({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [status]);

  function start() {
    if (!url.trim()) return;
    setError(null);
    setStatus("connecting");

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${window.location.host}/api/picker-ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "start", url: url.trim() }));
      setStatus("live");
    };
    ws.onerror = () => {
      setStatus("error");
      setError("Couldn't connect to the picker. Make sure you're signed in.");
    };
    ws.onclose = () => {
      if (wsRef.current === ws) wsRef.current = null;
    };
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data) as ServerMessage;
        if (msg.type === "frame") {
          drawFrame(msg.data);
        } else if (msg.type === "selected") {
          onPick(msg.selector);
          onClose();
        } else if (msg.type === "hover") {
          setHover({ selector: msg.selector, rect: msg.rect });
        }
      } catch {
        // Drop malformed frames silently — the live screencast can produce
        // partial messages on close.
      }
    };
  }

  // Translate a click on the canvas back to the recorded viewport's
  // coordinate space. Canvas element scales; the picker's server-side
  // browser uses a fixed 1280×720 viewport.
  function handleViewportClick(e: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    const ws = wsRef.current;
    if (!canvas || !ws || ws.readyState !== WebSocket.OPEN) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * VIEWPORT.width;
    const y = ((e.clientY - rect.top) / rect.height) * VIEWPORT.height;
    ws.send(JSON.stringify({ type: "click", x, y }));
  }

  // Forward mousemove to the server so it can probe the DOM and ship back
  // the hovered selector + rect. ~30Hz cap matches the server's HOVER_MIN_MS
  // throttle so we don't queue stale points.
  function handleMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    const ws = wsRef.current;
    if (!canvas || !ws || ws.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    if (now - lastMoveSentAtRef.current < 33) return;
    lastMoveSentAtRef.current = now;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * VIEWPORT.width;
    const y = ((e.clientY - rect.top) / rect.height) * VIEWPORT.height;
    ws.send(JSON.stringify({ type: "mousemove", x, y }));
  }

  function handleMouseLeave() {
    setHover(null);
  }

  function handleScroll(e: React.WheelEvent<HTMLCanvasElement>) {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    e.preventDefault();
    ws.send(JSON.stringify({ type: "scroll", deltaX: e.deltaX, deltaY: e.deltaY }));
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/90 backdrop-blur-md p-4"
      onClick={onClose}
      role="dialog"
      aria-label="Pick element from page"
    >
      <div
        className="w-full max-w-[1100px] rounded-xl border border-white/10 bg-obsidian/95 p-4 sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h3 className="font-display text-base font-bold text-white">Pick element from page</h3>
          <span className="text-xs text-slate-400">Click any element in the viewport to capture its selector.</span>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/10"
          >
            Cancel
          </button>
        </div>

        {status === "idle" || status === "error" ? (
          <div className="space-y-3">
            <div>
              <label htmlFor="picker-url" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
                URL to load
              </label>
              <input
                id="picker-url"
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com"
                className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50"
              />
            </div>
            {error && (
              <p className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </p>
            )}
            <button
              type="button"
              onClick={start}
              disabled={!url.trim()}
              className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
            >
              Open
            </button>
          </div>
        ) : (
          <div className="rounded-lg border border-white/10 bg-black overflow-hidden">
            <div className="border-b border-white/5 bg-white/[0.02] px-3 py-1.5 flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full ${status === "live" ? "bg-emerald-400" : "bg-amber-400 animate-pulse"}`} />
              <span className="text-[10px] font-bold uppercase tracking-widest text-slate-300">
                {status === "live" ? "Live · click any element" : "Connecting…"}
              </span>
              <span className="ml-auto truncate font-mono text-[10px] text-slate-500">{url}</span>
            </div>
            <div ref={canvasContainerRef} className="relative">
              <canvas
                ref={canvasRef}
                width={VIEWPORT.width}
                height={VIEWPORT.height}
                onClick={handleViewportClick}
                onWheel={handleScroll}
                onMouseMove={handleMouseMove}
                onMouseLeave={handleMouseLeave}
                className="block w-full cursor-crosshair"
              />
              {hover && (
                <HoverOverlay
                  hover={hover}
                  scale={{
                    x: renderedSize.width / VIEWPORT.width,
                    y: renderedSize.height / VIEWPORT.height,
                  }}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Translucent outline + selector tag over the hovered element.
 *
 * The rect arrives in 1280×720 page coordinates. The container above
 * measures the canvas's CSS size and passes `scale` so the overlay lines
 * up regardless of how big the modal is rendered. Pointer events are
 * disabled so the overlay never eats clicks intended for the canvas.
 */
function HoverOverlay({
  hover,
  scale,
}: {
  hover: Hover;
  scale: { x: number; y: number };
}) {
  const { selector, rect } = hover;
  const left = Math.max(0, rect.x * scale.x);
  const top = Math.max(0, rect.y * scale.y);
  const width = Math.max(2, rect.width * scale.x);
  const height = Math.max(2, rect.height * scale.y);
  // When the box is near the top of the viewport, render the tag below
  // it instead of above so it doesn't get clipped by the controller bar.
  const tagBelow = top < 24;
  return (
    <div className="pointer-events-none absolute inset-0">
      <div
        className="absolute rounded-sm border-2 border-cyan-400/80 bg-cyan-400/10 shadow-[0_0_0_1px_rgba(0,0,0,0.4)] transition-[left,top,width,height] duration-75"
        style={{ left, top, width, height }}
      />
      <div
        className="absolute max-w-[80%] truncate rounded bg-cyan-400/95 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-900 shadow"
        style={{
          left,
          top: tagBelow ? top + height + 2 : Math.max(0, top - 18),
        }}
        title={selector}
      >
        {selector}
      </div>
    </div>
  );
}
