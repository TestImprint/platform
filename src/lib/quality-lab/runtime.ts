import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { jsonPathValue } from "../runner/api-steps";
import { testingServiceRequest } from "../../server/testing-services";
import { isHosted } from "../../server/deployment";
import { gate, localizationSchema, mutationAdapterSchema, mutationFixtureSchema, object, upgradeSchema, zapActiveSchema, zapSchema } from "./types";
import { parseMutationReport, parseZapReport } from "./reports";

export async function executeMutationFixture(raw: unknown) {
  const input = mutationFixtureSchema.parse(raw); type Fixture = (...values: number[]) => number;
  const original: Fixture = input.fixture === "clamp" ? (x, min = 0, max = 10) => Math.min(max, Math.max(min, x)) : (price, percent = 0) => price * (1 - percent / 100);
  const variants: Array<[string, Fixture]> = input.fixture === "clamp" ? [["remove-lower-bound", (x, _min, max = 10) => Math.min(max, x)], ["remove-upper-bound", (x, min = 0) => Math.max(min, x)], ["zero-return", () => 0]] : [["add-discount", (p, d = 0) => p * (1 + d / 100)], ["remove-discount", p => p], ["zero-return", () => 0]];
  if (!input.tests.every(test => original(...test.input) === test.expected)) throw new Error("The original fixture must pass every supplied test before mutation execution.");
  const mutants = variants.map(([id, execute], index) => ({ id, mutatorName: id, location: { start: { line: index + 1 } }, status: input.tests.some(test => execute(...test.input) !== test.expected) ? "Killed" : "Survived" }));
  return { ...parseMutationReport("stryker", { schemaVersion: "1", files: { [`fixtures/${input.fixture}.ts`]: { mutants } } }, input.minimumScore), engine: "bounded-local-fixture", testsExecuted: input.tests.length * (variants.length + 1), originalPassed: true, note: "Actual fixed fixture implementations and operator variants were executed against your examples. This score applies only to this fixture, not your application." };
}

function executableSetting(name: string): string[] { const raw = process.env[name]; if (!raw) throw new Error(`${name} is not configured; the external engine is unavailable.`); let command: unknown; try { command = JSON.parse(raw); } catch { throw new Error(`${name} must be an administrator-configured JSON argv array.`); } if (!Array.isArray(command) || !command.length || command.length > 30 || command.some(value => typeof value !== "string" || value.length > 4000 || value.includes("\0"))) throw new Error("Invalid configured engine command."); return command as string[]; }
function zapScriptCommand(setting: string, script: "zap-baseline.py" | "zap-full-scan.py"): string[] {
  const command = executableSetting(setting);
  const scriptIndexes = command.flatMap((value, index) => value.split(/[/\\]/).at(-1) === script ? [index] : []);
  const other = script === "zap-full-scan.py" ? "zap-baseline.py" : "zap-full-scan.py";
  const executable = command[0].split(/[/\\]/).at(-1) || "";
  const direct = scriptIndexes[0] === 0 ||
    (scriptIndexes[0] === 1 && /^(?:python(?:3(?:\.\d+)?)?|pypy3?|node)(?:\.exe)?$/i.test(executable));
  if (scriptIndexes.length !== 1 || !direct ||
      command.some(value => value.split(/[/\\]/).at(-1) === other)) {
    throw new Error(`${setting} must directly invoke ${script} as the executable or as a Python/Node script, without ${other}.`);
  }
  for (const [flag, placeholder] of [["-t", "{target}"], ["-J", "{report}"]]) {
    if (command.filter(value => value === flag).length !== 1 ||
        command.indexOf(flag) <= scriptIndexes[0] ||
        command[command.indexOf(flag) + 1] !== placeholder ||
        command.filter(value => value.includes(placeholder)).length !== 1) {
      throw new Error(`${setting} must pass ${flag} ${placeholder} exactly once after ${script}.`);
    }
  }
  return command;
}
function activeZapCommand(): string[] { return zapScriptCommand("QUALITY_LAB_ZAP_ACTIVE_COMMAND", "zap-full-scan.py"); }
function baselineZapCommand(): string[] { return zapScriptCommand("QUALITY_LAB_ZAP_COMMAND", "zap-baseline.py"); }
function activeZapConfigured(): boolean { try { activeZapCommand(); return true; } catch { return false; } }
function baselineZapConfigured(): boolean { try { baselineZapCommand(); return true; } catch { return false; } }
export function qualityEngineCapabilities(workspaceId: string) { let projects: Record<string, unknown> = {}; try { projects = object(JSON.parse(process.env.QUALITY_LAB_MUTATION_PROJECTS || "{}")); } catch { /* Explicitly unavailable until valid configuration. */ } const visibleProjects = Object.entries(projects).filter(([, value]) => Array.isArray(object(value).workspaceIds) && (object(value).workspaceIds as unknown[]).includes(workspaceId)).map(([id]) => id); return { zap: { configured: baselineZapConfigured() && zapAllowedOrigins(workspaceId).length > 0, engine: "ZAP baseline CLI" }, zapActive: { configured: !isHosted() && activeZapConfigured() && zapActiveAllowedOrigins(workspaceId).length > 0, engine: "ZAP full-scan CLI" }, mutation: { configured: visibleProjects.length > 0, projects: visibleProjects.slice(0, 50) }, localization: { engine: "installed Playwright Chromium", requiresBrowser: true }, localMutation: { fixtures: ["clamp", "discount"] }, note: "Configuration is not proof of engine availability. Missing executables, interrupted work and invalid reports fail explicitly." }; }
export function zapAllowedOrigins(workspaceId: string): string[] { try { const value = object(JSON.parse(process.env.QUALITY_LAB_ZAP_ALLOWED_ORIGINS || "{}"))[workspaceId]; return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; } catch { return []; } }
export function zapActiveAllowedOrigins(workspaceId: string): string[] {
  try {
    const value = object(JSON.parse(process.env.QUALITY_LAB_ZAP_ACTIVE_ALLOWED_ORIGINS || "{}"))[workspaceId];
    if (!Array.isArray(value) || value.length > 100) return [];
    return value.filter((item): item is string => {
      if (typeof item !== "string" || item.length > 253) return false;
      try { const url = new URL(item); return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && url.origin === item; }
      catch { return false; }
    });
  } catch { return []; }
}
export function mutationProjectAllowed(workspaceId: string, projectId: string) { let projects: Record<string, unknown>; try { projects = object(JSON.parse(process.env.QUALITY_LAB_MUTATION_PROJECTS || "{}")); } catch { return false; } const config = object(projects[projectId]); return Array.isArray(config.workspaceIds) && config.workspaceIds.includes(workspaceId); }
export function qualityEngineConfigHash(kind: string, raw: unknown) { const input = object(raw); let config: unknown; if (kind === "mutation-adapter") config = object(JSON.parse(process.env.QUALITY_LAB_MUTATION_PROJECTS || "{}"))[String(input.project)] || {}; else if (kind === "zap-active") config = { command: process.env.QUALITY_LAB_ZAP_ACTIVE_COMMAND, origins: zapActiveAllowedOrigins(String(input._workspaceId || "")) }; else config = { command: process.env.QUALITY_LAB_ZAP_COMMAND, origins: zapAllowedOrigins(String(input._workspaceId || "")) }; return createHash("sha256").update(JSON.stringify(config)).digest("hex"); }
function frozenEngineInput(kind: string, raw: unknown) { const { _engineConfigHash, _workspaceId, ...input } = object(raw); if (kind === "mutation-adapter" && (typeof _workspaceId !== "string" || !mutationProjectAllowed(_workspaceId, String(input.project)))) throw new Error("Mutation project is not configured for this workspace."); if (_engineConfigHash && _engineConfigHash !== qualityEngineConfigHash(kind, { ...input, _workspaceId })) throw new Error("The administrator's engine configuration changed after dispatch; create a fresh job."); return input; }
async function runCommand(command: string[], cwd: string, report: string, signal?: AbortSignal, extraEnv: Record<string, string> = {}) {
  signal?.throwIfAborted(); const safeEnvironment = Object.fromEntries(["PATH", "JAVA_HOME", "PHP_INI_SCAN_DIR", "LANG", "LC_ALL", "SYSTEMROOT", "XDEBUG_MODE"].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]!]));
  const argv = command.map(value => value.replaceAll("{report}", report));
  return new Promise<number>((done, reject) => {
    let output = 0, stopped = false, finished = false;
    let escalation: NodeJS.Timeout | undefined, hardDeadline: NodeJS.Timeout | undefined;
    const child = spawn(argv[0], argv.slice(1), { cwd, env: { ...safeEnvironment, ...extraEnv, TESTIMPRINT_MUTATION_REPORT: report }, shell: false, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    const kill = (kind: NodeJS.Signals) => { try { if (process.platform !== "win32" && child.pid) process.kill(-child.pid, kind); else child.kill(kind); } catch { /* Process group already ended. */ } };
    const failure = () => new Error("External engine was interrupted, timed out, or exceeded its output budget.");
    const finish = (error?: Error, code?: number) => {
      if (finished) return;
      finished = true;
      // The launcher can close before descendants with separate stdio exit.
      // Enforce cancellation on the whole group before retiring the timeout.
      if (stopped && process.platform !== "win32" && child.pid) kill("SIGKILL");
      clearTimeout(timer); clearTimeout(escalation); clearTimeout(hardDeadline);
      signal?.removeEventListener("abort", stop);
      if (error) reject(error); else done(code!);
    };
    const stop = () => {
      if (stopped || finished) return;
      stopped = true;
      kill("SIGTERM");
      escalation = setTimeout(() => kill("SIGKILL"), 1000); escalation.unref();
      hardDeadline = setTimeout(() => finish(failure()), 5000);
    };
    const timer = setTimeout(stop, 300000);
    const chunk = (value: Buffer) => { output += value.length; if (output > 1024 * 1024) stop(); };
    child.stdout.on("data", chunk); child.stderr.on("data", chunk);
    signal?.addEventListener("abort", stop, { once: true });
    child.once("error", () => finish(new Error("Configured external engine could not start. Check the administrator's engine installation.")));
    child.once("close", (code, terminated) => {
      if (signal?.aborted || stopped || terminated || code === null || output > 1024 * 1024) finish(failure());
      else finish(undefined, code);
    });
  });
}
async function readReport(filename: string) { const info = await stat(filename); if (!info.isFile() || info.size > 5 * 1024 * 1024) throw new Error("The external engine report is missing or oversized."); return JSON.parse(await readFile(filename, "utf8")); }
function requireZapReportOrigin(raw: unknown, origin: string) {
  const report = object(raw), sites = report.site;
  if (!["ZAP", "OWASP ZAP"].includes(String(report["@programName"])) ||
      typeof report["@version"] !== "string" || !report["@version"].trim() || report["@version"].length > 100 ||
      typeof report["@generated"] !== "string" || !report["@generated"].trim() || report["@generated"].length > 200) {
    throw new Error("ZAP report is missing traditional ZAP metadata.");
  }
  if (!Array.isArray(sites) || !sites.length || sites.length > 100) throw new Error("ZAP report has no bounded measured sites.");
  for (const rawSite of sites) {
    const name = object(rawSite)["@name"];
    if (typeof name !== "string" || name.length > 4096) throw new Error("ZAP report is missing a site origin.");
    let site: URL;
    try { site = new URL(name); } catch { throw new Error("ZAP report has an invalid site origin."); }
    if (!["http:", "https:"].includes(site.protocol) || site.username || site.password ||
        site.pathname !== "/" || site.search || site.hash || site.origin !== origin) {
      throw new Error("ZAP report contains a site outside the approved target origin.");
    }
  }
}
export async function executeMutationAdapter(raw: unknown, signal?: AbortSignal) { const input = mutationAdapterSchema.parse(frozenEngineInput("mutation-adapter", raw)), projects = object(JSON.parse(process.env.QUALITY_LAB_MUTATION_PROJECTS || "{}")), project = object(projects[input.project]); if (project.engine !== input.engine || !Array.isArray(project.command) || typeof project.cwd !== "string") throw new Error("This project/engine is not configured by an administrator."); const command = project.command; if (!command.length || command.some(value => typeof value !== "string" || value.includes("\0"))) throw new Error("Invalid mutation command configuration."); const directory = await mkdtemp(join(tmpdir(), "testimprint-mutate-")); try { const report = join(directory, "mutation.json"), code = await runCommand(command as string[], resolve(project.cwd), report, signal); if (![0, 1].includes(code)) throw new Error(`Mutation engine exited with execution error ${code}.`); const result = parseMutationReport(input.engine, await readReport(report), input.minimumScore); if (code && result.gate.passed) return { ...result, gate: gate(false, "Engine exited nonzero despite a passing parsed score.") }; return { ...result, engine: input.engine, exitCode: code }; } finally { await rm(directory, { recursive: true, force: true }); } }
export async function executeZap(raw: unknown, signal?: AbortSignal) { const input = zapSchema.parse(frozenEngineInput("zap", raw)); const url = new URL(input.targetUrl); if (url.search || url.hash || url.username || url.password || !["http:", "https:"].includes(url.protocol)) throw new Error("Use a credential-free HTTP(S) target without query or fragment.");
  // This preflight validates the target. ZAP follows links itself; constrain its container/network separately.
  const configured = baselineZapCommand();
  if (!zapAllowedOrigins(String(object(raw)._workspaceId || "")).includes(url.origin)) throw new Error("An administrator must explicitly allow this exact ZAP target origin."); await testingServiceRequest({ url: url.toString(), signal, timeoutMs: 3000, maxBytes: 1024 * 1024 });
  const directory = await mkdtemp(join(tmpdir(), "testimprint-zap-")); try { const report = join(directory, "zap.json"), command = configured.map(value => value.replaceAll("{target}", url.toString())); const code = await runCommand(command, directory, report, signal); if (![0, 1, 2].includes(code)) throw new Error(`ZAP did not complete scanning (exit ${code}).`); const rawReport = await readReport(report); requireZapReportOrigin(rawReport, url.origin); const result = parseZapReport(rawReport, input.maximumRisk, url.origin); return { ...result, exitCode: code, invocationId: randomUUID() }; } finally { await rm(directory, { recursive: true, force: true }); } }

/** Active scanning is an operator-installed, isolated ZAP full-scan command. The target preflight does not contain the scanner's own egress. */
export async function executeZapActive(raw: unknown, signal?: AbortSignal) {
  if (isHosted()) throw new Error("Active ZAP scans are unavailable in hosted deployments.");
  const frozen = object(raw);
  if (typeof frozen._workspaceId !== "string" || typeof frozen._engineConfigHash !== "string" ||
      frozen._engineConfigHash !== qualityEngineConfigHash("zap-active", frozen)) {
    throw new Error("The active ZAP configuration changed after dispatch; create a fresh job.");
  }
  const input = zapActiveSchema.parse(frozenEngineInput("zap-active", raw));
  const url = new URL(input.targetUrl);
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("Active ZAP scans cover the whole approved origin; use its credential-free HTTP(S) root URL.");
  }
  if (!zapActiveAllowedOrigins(frozen._workspaceId).includes(url.origin)) {
    throw new Error("An administrator must explicitly allow this exact active ZAP target origin.");
  }
  const configured = activeZapCommand();
  const preflight = await testingServiceRequest({ url: url.toString(), signal, timeoutMs: 3000, maxBytes: 1024 * 1024 });
  if (preflight.status < 200 || preflight.status >= 300) throw new Error("The active ZAP target did not return a successful preflight response.");
  const directory = await mkdtemp(join(tmpdir(), "testimprint-zap-active-"));
  try {
    const report = join(directory, "zap.json");
    const command = configured.map(value => value.replaceAll("{target}", url.toString()));
    const code = await runCommand(command, directory, report, signal);
    if (![0, 1, 2].includes(code)) throw new Error(`Active ZAP scan did not complete (exit ${code}).`);
    const rawReport = await readReport(report);
    requireZapReportOrigin(rawReport, url.origin);
    const result = parseZapReport(rawReport, input.maximumRisk, url.origin);
    signal?.throwIfAborted();
    const coverageUnverified = result.alerts.length === 0;
    return { ...result, mode: "active" as const, exitCode: code, invocationId: randomUUID(),
      gate: coverageUnverified ? gate(false, "Active scan inconclusive: zero-alert traditional ZAP JSON does not prove target requests or test coverage.") : result.gate,
      note: coverageUnverified ? "The configured ZAP full-scan command produced a report, but target request coverage is unverified. Review scanner connectivity and logs before relying on this result." : "The configured ZAP full-scan command completed and produced a valid report. Coverage remains limited to its configured context and observed requests." };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function executeLocalization(raw: unknown, signal?: AbortSignal) {
  const input = localizationSchema.parse(raw), origin = new URL(input.url).origin; const browser = await chromium.launch({ headless: true }); const close = () => { void browser.close(); }; signal?.addEventListener("abort", close, { once: true }); const results: Array<Record<string, unknown>> = [];
  try { for (const locale of input.locales) { signal?.throwIfAborted(); const context = await browser.newContext({ locale, timezoneId: input.timezoneId, viewport: { width: input.width, height: input.height }, serviceWorkers: "block" }); let requests = 0, bytes = 0, boundaryError = false;
      try { await context.routeWebSocket("**/*", ws => ws.close()); await context.route("**/*", async route => { try { if (++requests > 100 || route.request().method() !== "GET" || new URL(route.request().url()).origin !== origin) throw new Error("Localization audit permits bounded same-origin read-only resources."); const response = await testingServiceRequest({ url: route.request().url(), signal, timeoutMs: 3000, maxBytes: 2 * 1024 * 1024 }); bytes += response.body.length; if (bytes > 20 * 1024 * 1024) throw new Error("Audit resource budget exceeded."); const headers = { ...response.headers }; for (const key of ["content-length", "content-encoding", "transfer-encoding", "set-cookie"]) delete headers[key]; await route.fulfill({ status: response.status, headers, body: response.body }); } catch { boundaryError = true; await route.abort().catch(() => {}); } });
        const page = await context.newPage(); await page.goto(input.url, { waitUntil: "networkidle", timeout: 20000 }); const data = await page.evaluate(({ untranslated, formats }) => { const nodes = [...document.querySelectorAll("body *")].slice(0, 10000).filter(element => { const r = element.getBoundingClientRect(), style = getComputedStyle(element); return r.width > 0 && r.height > 0 && style.visibility !== "hidden" && style.display !== "none"; }); return { lang: document.documentElement.lang, direction: getComputedStyle(document.documentElement).direction, horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 2, clipped: nodes.filter(e => e.children.length === 0 && !["INPUT", "TEXTAREA", "SCRIPT", "STYLE"].includes(e.tagName) && (e.scrollWidth > e.clientWidth + 2 || e.scrollHeight > e.clientHeight + 2) && ["hidden", "clip"].includes(getComputedStyle(e).overflow)).map(e => ({ tag: e.tagName.toLowerCase(), id: e.id.slice(0, 100) })).slice(0, 100), untranslatedMatches: untranslated.filter(text => document.body.innerText.includes(text)), formats: formats.map(check => ({ selector: check.selector, text: document.querySelector(check.selector)?.textContent?.trim() ?? null })) }; }, { untranslated: input.untranslated, formats: input.formats });
        const expectedDirection = input.requiredDirection === "auto" ? /^(ar|fa|he|ur)(?:-|$)/i.test(locale) ? "rtl" : "ltr" : input.requiredDirection; const checks = [{ name: "document language", passed: data.lang.toLowerCase().split("-")[0] === locale.toLowerCase().split("-")[0] }, { name: "writing direction", passed: data.direction === expectedDirection }, { name: "viewport clipping", passed: !data.horizontalOverflow && !data.clipped.length }, { name: "untranslated literals", passed: !data.untranslatedMatches.length }, { name: "resource boundary", passed: !boundaryError }];
        for (let i = 0; i < input.formats.length; i++) { const check = input.formats[i]; const expected = check.kind === "date" ? new Intl.DateTimeFormat(locale, { timeZone: input.timezoneId }).format(new Date(check.value)) : new Intl.NumberFormat(locale, check.kind === "currency" ? { style: "currency", currency: check.currency || "USD" } : {}).format(Number(check.value)); checks.push({ name: `${check.kind}: ${check.selector}`, passed: data.formats[i].text === expected }); }
        results.push({ locale, expectedDirection, actualDirection: data.direction, lang: data.lang, clipped: data.clipped, checks, gate: gate(checks.every(check => check.passed), ...checks.filter(check => !check.passed).map(check => check.name)) });
      } finally { await context.close(); }
    } return { schemaVersion: 1, results, gate: gate(results.length === input.locales.length && results.every(result => object(result.gate).passed === true), ...(results.some(result => object(result.gate).passed !== true) ? ["Localization checks failed."] : [])), note: "Browser-rendered measurements at an explicit locale/timezone/viewport. Untranslated detection checks configured literals; it is not automatic linguistic correctness." };
  } finally { signal?.removeEventListener("abort", close); await browser.close(); }
}

export async function executeUpgrade(raw: unknown, jobId: string, signal?: AbortSignal, onJournal?: (journal: Array<Record<string, unknown>>) => Promise<void>) {
  const input = upgradeSchema.parse(raw), journal: Array<Record<string, unknown>> = []; const targetOrigin = new URL(input.targetUrl).origin;
  const apply = async (label: string, action: typeof input.rollback.apply, abort?: AbortSignal) => { journal.push({ phase: label, state: "started", at: new Date().toISOString() }); await onJournal?.([...journal]); const response = await testingServiceRequest({ ...action, headers: { ...action.headers, "Idempotency-Key": `${jobId}:${label}` }, body: action.body.replaceAll("{{TARGET_URL}}", input.targetUrl), signal: abort, timeoutMs: 10000 }); if (response.status < 200 || response.status >= 300) throw new Error(`${label} adapter rejected the operation.`); journal.push({ phase: label, state: "succeeded", at: new Date().toISOString(), status: response.status }); await onJournal?.([...journal]); };
  const verify = async (label: string, check: typeof input.rollback.verify, abort?: AbortSignal) => { if (new URL(check.url).origin !== targetOrigin) throw new Error("Version verification must use the declared target origin."); const response = await testingServiceRequest({ url: check.url, signal: abort, timeoutMs: 5000 }); const passed = response.status === check.expectedStatus && (!check.jsonPath || JSON.stringify(jsonPathValue(JSON.parse(response.body.toString("utf8")), check.jsonPath)) === JSON.stringify(check.equals)); journal.push({ phase: `${label}:verify`, state: passed ? "succeeded" : "failed", at: new Date().toISOString(), status: response.status }); if (!passed) throw new Error(`${label} verification failed.`); };
  let failure = "", rollbackSucceeded = false, applied = false;
  try { for (const version of input.versions) { signal?.throwIfAborted(); applied = true; await apply(version.label, version.apply, signal); await verify(version.label, version.verify, signal); } } catch (error) { failure = error instanceof Error ? error.message : "Upgrade failed."; }
  finally { if (applied && (failure || input.alwaysRollback)) { const cleanupSignal = AbortSignal.timeout(30000); try { await apply("rollback", input.rollback.apply, cleanupSignal); await verify("rollback", input.rollback.verify, cleanupSignal); rollbackSucceeded = true; } catch { failure = failure ? `${failure} Rollback was not verified; manual reconciliation is required.` : "Rollback was not verified; manual reconciliation is required."; } } }
  return { schemaVersion: 1, journal, rollbackSucceeded, cleanupRequired: applied && (Boolean(failure) || input.alwaysRollback) && !rollbackSucceeded, gate: gate(!failure && (!input.alwaysRollback || rollbackSucceeded), ...(failure ? [failure] : [])), note: "Adapters perform the actual deployment/migration. Idempotency headers require adapter support; uncertain effects are not automatically replayed." };
}
