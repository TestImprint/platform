import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { BrowserContext, Page } from "playwright";
import { maskSecrets } from "../../server/secret-crypto";
import { interpolateRuntime, jsonPathValue, validateApiStep } from "./api-steps";
import { validateAdvancedStep, type AdvancedResult, type RunnerCondition } from "./advanced-types";
import { browserScope, browserPageFor } from "../browser-cloud/context";
import { createRunnerContext, executeStep, type RunnerContext } from "./step-executor";
import type { FlowStep } from "./types";
import { assertDownloadFormats } from "./advanced-downloads";
import { observeSecurityDocuments } from "./security-documents";

function value(text: string | undefined, context: RunnerContext) { return interpolateRuntime(text || "", context.vars); }
function active(context: RunnerContext) { context.signal?.throwIfAborted(); if (context.advancedDeadline && Date.now() > context.advancedDeadline) throw new Error("Advanced execution deadline exceeded."); }
async function sleep(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => { const finish = () => { signal?.removeEventListener("abort", abort); resolve(); }; const timer = setTimeout(finish, ms); const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(signal?.reason || new Error("Execution aborted.")); }; signal?.addEventListener("abort", abort, { once: true }); });
}
export async function evaluateRunnerCondition(page: Page, condition: RunnerCondition, context: RunnerContext): Promise<boolean> {
  active(context);
  Object.assign(context.vars, context.sharedVariables || {});
  if (condition.source === "variable") {
    const exists = Object.hasOwn(context.vars, condition.name); const actual = context.vars[condition.name]; const expected = value(condition.expected, context);
    return condition.operator === "exists" ? exists : condition.operator === "equals" ? actual === expected : condition.operator === "notEquals" ? actual !== expected : !!actual?.includes(expected);
  }
  const locator = (await browserScope(browserPageFor(context,page),context)).locator(value(condition.selector, context)).first();
  if (condition.operator === "exists") return await locator.count() > 0;
  if (condition.operator === "visible") return locator.isVisible();
  if (condition.operator === "hidden") return !await locator.isVisible();
  if (!await locator.count()) return false;
  const actual = (await locator.textContent({ timeout: 1000 })) || "";
  return condition.operator === "textEquals" ? actual === value(condition.expected, context) : actual.includes(value(condition.expected, context));
}
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let field = ""; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') { if (quoted && text[i + 1] === '"') { field += '"'; i++; } else if (!quoted && field) throw new Error("Malformed CSV quoting."); else quoted = !quoted; }
    else if (char === "," && !quoted) { row.push(field); field = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) { if (char === "\r" && text[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; }
    else field += char;
    if (rows.length > 100001 || row.length > 1000) throw new Error("CSV exceeds supported dimensions.");
  }
  if (quoted) throw new Error("Unterminated CSV quote.");
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}
async function children(page: Page, steps: FlowStep[], context: RunnerContext, result: AdvancedResult, prefix: string): Promise<void> {
  for (const [index, step] of steps.entries()) {
    active(context);
    const budget = context.advancedBudget ??= { remaining: 500 }; if (--budget.remaining < 0) throw new Error("Advanced execution exceeded 500 child steps.");
    Object.assign(context.vars, context.sharedVariables || {});
    const path = `${prefix}/${index}`; const started = Date.now();
    await context.beforeAdvancedStep?.(page, step, path);
    validateApiStep(step);
    try {
      await executeStep(page, step, { ...context, advancedPath: path });
      result.entries.push({ path, stepId: step.id, action: step.action, status: "passed", durationMs: Date.now() - started, ...(context.actorName ? { actor: context.actorName } : {}) });
      await context.afterAdvancedStep?.(page, step, path, "passed");
    } catch (error) {
      result.entries.push({ path, stepId: step.id, action: step.action, status: "failed", durationMs: Date.now() - started, ...(context.actorName ? { actor: context.actorName } : {}), error: maskSecrets(error instanceof Error ? error.message : String(error), context.secretValues) });
      await context.afterAdvancedStep?.(page, step, path, "failed"); throw error;
    }
  }
}
class Barriers {
  private waiting = new Map<string, { arrived: Set<string>; resolve: () => void; reject: (error: Error) => void; promise: Promise<void>; timer: ReturnType<typeof setTimeout> }>();
  constructor(private parties: number, private signal: AbortSignal) {}
  async arrive(name: string, actor: string, timeout: number) {
    this.signal.throwIfAborted();
    let state = this.waiting.get(name);
    if (!state) {
      let resolve!: () => void; let reject!: (error: Error) => void;
      const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); promise.catch(() => undefined);
      const timer = setTimeout(() => reject(new Error(`Barrier ${name} timed out waiting for all actors.`)), timeout);
      state = { arrived: new Set(), resolve, reject, promise, timer }; this.waiting.set(name, state);
    }
    if (state.arrived.has(actor)) throw new Error(`Actor ${actor} reached barrier ${name} twice; use unique barrier names.`);
    state.arrived.add(actor);
    if (state.arrived.size === this.parties) { clearTimeout(state.timer); state.resolve(); }
    await state.promise;
  }
  cancel(error: Error) { for (const state of this.waiting.values()) { clearTimeout(state.timer); state.reject(error); } }
}

export async function executeAdvancedStep(page: Page, step: FlowStep, context: RunnerContext): Promise<void> {
  validateAdvancedStep(step); active(context);
  const config = step.advanced!;
  const result: AdvancedResult = { kind: config.kind, status: "passed", startedAt: new Date().toISOString(), entries: [] };
  context.advancedResults ??= {}; const key = context.advancedPath ? `${context.advancedPath}:${step.id}` : step.id; context.advancedResults[key] = result;
  context.advancedBudget ??= { remaining: 500 };
  const path = context.advancedPath || step.id;
  try {
    switch (config.kind) {
      case "branch": { const matches = await evaluateRunnerCondition(page, config.condition, context); result.details = { branch: matches ? "then" : "else" }; await children(page, matches ? config.thenSteps : config.elseSteps || [], context, result, `${path}/${matches ? "then" : "else"}`); break; }
      case "loop": { let iterations = 0; while (await evaluateRunnerCondition(page, config.condition, context)) { if (iterations >= config.maxIterations) throw new Error(`Loop condition remained true after ${config.maxIterations} iterations.`); await children(page, config.body, context, result, `${path}/iteration-${++iterations}`); } result.details = { iterations }; break; }
      case "waitCondition": { const deadline = Date.now() + (config.timeoutMs ?? 10000); while (!await evaluateRunnerCondition(page, config.condition, context)) { if (Date.now() >= deadline) throw new Error("Conditional wait timed out."); await sleep(Math.min(config.pollMs ?? 100, Math.max(1, deadline - Date.now())), context.signal); } break; }
      case "uploadFixture": { const fixture = context.runnerLab?.fixtures.find((item) => item.id === config.fixtureId); if (!fixture) throw new Error("Fixture was not frozen into this run definition."); const bytes = Buffer.from(fixture.dataBase64, "base64"); if (bytes.length !== fixture.size || createHash("sha256").update(bytes).digest("hex") !== fixture.sha256) throw new Error("Frozen fixture checksum mismatch."); await (await browserScope(browserPageFor(context,page),context)).locator(value(step.selector, context)).first().setInputFiles({ name: fixture.fileName, mimeType: fixture.mimeType, buffer: bytes }); result.details = { fixtureId: fixture.id, size: fixture.size, sha256: fixture.sha256 }; break; }
      case "downloadCheck": {
        const waiting = page.waitForEvent("download", { timeout: 15000 }); waiting.catch(() => undefined);
        await (await browserScope(browserPageFor(context,page),context)).locator(value(step.selector, context)).first().click({ timeout: 10000 }); const download = await waiting;
        try {
          const stream = await download.createReadStream(); if (!stream) throw new Error("Download stream is unavailable.");
          const buffers: Buffer[] = []; let size = 0; const max = config.maxBytes ?? 5 * 1024 * 1024;
          const timer = setTimeout(() => stream.destroy(new Error("Download stream timed out.")), 15000);
          const aborted = () => stream.destroy(new Error("Download stream aborted.")); context.signal?.addEventListener("abort", aborted, { once: true });
          try { for await (const chunk of stream) { active(context); const bytes = Buffer.from(chunk); size += bytes.length; if (size > max) { stream.destroy(); await download.cancel(); throw new Error(`Download exceeds ${max} byte limit.`); } buffers.push(bytes); } }
          finally { clearTimeout(timer); context.signal?.removeEventListener("abort", aborted); }
          const failure = await download.failure(); if (failure) throw new Error("Download failed.");
          const bytes = Buffer.concat(buffers); const sha256 = createHash("sha256").update(bytes).digest("hex"); const text = bytes.toString("utf8");
          if (config.expectedName !== undefined && download.suggestedFilename() !== value(config.expectedName, context)) throw new Error("Download filename assertion failed.");
          if (config.sha256 && sha256 !== config.sha256.toLowerCase()) throw new Error("Download checksum assertion failed.");
          if (config.containsText !== undefined && !text.includes(value(config.containsText, context))) throw new Error("Download text assertion failed.");
          if (config.json && !isDeepStrictEqual(jsonPathValue(JSON.parse(text), config.json.path), config.json.equals)) throw new Error("Download JSON assertion failed.");
          if (config.csv) { const rows = parseCsv(text); if (config.csv.headers && !isDeepStrictEqual(rows[0], config.csv.headers) || config.csv.rowCount !== undefined && Math.max(0, rows.length - 1) !== config.csv.rowCount) throw new Error("Download CSV assertion failed."); }
          result.details = { fileName: maskSecrets(download.suggestedFilename(), context.secretValues), size, sha256, ...await assertDownloadFormats(bytes, config, context.signal) };
        } finally { await download.cancel().catch(() => undefined); await download.delete().catch(() => undefined); } break;
      }
      case "actors": {
        if (context.actorName) throw new Error("Nested actor groups are unsupported.");
        const browser = context.browser || page.context().browser(); if (!browser) throw new Error("Isolated actors require a browser-owned context.");
        const controller = new AbortController(); const signal = context.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal;
        const barriers = new Barriers(config.actors.length, signal); const contexts: BrowserContext[] = []; const shared = context.sharedVariables ??= {};
        const closing = new Map<BrowserContext, Promise<void>>();
        const securityObservers: ReturnType<typeof observeSecurityDocuments>[] = [];
        const close = (item: BrowserContext) => { let pending = closing.get(item); if (!pending) { pending = item.close(); closing.set(item, pending); } return pending; };
        const timer = setTimeout(() => controller.abort(new Error("Multi-actor execution timed out.")), config.timeoutMs ?? 60000);
        const abort = () => { barriers.cancel(new Error("Multi-actor execution aborted.")); for (const actorContext of contexts) void close(actorContext).catch(() => undefined); }; signal.addEventListener("abort", abort, { once: true });
        try {
          const tasks = config.actors.map(async (actor) => {
            const { storageState: _storageState, ...options } = context.actorContextOptions || {};
            const actorContext = await browser.newContext(options); contexts.push(actorContext); signal.throwIfAborted();
            if (context.security) securityObservers.push(observeSecurityDocuments(actorContext, context.security));
            await context.networkMockController?.attach(actorContext);
            const delay = Math.min(2000, Math.max(0, context.requestDelayMs || 0));
            if (delay) await actorContext.route("**/*", async (route) => { try { await sleep(delay, signal); await route.fallback(); } catch { await route.abort("aborted").catch(() => undefined); } });
            const actorPage = await actorContext.newPage();
            const vars = { ...context.vars, ...actor.variables };
            const actorRunner = createRunnerContext({ ...context, browserJourney: undefined, vars, apiResults: {}, advancedResults: context.advancedResults, signal, actorName: actor.name, sharedVariables: shared, barrier: (name, timeout) => barriers.arrive(name, actor.name, timeout), advancedDeadline: Date.now() + (config.timeoutMs ?? 60000) });
            const url = value(actor.url || context.targetUrl, actorRunner); if (url) await actorPage.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
            await children(actorPage, actor.steps, actorRunner, result, `${path}/actor-${actor.name}`);
          });
          try { await Promise.all(tasks); } catch (error) { controller.abort(error); await Promise.allSettled(tasks); throw error; }
          result.details = { actors: config.actors.map((actor) => actor.name) };
        } finally {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          barriers.cancel(new Error("Actor group finished."));
          await Promise.allSettled(securityObservers.map(finish => finish()));
          await Promise.allSettled(contexts.map(close));
        }
        break;
      }
      case "barrier": if (!context.barrier) throw new Error("Barriers require an actor group."); await context.barrier(config.name, config.timeoutMs ?? 10000); break;
      case "publish": { if (!context.actorName) throw new Error("Shared publishes require an actor group."); const captured = context.vars[config.variable]; if (captured === undefined) throw new Error("Published variable is unavailable."); (context.sharedVariables ??= {})[config.name] = captured; if (config.secret !== false && captured && !context.secretValues.includes(captured)) context.secretValues.push(captured); result.details = { variable: config.name }; break; }
      case "networkAssert": { if (!context.networkMockController) throw new Error("Network request tracking is unavailable."); const count = context.networkMockController.count(config.mockId); if (count !== config.count) throw new Error(`Mock ${config.mockId}: expected ${config.count} requests, received ${count}.`); result.details = { mockId: config.mockId, count }; break; }
      case "inboxWait":
      case "inboxTotp": {
        if (!context.workspaceId || !context.runId) throw new Error("Inbox steps require a workspace-bound run.");
        const { waitForInboxMessage, generateInboxTotp } = await import("../../server/testing-services");
        const receipt = config.kind === "inboxWait" ? await waitForInboxMessage(context.workspaceId, config.inboxId, { runId: context.runId, channel: config.channel, contains: config.contains === undefined ? undefined : value(config.contains, context), timeoutMs: config.timeoutMs, extract: config.extract }, context.signal) : await generateInboxTotp(context.workspaceId, config.inboxId, { runId: context.runId });
        for (const secret of receipt.secretValues) if (secret && !context.secretValues.includes(secret)) context.secretValues.push(secret);
        if (receipt.value !== undefined && config.captureName) { context.vars[config.captureName] = receipt.value; if (receipt.value && !context.secretValues.includes(receipt.value)) context.secretValues.push(receipt.value); }
        result.details = { received: true }; break;
      }
    }
  } catch (error) { result.status = "failed"; throw error; }
  finally { result.finishedAt = new Date().toISOString(); }
}
