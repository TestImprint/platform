import { BrowserCloudResource } from "./resources/browser-cloud.js";
import { QualityLabResource } from "./resources/quality-lab.js";
import { DataStreamsResource } from "./resources/data-streams.js";
import { PlatformOpsResource } from "./resources/platform-ops.js";
import { PlatformResource } from "./resources/platform.js";
import { TestImprintError } from "./error.js";
import { ProjectsResource } from "./resources/projects.js";
import { FlowsResource } from "./resources/flows.js";
import { RunsResource } from "./resources/runs.js";
import { SuitesResource } from "./resources/suites.js";
import { EnvironmentsResource } from "./resources/environments.js";
import { IntegrationsResource } from "./resources/integrations.js";
import { ImportsResource } from "./resources/imports.js";
import { WorkspacesResource } from "./resources/workspaces.js";
import { AuthResource } from "./resources/auth.js";
import { QualityResource } from "./resources/quality.js";
import { ReportsResource } from "./resources/reports.js";
import { AutomationResource } from "./resources/automation.js";

export type TestImprintClientOptions = {
  /**
   * TestImprint API base URL. Defaults to the environment variable
   * `TESTIMPRINT_API_URL` or `http://localhost:3001`.
   */
  apiUrl?: string;
  /**
   * Bearer API key (`qvk_...`). Required for non-browser clients. Read from
   * `TESTIMPRINT_API_KEY` if not provided. Browser code that already has a
   * session cookie can omit this and pass `credentials: "include"` via
   * {@link TestImprintClientOptions.fetch}.
   */
  apiKey?: string;
  /**
   * Replace the global fetch (e.g. to use a proxy, custom retries, or
   * authenticated cookies in a Node service). Receives the same arguments
   * as `fetch`.
   */
  fetch?: typeof fetch;
  /**
   * Default request timeout in milliseconds. The SDK aborts requests that
   * exceed this. 0 disables the timeout. Defaults to 30 seconds.
   */
  timeoutMs?: number;
};

const DEFAULT_API_URL = "http://localhost:3001";
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Top-level TestImprint API client.
 *
 * @example
 * ```ts
 * import { TestImprintClient } from "@testimprint/sdk";
 *
 * const client = new TestImprintClient({ apiKey: process.env.TESTIMPRINT_API_KEY });
 *
 * const flows = await client.flows.list();
 * const run = await client.flows.dispatch("flow_abc", { environmentId: "env_staging" });
 * await client.runs.waitFor(run.id, { timeoutMs: 120_000 });
 * ```
 */
export class TestImprintClient {
  readonly apiUrl: string;
  readonly apiKey?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  readonly projects: ProjectsResource;
  readonly flows: FlowsResource;
  readonly runs: RunsResource;
  readonly suites: SuitesResource;
  readonly environments: EnvironmentsResource;
  readonly integrations: IntegrationsResource;
  readonly imports: ImportsResource;
  readonly workspaces: WorkspacesResource;
  readonly auth: AuthResource;
  readonly quality: QualityResource;
  readonly reports: ReportsResource;
  readonly automation: AutomationResource;
  readonly browserCloud: BrowserCloudResource;
  readonly qualityLab: QualityLabResource;
  readonly dataStreams: DataStreamsResource;
  readonly platformOps: PlatformOpsResource;
  readonly platform: PlatformResource;

  constructor(opts: TestImprintClientOptions = {}) {
    this.apiUrl = (
      opts.apiUrl ||
      (typeof process !== "undefined" ? process.env?.TESTIMPRINT_API_URL : undefined) ||
      DEFAULT_API_URL
    ).replace(/\/+$/, "");
    this.apiKey =
      opts.apiKey ||
      (typeof process !== "undefined" ? process.env?.TESTIMPRINT_API_KEY : undefined);
    this.fetchImpl = opts.fetch || globalThis.fetch.bind(globalThis);
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    this.projects = new ProjectsResource(this);
    this.flows = new FlowsResource(this);
    this.runs = new RunsResource(this);
    this.suites = new SuitesResource(this);
    this.environments = new EnvironmentsResource(this);
    this.integrations = new IntegrationsResource(this);
    this.imports = new ImportsResource(this);
    this.workspaces = new WorkspacesResource(this);
    this.auth = new AuthResource(this);
    this.quality = new QualityResource(this);
    this.reports = new ReportsResource(this);
    this.automation = new AutomationResource(this);
    this.browserCloud = new BrowserCloudResource(this);
    this.qualityLab = new QualityLabResource(this);
    this.dataStreams = new DataStreamsResource(this);
    this.platformOps = new PlatformOpsResource(this);
    this.platform = new PlatformResource(this);
  }

  /**
   * Make a low-level request. Most users should reach for the resource
   * namespaces (`client.flows.list()` etc.) instead, but this is exposed
   * for endpoints not yet wrapped.
   */
  async request<T = unknown>(
    method: string,
    path: string,
    init: { body?: unknown; query?: Record<string, unknown>; headers?: Record<string, string>; responseType?: "json" | "text" | "bytes"; maxBytes?: number; timeoutMs?: number } = {},
  ): Promise<T> {
    const url = this.buildUrl(path, init.query);
    const headers = new Headers({ Accept: "application/json", ...(init.headers || {}) });
    if (this.apiKey) headers.set("Authorization", `Bearer ${this.apiKey}`);

    const reqInit: RequestInit = { method, headers };
    if (init.body !== undefined) {
      headers.set("Content-Type", "application/json");
      reqInit.body = JSON.stringify(init.body);
    }

    // A caller's remaining poll budget can shorten the configured request timeout.
    const timeout = init.timeoutMs === undefined ? this.timeoutMs :
      this.timeoutMs > 0 ? Math.min(this.timeoutMs, init.timeoutMs) : init.timeoutMs;
    const controller = timeout > 0 ? new AbortController() : null;
    if (controller) reqInit.signal = controller.signal;
    const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;

    try {
      const response = await this.fetchImpl(url, reqInit);
      if (response.status === 204) return undefined as T;
      let body: unknown = null;
      const contentType = response.headers.get("content-type") || "";
      if (init.maxBytes !== undefined || init.responseType === "bytes") {
        const maximum = init.maxBytes ?? 32 * 1024 * 1024;
        if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 256 * 1024 * 1024) throw new TestImprintError(0, "Response byte limit must be between 1 byte and 256 MiB.");
        const reader = response.body?.getReader(); const chunks: Uint8Array[] = []; let length = 0;
        if (reader) {
          try { while (true) { const next = await reader.read(); if (next.done) break; length += next.value.byteLength; if (length > maximum) throw new TestImprintError(0, `Response exceeds ${maximum} bytes.`); chunks.push(next.value); } }
          catch (error) { await reader.cancel().catch(() => undefined); throw error; }
          finally { reader.releaseLock(); }
        }
        const bytes = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        if (response.ok && init.responseType === "bytes") body = bytes;
        else { const text = new TextDecoder().decode(bytes); try { body = init.responseType === "text" && response.ok ? text : contentType.includes("application/json") ? JSON.parse(text) : text; } catch { body = text; } }
      } else if (init.responseType === "text") body = await response.text();
      else if (contentType.includes("application/json")) { try { body = await response.json(); } catch (error) { if (controller?.signal.aborted) throw error; /* Preserve the existing best-effort JSON behavior. */ } }
      else { try { body = await response.text(); } catch (error) { if (controller?.signal.aborted) throw error; } }
      if (!response.ok) throw TestImprintError.fromResponse(response, body);
      return body as T;
    } catch (error) {
      if (error instanceof TestImprintError) throw error;
      if (controller?.signal.aborted || error instanceof Error && error.name === "AbortError") throw new TestImprintError(0, `Request timed out after ${timeout}ms`);
      throw new TestImprintError(0, error instanceof Error ? error.message : String(error));
    } finally { if (timer) clearTimeout(timer); }
  }

  private buildUrl(path: string, query?: Record<string, unknown>): string {
    const base = path.startsWith("http") ? path : `${this.apiUrl}${path}`;
    if (!query) return base;
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) {
        for (const item of v) sp.append(k, String(item));
      } else {
        sp.set(k, String(v));
      }
    }
    const qs = sp.toString();
    return qs ? `${base}?${qs}` : base;
  }
}

export function createClient(opts?: TestImprintClientOptions): TestImprintClient {
  return new TestImprintClient(opts);
}
