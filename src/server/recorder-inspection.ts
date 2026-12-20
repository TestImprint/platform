import type { Frame, Page } from "playwright";
import type { RecorderRules } from "../lib/addons";
import type { InspectionRect, InspectionResult, InspectionTarget } from "../lib/browser-cloud/inspection";
import { privateElements, recorderSelector } from "../lib/browser-cloud/recorder";

export function emptyInspection(status: InspectionResult["status"], selector = ""): InspectionResult {
  return { status, selector, count: 0, rects: [] };
}

function validTarget(target: InspectionTarget) {
  if (!target || typeof target !== "object") return false;
  const coordinate = (v: number) => Number.isFinite(v) && v >= 0 && v <= 100_000;
  if (target.kind === "point" || target.kind === "range") {
    return coordinate(target.x) && coordinate(target.y) &&
      (target.kind === "point" || coordinate(target.endX) && coordinate(target.endY));
  }
  const css = (value: string) => typeof value === "string" && value.length <= 2000 &&
    !!value.trim() && !value.includes("\0") && !/:has\s*\(/i.test(value);
  if (target.kind !== "selector" || !css(target.selector)) return false;
  if (target.url !== undefined && (typeof target.url !== "string" || target.url.length > 8192)) return false;
  const ctx = target.executionContext;
  return ctx === undefined || !!ctx && typeof ctx === "object" && !Array.isArray(ctx) &&
    (ctx.tab === undefined || typeof ctx.tab === "string" && /^[a-z][\w.-]{0,63}$/i.test(ctx.tab)) &&
    (ctx.framePath === undefined || Array.isArray(ctx.framePath) && ctx.framePath.length <= 8 && ctx.framePath.every(css));
}

type Projection = { x: number; y: number; sx: number; sy: number; clip: InspectionRect; masked: boolean };
type Probe = { target: InspectionTarget; view: Projection; frameSelector?: string; mask: string; rules?: RecorderRules };
type Observation = InspectionResult & { child?: Projection };

/**
 * Executed in the frame. Only querySelectorAll interprets user-controlled selectors.
 * All coordinates leaving this function are in screencast CSS pixels. No Selection,
 * scrolling, events, focus or page markup are touched.
 */
function observe(selectorFor: typeof recorderSelector, { target, view, frameSelector, mask, rules }: Probe): Observation {
  const css = frameSelector ?? (target.kind === "selector" ? target.selector : "");
  const result: Observation = { status: "missing", selector: css, count: 0, rects: [] };

  const probe = {
    advise(node?: Element) {
      if (!rules || view.masked || result.status !== "match") return;
      const advice: NonNullable<InspectionResult["advice"]> = {};
      // Ignore quoted attribute values, comments and escaped punctuation.
      const syntax = result.selector.replace(/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//g, "");
      if (rules.warnOnPositionalSelectors && /:(?:nth(?:-last)?|first|last)-(?:child|of-type)\b/i.test(syntax)) {
        advice.positional = true;
      }
      if (rules.warnOnMultipleMatches && result.count > 1) advice.multiple = true;
      if (node) {
        const used = Array.from(syntax.matchAll(/\[\s*([\w-]+)/g), match => match[1].toLowerCase());
        const byId = node.id && (used.includes("id") || result.selector.includes("#" + CSS.escape(node.id)));
        if (!byId && !rules.preferredAttributes.some(key => used.includes(key))) {
          // These are schema-validated test hooks. Check identity and uniqueness
          // in this frame in the same DOM read as the original inspection.
          for (const key of rules.preferredAttributes) {
            const value: string | null = node.getAttribute(key);
            if (!value || value.length > 256 || !value.trim()) continue;
            const candidate: string = "[" + CSS.escape(key) + '="' + CSS.escape(value) + '"]';
            const matches: NodeListOf<Element> = document.querySelectorAll(candidate);
            if (matches.length === 1 && matches[0] === node) {
              advice.suggestion = candidate;
              break;
            }
          }
        }
      }
      if (advice.suggestion || advice.positional || advice.multiple) result.advice = advice;
    },
    project(r: DOMRect, clip: InspectionRect): InspectionRect | null {
      const x = Math.max(clip.x, view.x + r.left * view.sx);
      const y = Math.max(clip.y, view.y + r.top * view.sy);
      const width = Math.min(clip.x + clip.width, view.x + r.right * view.sx) - x;
      const height = Math.min(clip.y + clip.height, view.y + r.bottom * view.sy) - y;
      return width > 0 && height > 0 ? { x, y, width, height } : null;
    },
    clip(node: Element) {
      const clip = this.project(new DOMRect(0, 0, innerWidth, innerHeight), view.clip);
      if (!clip || getComputedStyle(node).visibility !== "visible") return null;
      for (let parent: Element | null = node; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.opacity === "0" || style.display === "none" || style.contentVisibility === "hidden") return null;
        if (parent === node || parent === document.documentElement) continue;
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const bounds = parent.getBoundingClientRect();
        const box = new DOMRect(
          style.overflowX === "visible" ? 0 : bounds.left + parent.clientLeft,
          style.overflowY === "visible" ? 0 : bounds.top + parent.clientTop,
          style.overflowX === "visible" ? innerWidth : parent.clientWidth,
          style.overflowY === "visible" ? innerHeight : parent.clientHeight,
        );
        const clipped = this.project(box, clip);
        if (!clipped) return null;
        Object.assign(clip, clipped);
      }
      return clip;
    },
  };

  let node: Element | null;
  let selection: Range | undefined;
  if (target.kind === "selector") {
    let matches: NodeListOf<Element>;
    try { matches = document.querySelectorAll(css); }
    catch { return { ...result, status: "invalid" }; }
    if (!matches.length) return result;
    if (matches.length > 1) {
      if (frameSelector) return { ...result, status: "unavailable" };
      result.count = matches.length;
      for (let i = 0; i < Math.min(256, matches.length) && result.rects.length < 12; i++) {
        const clip = probe.clip(matches[i]);
        const rect = clip && probe.project(matches[i].getBoundingClientRect(), clip);
        if (rect) result.rects.push(rect);
      }
      result.status = result.rects.length ? "match" : "offscreen";
      probe.advise();
      return result;
    }
    node = matches[0];
  } else {
    const x = (target.x - view.x) / view.sx;
    const y = (target.y - view.y) / view.sy;
    node = document.elementFromPoint(x, y);
    if (!node) return result;
    if (target.kind === "range") {
      const ex = (target.endX - view.x) / view.sx;
      const ey = (target.endY - view.y) / view.sy;
      const endNode = document.elementFromPoint(ex, ey);
      if (node instanceof HTMLIFrameElement || node instanceof HTMLFrameElement) {
        if (endNode !== node) return result;
      } else {
        if (!endNode || view.masked || node.closest(mask) || endNode.closest(mask)) return result;
        let start = document.caretRangeFromPoint(x, y);
        let end = document.caretRangeFromPoint(ex, ey);
        if (!start || !end) return result;
        if (start.compareBoundaryPoints(Range.START_TO_START, end) > 0) [start, end] = [end, start];
        selection = document.createRange();
        selection.setStart(start.startContainer, start.startOffset);
        selection.setEnd(end.startContainer, end.startOffset);
        if (selection.collapsed) return result;
        const common = selection.commonAncestorContainer;
        node = common instanceof Element ? common : common.parentElement;
        if (!node) return result;
      }
    }
    result.selector = selectorFor(node, view.masked ? "*" : mask);
    if (!result.selector || result.selector.length > 2000) return { ...result, selector: "", status: "unavailable" };
  }

  result.tag = node.localName.slice(0, 64);
  result.count = 1;
  const clip = probe.clip(node);
  const bounds = node.getBoundingClientRect();
  const rect = clip && probe.project(bounds, clip);
  if (!clip || !rect) return { ...result, status: "offscreen" };
  if (frameSelector || target.kind !== "selector" && (node instanceof HTMLIFrameElement || node instanceof HTMLFrameElement)) {
    if (!(node instanceof HTMLIFrameElement || node instanceof HTMLFrameElement)) return { ...result, status: "unavailable" };
    const sx = view.sx * bounds.width / node.offsetWidth;
    const sy = view.sy * bounds.height / node.offsetHeight;
    const style = getComputedStyle(node);
    result.child = {
      x: view.x + bounds.x * view.sx + (node.clientLeft + parseFloat(style.paddingLeft)) * sx,
      y: view.y + bounds.y * view.sy + (node.clientTop + parseFloat(style.paddingTop)) * sy,
      sx, sy, clip: rect, masked: view.masked || !!node.closest(mask),
    };
    return result;
  }

  result.status = "match";
  result.rects = [rect];
  // A selection may cross nested elements. Never read a private subtree, a
  // form field, or an ancestor containing one, even when the match is public.
  const omit = "input,textarea,select,option,[contenteditable],script,style,noscript,template,[hidden],[aria-hidden=true]";
  if (view.masked || node.closest(omit) || node.closest(mask) || node.querySelector(mask)) return result;
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const lines: InspectionRect[] = [];
  let text = "";
  for (let i = 0; i < 256 && text.length < 512 && lines.length < 24; i++) {
    const part = walker.nextNode() as Text | null;
    if (!part) break;
    if (!part.parentElement || part.parentElement.closest(omit) || selection && !selection.intersectsNode(part)) continue;
    const visible = probe.clip(part.parentElement);
    if (!visible) continue;
    const range = document.createRange();
    const from = selection?.startContainer === part ? selection.startOffset : 0;
    const to = selection?.endContainer === part ? selection.endOffset : part.length;
    if (to <= from) continue;
    range.setStart(part, from);
    range.setEnd(part, Math.min(to, from + 512 - text.length));
    const before = lines.length;
    for (const box of range.getClientRects()) {
      const line = probe.project(box, visible);
      if (line) lines.push(line);
      if (lines.length >= 24) break;
    }
    if (lines.length > before) {
      const prior = lines[before - 1];
      const next = lines[before];
      // Separate labels laid out on different lines or in different flex cells
      // without introducing spaces between adjacent inline text fragments.
      if (prior && (next.y >= prior.y + prior.height || next.x > prior.x + prior.width + 2)) {
        text += " ";
      }
      text = (text + range.toString()).slice(0, 512);
    }
  }
  if (lines.length) {
    result.textRects = lines;
    result.text = selection ? text : text.trim();
  } else if (selection) return { ...result, status: "missing", count: 0, rects: [] };
  probe.advise(node);
  return result;
}

/** Resolve frame boundaries one at a time, including cross-origin iframes. */
export async function inspectRecorder(
  page: Page, tab: string, target: InspectionTarget, rules?: RecorderRules,
): Promise<InspectionResult> {
  if (!validTarget(target)) return emptyInspection("invalid");
  const recorded = target.kind === "selector" ? target : undefined;
  const selector = recorded?.selector || "";
  const context = recorded?.executionContext;
  if (context?.tab && context.tab !== tab) return emptyInspection("wrong-tab", selector);
  const size = page.viewportSize();
  if (!size || page.isClosed()) return emptyInspection("unavailable");
  const path: string[] = [];
  const pageUrl = page.url();
  let frame: Frame = page.mainFrame();
  let view: Projection = { x: 0, y: 0, sx: 1, sy: 1, clip: { x: 0, y: 0, ...size }, masked: false };
  try {
    for (let depth = 0; depth <= 8; depth++) {
      const frameSelector = context?.framePath?.[depth];
      const url = frame.url();
      if (!frameSelector && recorded?.url && new URL(recorded.url).href !== url) {
        return emptyInspection("wrong-page", selector);
      }
      // The only expression source is the same static selector routine used
      // by the recorder. All request fields are serialized as arguments.
      const picker = await frame.evaluateHandle<typeof recorderSelector>("(" + recorderSelector.toString() + ")");
      let result: Observation;
      try { result = await picker.evaluate(observe, { target, frameSelector, view, mask: privateElements, rules }); }
      finally { await picker.dispose(); }
      if (page.url() !== pageUrl || frame.url() !== url || frame.isDetached()) return emptyInspection("wrong-page", selector);
      if (!result.child) {
        if (frameSelector) return emptyInspection(result.status, selector);
        return { ...result, executionContext: { tab, framePath: path } };
      }
      const handle = await frame.evaluateHandle(css => document.querySelector(css), result.selector);
      try {
        const child = await handle.asElement()?.contentFrame();
        if (!child) return emptyInspection("unavailable", selector);
        path.push(result.selector);
        view = result.child;
        frame = child;
      } finally { await handle.dispose(); }
    }
  } catch {
    // Navigation can invalidate handles. Never send a remote browser error,
    // stack, URL or document fragment back over the recording socket.
  }
  return emptyInspection("unavailable", selector);
}
