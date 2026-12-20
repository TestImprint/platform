import type { TestImprintClient } from "../client.js";
import type { ImportPayload, JUnitImportPayload } from "../types.js";

export type ImportResult = {
  placement?: import("../types.js").ReportPlacement;
  imported: number;
  importId?: string;
  reportId?: string;
  batchId?: string;
  duplicate?: boolean;
  framework: string;
  suiteId: string | null;
  runs: { id: string; flowId: string; status: string; title: string }[];
};

export class ImportsResource {
  constructor(private client: TestImprintClient) {}

  /**
   * Bulk-ingest external test results. Each test in `payload.results` maps
   * to a Flow (find-or-created by name + framework) and produces a Run with
   * StepResults reflecting the test's steps.
   *
   * @example
   * ```ts
   * await client.imports.send({
   *   framework: "playwright",
   *   environment: "ci",
   *   suiteName: "E2E",
   *   results: playwrightResults.map(toTestImprintShape),
   * });
   * ```
   */
  junit(xml: string, options: Omit<JUnitImportPayload, "format" | "xml"> = {}): Promise<ImportResult> { return this.client.request("POST", "/api/import", { body: { ...options, format: "junit", xml } }); }

  send(payload: ImportPayload): Promise<ImportResult> {
    return this.client.request("POST", "/api/import", { body: payload });
  }
}
