/**
 * Element-picker WebSocket — a slimmed-down cousin of the cloud recorder.
 *
 * Opens a server-side Playwright session, streams CDP screencast frames to
 * the client, and listens for a single click. When the click lands, the
 * page builds a CSS selector for the targeted element and the server sends
 * `{ type: "selected", selector }` and closes — nothing is recorded.
 *
 * Mounted at /api/picker-ws. Auth lifted from the session cookie just like
 * the cloud recorder; per-message workspace scoping isn't necessary because
 * the picker doesn't persist anything cross-workspace.
 */

import { runOutsideMaintenance, updateMaintenanceActive } from "./update-maintenance";
import { WebSocketServer, WebSocket } from "ws";
import { chromium, Browser, BrowserContext, Page, CDPSession } from "playwright";
import http from "http";
import { resolveSocketWorkspace } from "./middleware";

type ClientMessage =
  | { type: "start"; url: string }
  | { type: "click"; x: number; y: number }
  | { type: "mousemove"; x: number; y: number }
  | { type: "scroll"; deltaX: number; deltaY: number }
  | { type: "stop" };

const VIEWPORT = { width: 1280, height: 720 };

export function attachElementPicker(server: http.Server) {
  console.log("Attaching Element Picker WS to server...");
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (request, socket, head) => {
    if (!request.url?.startsWith("/api/picker-ws")) return;
    if (await updateMaintenanceActive()) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    const workspace = await resolveSocketWorkspace(request.headers.cookie);
    if (!workspace) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!workspace.permissions.includes("flows:write")) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  });

  wss.on("connection", (ws: WebSocket) => {
    let browser: Browser | null = null;
    let context: BrowserContext | null = null;
    let page: Page | null = null;
    let cdp: CDPSession | null = null;

    const cleanup = async () => {
      if (cdp) await cdp.detach().catch(() => {});
      if (context) await context.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
      browser = null;
      context = null;
      page = null;
      cdp = null;
    };

    let queue: Promise<void> = Promise.resolve();
    // Hover-preview throttling. We probe the DOM at most every HOVER_MIN_MS
    // and never run two probes concurrently (a slow eval would stack and
    // swamp the WS with stale rects). On idle we drop hover messages
    // entirely; the user only loses sub-frame mouse precision.
    const HOVER_MIN_MS = 60;
    let lastHoverAt = 0;
    let hoverInFlight = false;

    ws.on("message", (data) => {
      // Hover messages skip the queue — they're advisory and lossy by design.
      try {
        const peek = JSON.parse(data.toString()) as ClientMessage;
        if (peek.type === "mousemove") {
          void handleHover(peek);
          return;
        }
      } catch {
        // Fall through to the regular handler so it can surface the parse error.
      }
      queue = queue.then(() => handleMessage(data)).catch(() => {});
    });

    async function handleHover(msg: { type: "mousemove"; x: number; y: number }) {
      if (!page) return;
      const now = Date.now();
      if (hoverInFlight || now - lastHoverAt < HOVER_MIN_MS) return;
      lastHoverAt = now;
      hoverInFlight = true;
      try {
        const result = await page.evaluate(
          ({ x, y }: { x: number; y: number }) => {
            const el = document.elementFromPoint(x, y) as HTMLElement | null;
            if (!el) return null;
            const build = (window as any).__testimprintBuildSelector as
              | ((n: Element) => string)
              | undefined;
            if (!build) return null;
            const rect = el.getBoundingClientRect();
            return {
              selector: build(el),
              rect: {
                x: Math.round(rect.left),
                y: Math.round(rect.top),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              },
            };
          },
          { x: msg.x, y: msg.y },
        );
        if (result && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "hover", ...result }));
        }
      } catch {
        // Silently drop — hover is advisory; an evaluation race during
        // navigation isn't actionable.
      } finally {
        hoverInFlight = false;
      }
    }

    async function handleMessage(data: import("ws").RawData) {
      try {
        const msg = JSON.parse(data.toString()) as ClientMessage;

        if (msg.type === "start") {
          await cleanup();
          browser = await runOutsideMaintenance(() => chromium.launch({ headless: true })) ?? null;
          if (!browser) return ws.close(1013, "Appliance maintenance");
          context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
          page = await context.newPage();

          // Inject the same selector-building logic the cloud recorder uses.
          // On click, instead of letting the browser act on the click, we
          // preventDefault + stopPropagation and ship the selector back.
          await page.exposeBinding("__testimprintPicked", (_source, selector: unknown) => {
            if (typeof selector === "string" && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "selected", selector }));
              // Tear down the browser proactively — caller is done.
              cleanup().catch(() => {});
            }
          });
          await page.addInitScript(`
            (function() {
              function buildSelector(node) {
                if (!node || node === document.body) return 'body';
                const tag = node.tagName.toLowerCase();
                if (node.id) return tag + '#' + node.id;
                if (node.getAttribute && node.getAttribute('data-testid'))
                  return '[data-testid="' + node.getAttribute('data-testid') + '"]';
                if (node.getAttribute && node.getAttribute('aria-label'))
                  return tag + '[aria-label="' + node.getAttribute('aria-label') + '"]';
                if (node.className && typeof node.className === 'string' && node.className.trim()) {
                  const classes = node.className.trim().split(/\\s+/).slice(0, 3).join('.');
                  return tag + '.' + classes;
                }
                const parent = node.parentElement;
                if (parent) {
                  const siblings = Array.from(parent.children).filter(c => c.tagName === node.tagName);
                  if (siblings.length > 1) {
                    const idx = siblings.indexOf(node) + 1;
                    return buildSelector(parent) + ' > ' + tag + ':nth-child(' + idx + ')';
                  }
                }
                return tag;
              }
              // Expose to the hover-probe path so it can reuse the same logic.
              window.__testimprintBuildSelector = buildSelector;
              document.addEventListener('click', function(e) {
                if (!e.isTrusted) return;
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                try {
                  if (window.__testimprintPicked) window.__testimprintPicked(buildSelector(e.target));
                } catch (_) {}
              }, true);
            })();
          `);

          cdp = await context.newCDPSession(page);
          cdp.on("Page.screencastFrame", (payload) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({
                type: "frame",
                data: payload.data,
                metadata: payload.metadata,
                sessionId: payload.sessionId,
              }));
            }
            cdp?.send("Page.screencastFrameAck", { sessionId: payload.sessionId }).catch(() => {});
          });
          await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, everyNthFrame: 1 });
          await page.goto(msg.url, { waitUntil: "domcontentloaded" }).catch(() => {});
        } else if (msg.type === "stop") {
          await cleanup();
          ws.close();
        } else if (page) {
          // mousemove is intercepted above and routed to handleHover, so
          // it doesn't reach this branch. The injected click handler
          // pre-empts the browser's default action, but we still dispatch
          // through page.mouse.click so the click event fires into the page.
          if (msg.type === "click") {
            await page.mouse.click(msg.x, msg.y).catch(() => {});
          } else if (msg.type === "scroll") {
            await page.mouse.wheel(msg.deltaX, msg.deltaY).catch(() => {});
          }
        }
      } catch (e) {
        console.error("[picker] message error:", e);
      }
    }

    ws.on("close", cleanup);
    ws.on("error", cleanup);
  });
}
