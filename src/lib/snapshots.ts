export type SnapshotRect = { x: number; y: number; width: number; height: number };
export type SnapshotNode = {
  id: string; parentId?: string; tag: string; attrs: Record<string, string>; style: Record<string, string>;
  children: Array<string | { ref: string }>; rect: SnapshotRect; selector?: string; text?: string;
};
export type StepSnapshot = {
  schemaVersion: 1; kind: "dom" | "native"; phase: "before" | "after"; stepIndex: number; stepId: string;
  elapsedMs: number; capturedAt: string; url: string; title: string; viewport: { width: number; height: number };
  scroll: { x: number; y: number }; rootId: string; nodes: SnapshotNode[]; targetNodeIds: string[];
  truncated: boolean; warnings: string[];
};
export type ExecutionEvent = {
  id: string; elapsedMs: number; timestamp: string; kind: "step" | "console" | "error" | "request" | "navigation" | "quality" | "capture" | "device" | "api";
  level: "info" | "warning" | "error"; message: string; stepIndex?: number; stepId?: string; phase?: "before" | "after";
  data?: Record<string, string | number | boolean | null>;
};
export type EvidenceAttachment = {
  category: "dom-snapshot" | "execution-events"; mimeType: "application/json"; fileName: string; data: string; encoding: "utf8";
  stepIndex?: number; stepId?: string; metadata?: Record<string, unknown>; redacted?: boolean;
};

export function redactSnapshotText(text: string, secrets: readonly string[] = []): string {
  let value = text;
  for (const secret of [...new Set(secrets)].filter(Boolean).sort((a, b) => b.length - a.length)) value = value.split(secret).join("[REDACTED]");
  return value.replace(/((?:password|access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|secret|token|credential|session(?:[_-]?(?:id|token|key))?)\s*[=:]\s*["']?)(?:Bearer\s+|Basic\s+)?[^\s<>"',}]+/gi, "$1[REDACTED]");
}

export function evidenceUrl(raw: string): string {
  try { const value = new URL(raw); return ["http:", "https:"].includes(value.protocol) ? `${value.origin}${value.pathname}`.slice(0, 1500) : value.protocol; } catch { return ""; }
}

export function evidenceTimeMetadata(metadata: unknown): { startElapsedMs?: number; endElapsedMs?: number } {
  if (!metadata || typeof metadata !== "object") return {};
  const value = metadata as Record<string, unknown>;
  const valid = (entry: unknown): entry is number => typeof entry === "number" && Number.isFinite(entry) && entry >= 0 && entry <= 7 * 86_400_000;
  return { ...(valid(value.startElapsedMs) ? { startElapsedMs: value.startElapsedMs } : {}), ...(valid(value.endElapsedMs) ? { endElapsedMs: value.endElapsedMs } : {}) };
}

/** Preserve machine state while masking human diagnostics; a secret such as "passed" must not corrupt a verdict enum. */
export function redactDiagnosticReport<T>(value: T, secrets: readonly string[]): T {
  const structural = new Set(["schemaVersion", "driver", "mode", "platform", "deviceKind", "kind", "status", "level", "phase", "stepId", "id", "timestamp", "startedAt", "finishedAt", "capturedAt", "cohortKey", "unit", "source"]);
  const walk = (child: unknown, key = ""): unknown => {
    if (typeof child === "string") return structural.has(key) ? child : redactSnapshotText(child, secrets);
    if (child instanceof Date) return new Date(child.getTime());
    if (Array.isArray(child)) return child.map((item) => walk(item, key));
    if (child && typeof child === "object") return Object.fromEntries(Object.entries(child).map(([name, entry]) => [name, walk(entry, name)]));
    return child;
  };
  return walk(value) as T;
}

const safeTags = new Set("html head body title div span p main section article aside header footer nav h1 h2 h3 h4 h5 h6 a button input textarea select option optgroup label form fieldset legend ul ol li dl dt dd table thead tbody tfoot tr th td caption colgroup col br hr pre code blockquote strong em b i u s small sub sup figure figcaption img picture details summary dialog progress meter output address time abbr cite q mark svg path circle rect line polyline polygon ellipse g defs linearGradient radialGradient stop use".toLowerCase().split(" "));
const safeAttrs = new Set("id class role title alt type placeholder name value checked selected disabled multiple readonly open colspan rowspan tabindex aria-label aria-labelledby aria-describedby aria-hidden aria-expanded aria-checked aria-selected aria-disabled aria-live data-testid data-test data-cy viewbox d fill stroke stroke-width cx cy r x y x1 x2 y1 y2 width height points rx ry offset stop-color opacity".split(" "));
const safeStyle = (name: string, value: string) => /^[a-zA-Z-]{1,60}$/.test(name) && value.length <= 500 && !/url\s*\(|expression\s*\(|@import|image-set|javascript:|behavior|[<>]/i.test(value);
const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Rebuild only passive elements. The opaque sandbox and CSP also forbid requests, scripts and navigation. */
export function renderSnapshotDocument(snapshot: StepSnapshot, selectedId?: string, outline = "#00cde8"): string {
  const byId = new Map(snapshot.nodes.map((node) => [node.id, node]));
  const visited = new Set<string>();
  const render = (id: string, depth = 0): string => {
    const node = byId.get(id);
    if (!node || visited.has(id) || depth > 80) return "";
    visited.add(id);
    let tag = node.tag.toLowerCase();
    if (!safeTags.has(tag) || ["head", "title"].includes(tag)) return "";
    if (["html", "body"].includes(tag)) tag = "div";
    const attrs = Object.entries(node.attrs).filter(([key, value]) => safeAttrs.has(key.toLowerCase()) && typeof value === "string").map(([key, value]) => `${key.toLowerCase()}="${escapeHtml(value)}"`).join(" ");
    const style = Object.entries(node.style).filter(([key, value]) => typeof value === "string" && safeStyle(key, value)).map(([key, value]) => `${key}:${value}`).join(";");
    const highlight = id === selectedId ? `;outline:3px solid ${outline}!important;outline-offset:2px!important` : "";
    const content = node.children.map((child) => typeof child === "string" ? escapeHtml(child) : render(child.ref, depth + 1)).join("");
    return `<${tag} ${attrs} data-testimprint-node="${escapeHtml(id)}" style="${escapeHtml(style + highlight)}">${content}${["input", "img", "br", "hr", "col"].includes(tag) ? "" : `</${tag}>`}`;
  };
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; script-src 'none'"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;overflow:hidden}*{animation:none!important;transition:none!important;caret-color:transparent!important}input,textarea,button,select{pointer-events:none}</style></head><body><div style="position:relative;transform:translate(${-Math.max(0, snapshot.scroll.x)}px,${-Math.max(0, snapshot.scroll.y)}px)">${render(snapshot.rootId)}</div></body></html>`;
}

export function isStepSnapshot(raw: unknown): raw is StepSnapshot {
  if (!raw || typeof raw !== "object") return false;
  const item = raw as StepSnapshot;
  if (item.schemaVersion !== 1 || !["dom", "native"].includes(item.kind) || !["before", "after"].includes(item.phase) || !Number.isInteger(item.stepIndex) || item.stepIndex < 0 || typeof item.stepId !== "string" || item.stepId.length > 300 || !Number.isFinite(item.elapsedMs) || item.elapsedMs < 0 || typeof item.capturedAt !== "string" || !Number.isFinite(Date.parse(item.capturedAt)) || typeof item.url !== "string" || item.url.length > 2000 || typeof item.title !== "string" || item.title.length > 1000 || !item.viewport || ![item.viewport.width, item.viewport.height].every((n) => Number.isFinite(n) && n > 0 && n <= 20_000) || !item.scroll || ![item.scroll.x, item.scroll.y].every(Number.isFinite) || !Array.isArray(item.nodes) || item.nodes.length > 3000 || typeof item.rootId !== "string" || !Array.isArray(item.targetNodeIds) || item.targetNodeIds.length > 100 || !item.targetNodeIds.every((id) => typeof id === "string" && id.length <= 300) || !Array.isArray(item.warnings) || item.warnings.length > 30 || !item.warnings.every((text) => typeof text === "string" && text.length <= 2000) || typeof item.truncated !== "boolean") return false;
  const ids = new Set<string>();
  return item.nodes.every((node) => {
    if (!node || typeof node !== "object" || typeof node.id !== "string" || node.id.length > 300 || ids.has(node.id) || typeof node.tag !== "string" || node.tag.length > 100 || !node.attrs || typeof node.attrs !== "object" || Array.isArray(node.attrs) || !node.style || typeof node.style !== "object" || Array.isArray(node.style) || !Array.isArray(node.children) || node.children.length > 3000 || !node.rect || ![node.rect.x, node.rect.y, node.rect.width, node.rect.height].every(Number.isFinite)) return false;
    ids.add(node.id);
    return Object.entries(node.attrs).length <= 80 && Object.entries(node.style).length <= 100 && [...Object.values(node.attrs), ...Object.values(node.style)].every((value) => typeof value === "string" && value.length <= 20_000) && node.children.every((child) => typeof child === "string" && child.length <= 20_000 || child && typeof child === "object" && typeof child.ref === "string" && child.ref.length <= 300) && (node.text === undefined || typeof node.text === "string" && node.text.length <= 20_000) && (node.selector === undefined || typeof node.selector === "string" && node.selector.length <= 2000);
  }) && ids.has(item.rootId);
}

export type SnapshotDelta = { added: number; removed: number; changed: number; items: Array<{ kind: "added" | "removed" | "changed"; selector: string; tag: string; before?: string; after?: string; fields: string[] }> };
export function compareSnapshots(before: StepSnapshot, after: StepSnapshot): SnapshotDelta {
  const key = (node: SnapshotNode) => node.selector || node.id;
  const left = new Map(before.nodes.map((node) => [key(node), node]));
  const right = new Map(after.nodes.map((node) => [key(node), node]));
  const delta: SnapshotDelta = { added: 0, removed: 0, changed: 0, items: [] };
  const add = (item: SnapshotDelta["items"][number]) => { if (delta.items.length < 100) delta.items.push(item); };
  for (const [selector, node] of left) {
    const other = right.get(selector);
    if (!other) { delta.removed++; add({ kind: "removed", selector, tag: node.tag, before: node.text?.slice(0, 200), fields: [] }); continue; }
    const fields: string[] = [];
    if (node.tag !== other.tag) fields.push("element");
    if (node.text !== other.text) fields.push("text");
    const attrs = new Set([...Object.keys(node.attrs), ...Object.keys(other.attrs)]);
    for (const attr of attrs) if (node.attrs[attr] !== other.attrs[attr]) fields.push(attr);
    if (node.style.display !== other.style.display || node.style.visibility !== other.style.visibility) fields.push("visibility");
    if (fields.length) { delta.changed++; add({ kind: "changed", selector, tag: node.tag, before: node.text?.slice(0, 200), after: other.text?.slice(0, 200), fields }); }
  }
  for (const [selector, node] of right) if (!left.has(selector)) { delta.added++; add({ kind: "added", selector, tag: node.tag, after: node.text?.slice(0, 200), fields: [] }); }
  return delta;
}

const xmlDecode = (value: string) => value.replace(/&(?:quot|apos|lt|gt|amp);/g, (entity) => ({ "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">", "&amp;": "&" }[entity] || entity));
/** Bounded passive XML inspection: no DTD/entity expansion or executable markup. */
export function parseNativeHierarchy(source: string, secrets: readonly string[] = []): SnapshotNode[] {
  const nodes: SnapshotNode[] = []; const stack: SnapshotNode[] = [];
  for (const match of source.slice(0, 2_000_000).matchAll(/<\/?([A-Za-z_][\w.:-]*)([^<>]*)>/g)) {
    const closing = match[0].startsWith("</");
    if (closing) { stack.pop(); continue; }
    if (nodes.length >= 3000) break;
    const attrs: Record<string, string> = {};
    for (const attr of match[2].matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/g)) {
      if (Object.keys(attrs).length >= 60) break;
      attrs[attr[1]] = redactSnapshotText(xmlDecode(attr[3]), secrets).slice(0, 2000);
    }
    const sensitive = /true/i.test(attrs.password || attrs.secure || "") || /SecureTextField|password/i.test(attrs.type || match[1]);
    if (sensitive) for (const name of ["text", "value", "label", "name"]) if (attrs[name]) attrs[name] = "[REDACTED]";
    const bounds = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(attrs.bounds || "");
    const rect = bounds ? { x: Number(bounds[1]), y: Number(bounds[2]), width: Number(bounds[3]) - Number(bounds[1]), height: Number(bounds[4]) - Number(bounds[2]) } : { x: Number(attrs.x) || 0, y: Number(attrs.y) || 0, width: Number(attrs.width) || 0, height: Number(attrs.height) || 0 };
    const parent = stack.at(-1); const id = `n${nodes.length}`;
    const identifier = attrs["resource-id"] || attrs["content-desc"] || attrs.name;
    const node: SnapshotNode = { id, ...(parent ? { parentId: parent.id } : {}), tag: match[1], attrs, style: {}, children: [], rect, text: attrs.text || attrs.label || attrs.value || "", ...(identifier && identifier !== "[REDACTED]" ? { selector: identifier } : {}) };
    if (parent) parent.children.push({ ref: id });
    nodes.push(node); if (!match[0].endsWith("/>")) stack.push(node);
  }
  return nodes;
}

export function captureNativeSnapshot(source: string, options: { stepIndex: number; stepId: string; phase: "before" | "after"; elapsedMs: number; viewport: { width: number; height: number }; secrets?: readonly string[] }): StepSnapshot {
  const nodes = parseNativeHierarchy(source, options.secrets);
  if (!nodes.length) nodes.push({ id: "n0", tag: "hierarchy", attrs: {}, style: {}, children: [], rect: { x: 0, y: 0, ...options.viewport } });
  return { schemaVersion: 1, kind: "native", phase: options.phase, stepIndex: options.stepIndex, stepId: options.stepId, elapsedMs: options.elapsedMs, capturedAt: new Date().toISOString(), url: "", title: "Native accessibility hierarchy", viewport: options.viewport, scroll: { x: 0, y: 0 }, rootId: nodes[0].id, nodes, targetNodeIds: [], truncated: nodes.length >= 3000 || source.length > 2_000_000, warnings: ["Native accessibility hierarchy; application pixels are available in the step screenshot."] };
}
