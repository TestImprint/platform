/**
 * Shared rrweb-injection helpers.
 *
 * Both the AI flow agent and the cloud recorder drive a server-side
 * Playwright browser; both want to record an rrweb event stream so the user
 * can scrub through a frozen DOM later. This module exposes the small bits
 * they share so capture works identically across surfaces.
 */

import type { Page } from "playwright";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Lazily load + cache the rrweb recorder bundle. Playwright's
 * `addInitScript` wraps content in an IIFE, so the bundle's top-level
 * `var rrwebRecord = ...` does not reach `window`. We append an explicit
 * assignment to expose the global.
 */
let cachedRrwebSource: string | null = null;
export async function loadRrwebSource(): Promise<string> {
  if (cachedRrwebSource) return cachedRrwebSource;
  const path = join(
    process.cwd(),
    "node_modules",
    "rrweb",
    "dist",
    "record",
    "rrweb-record.min.js",
  );
  const src = await readFile(path, "utf8");
  cachedRrwebSource = src + "\n;try{window.rrwebRecord=rrwebRecord;}catch(_){}\n";
  return cachedRrwebSource;
}

/**
 * Bootstrap snippet that fires once per page load. It waits for the rrweb
 * global (injected separately) and the host's emit bridge function, then
 * starts recording. Logs to the page console if either prerequisite is
 * missing so the operator can diagnose injection failures.
 */
export const RRWEB_BOOT_SCRIPT = `
  (() => {
    if (window.__testimprintRrwebStarted) return;
    window.__testimprintRrwebStarted = true;
    const start = () => {
      try {
        if (typeof window.rrwebRecord !== "function") {
          console.log("[testimprint-rrweb] rrwebRecord global not present at start time");
          return;
        }
        if (typeof window.__testimprintRrwebEmit !== "function") {
          console.log("[testimprint-rrweb] emit bridge not exposed yet");
          return;
        }
        window.rrwebRecord({
          emit: (e) => { try { window.__testimprintRrwebEmit(e); } catch (err) { console.log("[testimprint-rrweb] emit error:", err && err.message); } },
          recordCanvas: false,
          collectFonts: false,
        });
        console.log("[testimprint-rrweb] recorder started");
      } catch (e) {
        console.log("[testimprint-rrweb] start failed:", e && e.message);
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", start, { once: true });
    } else {
      start();
    }
  })();
`;

/**
 * Inject rrweb + the boot snippet into a Playwright page, and wire its
 * `emit` callback through `page.exposeFunction` to the supplied collector.
 *
 * The collector runs in the Node process (this module) — the page calls it
 * via Playwright's RPC bridge for every rrweb event.
 */
export async function attachRrwebRecorder(
  page: Page,
  onEvent: (event: unknown) => void,
): Promise<void> {
  const source = await loadRrwebSource();
  await page.exposeFunction("__testimprintRrwebEmit", (event: unknown) => {
    onEvent(event);
  });
  await page.addInitScript({ content: source });
  await page.addInitScript({ content: RRWEB_BOOT_SCRIPT });
}

/**
 * Compute a recording's wall-clock duration from the rrweb event stream.
 * Returns 0 if the buffer is empty or timestamps look malformed.
 */
export function eventStreamDurationMs(events: unknown[]): number {
  if (events.length === 0) return 0;
  const first = events[0] as { timestamp?: number };
  const last = events[events.length - 1] as { timestamp?: number };
  if (!first?.timestamp || !last?.timestamp) return 0;
  return Math.max(0, last.timestamp - first.timestamp);
}

/**
 * Drop the oldest events when the stream exceeds the cap so a long
 * recording still produces a usable (recent) snapshot rather than failing
 * outright. The first event is always preserved because rrweb's full DOM
 * snapshot lives there — without it, replay can't render anything.
 */
export function truncateEventStream(events: unknown[], maxEvents: number): unknown[] {
  if (events.length <= maxEvents) return events;
  // Keep the very first event (full snapshot) plus the most recent
  // (maxEvents - 1) incremental events. This loses the middle of the
  // recording but preserves a viable replay.
  return [events[0], ...events.slice(events.length - (maxEvents - 1))];
}
