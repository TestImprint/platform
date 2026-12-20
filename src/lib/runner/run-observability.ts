import type { BrowserContext, Page } from "playwright";
import { withRunClaimWrite } from "../../server/run-queue";
import { redactSnapshotText } from "../snapshots";
import type { FlowStep } from "./types";

export type RunTelemetry = {
  schemaVersion: 1; runId: string; attempt: number; browser: string; flowId: string;
  routes: string[]; endpoints: Array<{ method: string; path: string; statuses: number[]; count: number }>;
  controls: Array<{ route: string; key: string; tag: string; used: boolean }>;
  code: { supported: boolean; files: Array<{ url: string; functions: number; executedFunctions: number; cssBytes?: number; usedCssBytes?: number }>; note?: string };
  requests: Array<{ stepIndex?: number; stepId?: string; method: string; path: string; status: number; durationMs: number; traceId?: string; spanId?: string; requestId?: string }>;
  warnings: string[];
};

export async function createRunObserver(context: BrowserContext, options: {
  runId: string; workspaceId: string; claimToken: string; flowId: string; attempt: number; browser: string;
  secretValues: () => string[]; retentionDays: number; latencyMs?: number;
}) {
  const clean = (value: string) => redactSnapshotText(value, options.secretValues()).slice(0, 1000);
  const path = (value: string) => { try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) ? clean(`${url.origin}${url.pathname}`) : "unknown"; } catch { return "unknown"; } };
  const telemetry: RunTelemetry = { schemaVersion: 1, runId: options.runId, attempt: options.attempt, browser: options.browser, flowId: options.flowId, routes: [], endpoints: [], controls: [], code: { supported: options.browser === "chromium", files: [] }, requests: [], warnings: ["Coverage and trace observations describe the main browser context. Separate actor contexts retain their child execution evidence and mock assertions."] };
  const routes = new Set<string>(), endpoints = new Map<string, RunTelemetry["endpoints"][number]>();
  const starts = new WeakMap<object, { at: number; stepIndex?: number; stepId?: string }>();
  const pages = new Set<Page>();
  const covered = new Set<Page>();
  const controlMap = new Map<string, RunTelemetry["controls"][number]>();
  const pending = new Set<Promise<void>>();
  let stepIndex: number | undefined, stepId: string | undefined, finished = false;
  const rememberControl = (control: RunTelemetry["controls"][number]) => {
    const key = `${control.route}:${control.key}`;
    const previous = controlMap.get(key);
    if (previous) previous.used ||= control.used;
    else if (controlMap.size < 1000) controlMap.set(key, control);
  };
  await context.exposeBinding("__testimprintRecordControl", (_source, payload: unknown) => {
    if (!payload || typeof payload !== "object") return;
    const control = payload as { route?: unknown; key?: unknown; tag?: unknown };
    if (typeof control.route === "string" && typeof control.key === "string" && typeof control.tag === "string" && control.key.length <= 1000 && control.route.length <= 4000 && control.tag.length <= 30) rememberControl({ route: path(control.route), key: clean(control.key), tag: control.tag, used: true });
  });
  const inventory = async (page: Page) => {
    if (page.isClosed()) return;
    try {
      const controls = await page.evaluate(() => {
        const used = new Set((window as unknown as { __testimprintCoverage?: { used: string[] } }).__testimprintCoverage?.used || []);
        return [...document.querySelectorAll('button,a,input,select,textarea,[role="button"]')].slice(0, 500).map((element, index) => {
          const key = element.getAttribute("data-testid") ? `[data-testid=${JSON.stringify(element.getAttribute("data-testid"))}]` : element.id ? `#${element.id}` : `${element.tagName.toLowerCase()}:${index}`;
          return { key, tag: element.tagName.toLowerCase(), used: used.has(key) };
        });
      });
      for (const control of controls) rememberControl({ ...control, key: clean(control.key), route: path(page.url()) });
    } catch { telemetry.warnings.push("Control inventory was unavailable for a closed or navigating page."); }
  };
  const track = (promise: Promise<void>) => { pending.add(promise); void promise.finally(() => pending.delete(promise)).catch(() => undefined); };
  if (options.latencyMs) {
    const delay = Math.min(2000, Math.max(0, options.latencyMs));
    await context.route("**/*", async (route) => { await new Promise((resolve) => setTimeout(resolve, delay)); await route.fallback(); });
  }
  // Literal browser code avoids transpiler naming helpers in the page realm.
  await context.addInitScript({ content: `(() => {
    const key = (element) => element.getAttribute("data-testid") ? '[data-testid=' + JSON.stringify(element.getAttribute("data-testid")) + ']' : element.id ? '#' + element.id : element.tagName.toLowerCase() + ':' + [...document.querySelectorAll('button,a,input,select,textarea,[role="button"]')].indexOf(element);
    const state = { used: [] };
    Object.defineProperty(window, "__testimprintCoverage", { value: state, configurable: false });
    const record = (element) => { if (state.used.length >= 2000) return; const identity = key(element); state.used.push(identity); window.__testimprintRecordControl({route: location.origin + location.pathname, key: identity, tag: element.tagName.toLowerCase()}).catch(() => {}); };
    document.addEventListener("click", (event) => { const element = event.target instanceof Element ? event.target.closest('button,a,input,select,textarea,[role="button"]') : null; if (element) record(element); }, true);
    document.addEventListener("input", (event) => { if (event.target instanceof Element) record(event.target); }, true);
  })();` });
  const prepare = async (page: Page) => {
    pages.add(page);
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame() && routes.size < 300) routes.add(path(frame.url())); });
    if (options.browser === "chromium") {
      try { await page.coverage.startJSCoverage({ resetOnNavigation: false }); await page.coverage.startCSSCoverage({ resetOnNavigation: false }); covered.add(page); }
      catch { telemetry.warnings.push("Code coverage was unavailable for a page."); }
    }
  };
  context.on("page", (page) => track(prepare(page)));
  for (const page of context.pages()) await prepare(page);
  context.on("request", (request) => starts.set(request, { at: Date.now(), stepIndex, stepId }));
  context.on("response", (response) => track((async () => {
    const request = response.request();
    const started = starts.get(request);
    if (!["xhr", "fetch"].includes(request.resourceType())) return;
    const address = path(request.url()), method = request.method(), status = response.status(), key = `${method} ${address}`;
    if (!endpoints.has(key) && endpoints.size < 500) endpoints.set(key, { method, path: address, statuses: [], count: 0 });
    const endpoint = endpoints.get(key);
    if (endpoint) { endpoint.count++; if (!endpoint.statuses.includes(status)) endpoint.statuses.push(status); }
    if (telemetry.requests.length >= 1000) return;
    const headers = await response.allHeaders();
    const trace = /^00-([a-f0-9]{32})-([a-f0-9]{16})-[a-f0-9]{2}$/i.exec(headers.traceparent || "");
    telemetry.requests.push({ ...(started?.stepIndex === undefined ? {} : { stepIndex: started.stepIndex, stepId: started.stepId }), method, path: address, status, durationMs: Math.max(0, Date.now() - (started?.at || Date.now())), ...(trace && !/^0+$/.test(trace[1]) && !/^0+$/.test(trace[2]) ? { traceId: trace[1].toLowerCase(), spanId: trace[2].toLowerCase() } : {}), ...(headers["x-request-id"] ? { requestId: clean(headers["x-request-id"]).slice(0, 200) } : {}) });
  })().catch(() => { telemetry.warnings.push("Some request correlation metadata was unavailable."); })));
  return {
    async ready() { await Promise.allSettled([...pending]); },
    async beforeStep(step: FlowStep, index: number) { await Promise.allSettled([...pending]); for (const page of pages) await inventory(page); stepIndex = index; stepId = step.id; },
    async finish() {
      if (finished) return telemetry;
      finished = true;
      await Promise.allSettled([...pending]);
      for (const page of pages) {
        if (page.isClosed()) continue;
        routes.add(path(page.url()));
        await inventory(page);
        if (covered.has(page)) {
          const js = await page.coverage.stopJSCoverage().catch(() => []);
          const css = await page.coverage.stopCSSCoverage().catch(() => []);
          telemetry.code.files.push(...js.slice(0, 150).map((file) => ({ url: path(file.url), functions: file.functions.length, executedFunctions: file.functions.filter((fn) => fn.ranges[0]?.count > 0).length })));
          telemetry.code.files.push(...css.slice(0, 100).map((file) => ({ url: path(file.url), functions: 0, executedFunctions: 0, cssBytes: file.text?.length || 0, usedCssBytes: Math.min(file.text?.length || 0, file.ranges.reduce((sum, range) => sum + range.end - range.start, 0)) })));
        }
      }
      telemetry.routes = [...routes].filter((route) => route !== "unknown").slice(0, 300);
      telemetry.endpoints = [...endpoints.values()];
      telemetry.controls = [...controlMap.values()];
      telemetry.warnings = [...new Set(telemetry.warnings)];
      if (!telemetry.code.supported) telemetry.code.note = "JavaScript/CSS instrumentation requires Chromium. Route, control and endpoint observations remain available.";
      await withRunClaimWrite(options.runId, options.claimToken, async (tx) => {
        await tx.labRecord.create({ data: { workspaceId: options.workspaceId, kind: "run-telemetry", name: `Observed coverage · ${options.runId}`, status: "complete", data: JSON.stringify(telemetry), expiresAt: new Date(Date.now() + options.retentionDays * 86400_000) } });
      });
      return telemetry;
    },
  };
}
