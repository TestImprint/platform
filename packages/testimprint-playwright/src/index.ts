import { validReceipt } from "../../verification.js";
import { randomUUID } from "node:crypto";
import type { Reporter, TestCase, TestResult, FullConfig, FullResult } from "@playwright/test/reporter";
import { ReportError, Results } from "./report.js";

export type TestImprintReporterOptions = {
  /** TestImprint origin, or the full /api/import URL used by earlier releases. */
  apiUrl?: string;
  /** Prefer TESTIMPRINT_API_KEY over storing a key in a configuration file. */
  apiKey?: string;
  /** Group results under a named TestImprint suite. */
  suiteName?: string;
  /** Destination TestImprint project ID or name. Independent of Playwright projects. */
  testimprintProject?: string;
  /** Environment label such as staging. */
  environment?: string;
  /** Unique per execution and shard. Reuse only for identical upload retries. */
  reportId?: string;
  /** Fail an otherwise successful run if the report could not be sent. Default false. */
  failOnError?: boolean;
  /** Include diagnostic steps, error messages and stacks. Default true. */
  includeDiagnostics?: boolean;
  /** Print a local summary without uploading or requiring a key. */
  debug?: boolean;
};

function endpoint(raw: string): URL {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  const local = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || (!local && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    throw new ReportError("Use an HTTPS TestImprint origin or loopback HTTP without credentials, query or fragment.");
  }
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/api/import") ? path : path + "/api/import";
  return url;
}

// Reuse the serialized body and ID after an ambiguous connection failure.
// Never follow redirects or echo server error bodies into the job log.
async function upload(url: URL, key: string, body: string, count: number, reportId: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(30_000),
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body,
      });
    } catch {
      if (!attempt) continue;
      throw new ReportError("Connection failed or timed out. Check the report in TestImprint before rerunning.");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (!attempt && [408, 500, 502, 503, 504].includes(response.status)) continue;
      const hint = response.status === 409 ? " Check the report ID and destination for conflicts."
        : [401, 403].includes(response.status) ? " Check the API key and workspace permissions." : "";
      throw new ReportError("Upload failed (HTTP " + response.status + ")." + hint);
    }
    const receipt = await response.json().catch(() => null) as { imported?: number; reportId?: string; duplicate?: boolean } | null;
    if (!receipt || !validReceipt(receipt, reportId, count, false)) throw new ReportError("Report ID or import count was not confirmed. Check the report in TestImprint.");
    return receipt.duplicate ? "Already imported" : "Uploaded";
  }
}

export default class TestImprintReporter implements Reporter {
  private root = process.cwd();
  private readonly results: Results;
  private readonly projectName?: string;
  private readonly reportId: string;
  private problem?: string;

  constructor(private readonly options: TestImprintReporterOptions = {}) {
    this.projectName = (options.testimprintProject ?? process.env.TESTIMPRINT_PROJECT)?.trim() || undefined;
    this.results = new Results(this.projectName ?? "", options.includeDiagnostics ?? true);
    this.reportId = options.reportId ?? process.env.TESTIMPRINT_REPORT_ID ?? "pw:" + randomUUID();
  }

  onBegin(config: FullConfig) {
    this.root = config.rootDir;
  }

  onTestEnd(test: TestCase, result: TestResult) {
    if (this.problem) return;
    try {
      this.results.add(test, result, this.root);
    } catch (error) {
      // Playwright swallows exceptions in reporter callbacks. Remember a
      // collection failure so we never silently upload a partial report.
      this.problem = error instanceof ReportError ? error.message : "Could not collect a Playwright test result.";
    }
  }

  async onEnd(run: FullResult) {
    try {
      if (this.problem) throw new ReportError(this.problem);
      const results = this.results.collect();
      if (!results.length) {
        console.log("[testimprint] No tests reported. Nothing to upload.");
        return;
      }
      if (!/^[A-Za-z0-9._:/-]{1,200}$/.test(this.reportId)) {
        throw new ReportError("Invalid report ID. Use 1–200 letters, digits, dots, underscores, colons, slashes or hyphens.");
      }
      const body = JSON.stringify({
        framework: "playwright", reportId: this.reportId,
        environment: this.options.environment ?? process.env.TESTIMPRINT_ENV ?? process.env.NODE_ENV ?? "ci",
        suiteName: this.options.suiteName ?? process.env.TESTIMPRINT_SUITE,
        projectName: this.projectName, results,
      });
      if (Buffer.byteLength(body) > 10 * 1024 * 1024) {
        throw new ReportError("Report exceeds 10 MiB. Split the run into shards or disable diagnostics.");
      }
      if (this.options.debug) {
        const counts: Record<string, number> = {};
        for (const result of results) counts[result.status] = (counts[result.status] ?? 0) + 1;
        const summary = Object.entries(counts).map(([status, count]) => count + " " + status).join(", ");
        console.log("[testimprint] Local preview — " + summary + ". Nothing uploaded.");
        return;
      }
      const key = (this.options.apiKey ?? process.env.TESTIMPRINT_API_KEY)?.trim();
      if (!key) throw new ReportError("Set TESTIMPRINT_API_KEY to upload results or use debug mode.");
      const url = endpoint(this.options.apiUrl ?? process.env.TESTIMPRINT_API_URL ?? "http://localhost:3001");
      const action = await upload(url, key, body, results.length, this.reportId);
      console.log("[testimprint] " + action + " " + results.length + " test(s).");
    } catch (error) {
      const message = error instanceof ReportError ? error.message : "Report could not be sent.";
      console.error("[testimprint] " + message);
      if (this.options.failOnError && run.status === "passed") return { status: "failed" as const };
    }
  }
}
