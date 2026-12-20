import type { PrismaClient } from "@prisma/client";
import type { BrowserContext, Page } from "playwright";
import { safeJson } from "../../server/quality-intelligence";
import type { ApiRequestDefinition, FlowStep } from "./types";
import { interpolateXmlBody, isXmlBody } from "../soap";

type FlowDefinition = {
  id: string;
  workspaceId?: string;
  steps: string;
  setupSteps: string;
  teardownSteps: string;
  fragmentIds: string;
  dependencies: string;
  networkMocks: string;
};

export { type NetworkMock } from "./advanced-network";
import { createNetworkMockController, type NetworkMock, type NetworkMockController } from "./advanced-network";

function withStableIds(steps: FlowStep[], prefix: string): FlowStep[] {
  return steps.map((step, index) => ({ ...step, id: `${prefix}:${step.id || index}` }));
}

export async function buildRunnerPlan(
  prisma: Pick<PrismaClient, "flow" | "flowFragment">,
  flow: FlowDefinition,
): Promise<{ steps: FlowStep[]; networkMocks: NetworkMock[] }> {
  const dependencyIds = safeJson<string[]>(flow.dependencies, []);
  const fragmentIds = safeJson<string[]>(flow.fragmentIds, []);
  const [dependencies, fragments] = await Promise.all([
    dependencyIds.length
      ? prisma.flow.findMany({ where: { id: { in: dependencyIds }, ...(flow.workspaceId ? { workspaceId: flow.workspaceId } : {}) } })
      : Promise.resolve([]),
    fragmentIds.length
      ? prisma.flowFragment.findMany({ where: { id: { in: fragmentIds }, ...(flow.workspaceId ? { workspaceId: flow.workspaceId } : {}) } })
      : Promise.resolve([]),
  ]);
  const dependencyById = new Map(dependencies.map((item) => [item.id, item]));
  const fragmentById = new Map(fragments.map((item) => [item.id, item]));
  if (new Set(dependencyIds).size !== dependencies.length || new Set(fragmentIds).size !== fragments.length) {
    throw new Error("A dependency or fragment was deleted or is outside this workspace.");
  }

  const steps = [
    ...withStableIds(safeJson<FlowStep[]>(flow.setupSteps, []), `setup:${flow.id}`),
    ...dependencyIds.flatMap((id) => {
      const dependency = dependencyById.get(id);
      return dependency
        ? withStableIds(safeJson<FlowStep[]>(dependency.steps, []), `dependency:${id}`)
        : [];
    }),
    ...fragmentIds.flatMap((id) => {
      const fragment = fragmentById.get(id);
      return fragment
        ? withStableIds(safeJson<FlowStep[]>(fragment.steps, []), `fragment:${id}`)
        : [];
    }),
    ...safeJson<FlowStep[]>(flow.steps, []),
    ...withStableIds(safeJson<FlowStep[]>(flow.teardownSteps, []), `teardown:${flow.id}`),
  ];

  return {
    steps,
    networkMocks: safeJson<NetworkMock[]>(flow.networkMocks, []),
  };
}

function substitute(value: string, parameters: Record<string, unknown>): string {
  return value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, key: string) => {
    const replacement = parameters[key];
    return replacement === undefined || replacement === null ? match : String(replacement);
  });
}

export function applyParametersToStep(
  step: FlowStep,
  parameters: Record<string, unknown>,
): FlowStep {
  const replace = (value: unknown): unknown => {
    if (typeof value === "string") return substitute(value, parameters);
    if (Array.isArray(value)) return value.map(replace);
    if (value && typeof value === "object") {
      const xml = "method" in value && "body" in value && isXmlBody(value as ApiRequestDefinition);
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [
        key, xml && key === "body" ? interpolateXmlBody(child, parameters) : replace(child),
      ]));
    }
    return value;
  };
  return replace(step) as FlowStep;
}

export async function installNetworkMocks(context: BrowserContext, mocks: NetworkMock[]): Promise<NetworkMockController> {
  const controller = createNetworkMockController(mocks);
  await controller.attach(context);
  return controller;
}

type PerformanceCapture = {
  lcp: number | null;
  cls: number | null;
  supported: { lcp: boolean; cls: boolean };
  flush(): void;
};

/** Observe before navigation: LCP and layout shifts are not getEntriesByType entries. */
export async function installPerformanceObservers(page: Page): Promise<void> {
  // A source string keeps this injected browser code independent of the TS runtime's helpers.
  await page.addInitScript({ content: `(() => {
    const state = { lcp: null, cls: null, supported: { lcp: false, cls: false }, flush: () => {} };
    window.__testimprintPerformance = state;
    if (typeof PerformanceObserver === 'undefined') return;
    const observers = [];
    let sessionScore = 0, sessionStart = null, lastShift = null;
    const consumeLcp = entries => {
      for (const entry of entries) state.lcp = entry.startTime;
    };
    const consumeShifts = entries => {
      for (const entry of entries) {
        if (entry.hadRecentInput || typeof entry.value !== 'number') continue;
        if (sessionStart === null || entry.startTime - lastShift > 1000 || entry.startTime - sessionStart > 5000) {
          sessionScore = 0;
          sessionStart = entry.startTime;
        }
        lastShift = entry.startTime;
        sessionScore += entry.value;
        state.cls = Math.max(state.cls || 0, sessionScore);
      }
    };
    const observe = (type, key, consume) => {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) return;
      try {
        const observer = new PerformanceObserver(list => consume(list.getEntries()));
        observer.observe({ type, buffered: true });
        observers.push({ observer, consume });
        state.supported[key] = true;
        if (key === 'cls') state.cls = 0;
      } catch { state.supported[key] = false; }
    };
    observe('largest-contentful-paint', 'lcp', consumeLcp);
    observe('layout-shift', 'cls', consumeShifts);
    state.flush = () => {
      for (const item of observers) item.consume(item.observer.takeRecords());
    };
  })();` });
}

export function accessibilityTags(standard: string): string[] {
  if (standard === "wcag2a") return ["wcag2a"];
  if (standard === "wcag2aa") return ["wcag2a", "wcag2aa"];
  if (standard === "wcag21aa") return ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
  if (standard === "wcag22aa") return ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
  throw new Error(`Unsupported accessibility standard: ${standard}`);
}

export async function collectPerformanceMetrics(page: Page) {
  // Short flows can finish before the first contentful paint is delivered.
  // Wait for evidence, with a bound; unsupported or empty pages remain unavailable.
  await page.waitForFunction(() => {
    const state = (window as Window & { __testimprintPerformance?: PerformanceCapture }).__testimprintPerformance;
    state?.flush();
    return !state?.supported.lcp || state.lcp !== null;
  }, undefined, { timeout: 3000 }).catch(() => undefined);
  return page.evaluate(() => {
    const navigation = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    const paints = performance.getEntriesByType("paint");
    const fcp = paints.find((entry) => entry.name === "first-contentful-paint")?.startTime ?? null;
    const capture = (window as Window & { __testimprintPerformance?: PerformanceCapture }).__testimprintPerformance;
    capture?.flush();
    const lcp = capture?.supported.lcp ? capture.lcp : null;
    const cls = capture?.supported.cls ? capture.cls : null;
    return {
      ttfb: navigation ? navigation.responseStart - navigation.requestStart : null,
      domContentLoaded: navigation
        ? navigation.domContentLoadedEventEnd - navigation.startTime
        : null,
      loadTime: navigation ? navigation.loadEventEnd - navigation.startTime : null,
      fcp,
      lcp,
      cls,
      totalBytes: resources.reduce((total, resource) => total + (resource.transferSize || 0), 0),
      resourceCount: resources.length,
      supportedVitals: capture?.supported ?? { lcp: false, cls: false },
      measuredAt: new Date().toISOString(),
    };
  });
}
