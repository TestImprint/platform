import { validReceipt } from "../../../verification.js";
import { readFileSync, statSync } from "node:fs";
import { stdin } from "node:process";
import { createApiClient } from "../api.js";
import { resolveConfig } from "../config.js";
import { info, success } from "../output.js";

const MAX_REPORT_BYTES = 10 * 1024 * 1024;
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of stdin) { const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk; size += bytes.length; if (size > MAX_REPORT_BYTES) throw new Error("Report input exceeds 10MB."); chunks.push(bytes); }
  return Buffer.concat(chunks).toString("utf8");
}
export async function importCommand(source: string, opts: { project?: string; api?: string; framework?: string; suite?: string; env?: string; format?: string; reportId?: string; generationId?: string }): Promise<void> {
  if (opts.format && !["junit", "json"].includes(opts.format)) throw new Error("Report format must be junit or json.");
  const client = createApiClient(resolveConfig({ apiUrl: opts.api }));
  let raw: string;
  if (source === "-") raw = await readStdin();
  else { try { if (statSync(source).size > MAX_REPORT_BYTES) throw new Error("Report input exceeds 10MB."); raw = readFileSync(source, "utf8"); } catch (error) { throw new Error(`Could not read ${source}: ${error instanceof Error ? error.message : error}`); } }
  if (Buffer.byteLength(raw) > MAX_REPORT_BYTES) throw new Error("Report input exceeds 10MB."); raw = raw.replace(/^\uFEFF/, "");
  const format = opts.format || (raw.trimStart().startsWith("<") ? "junit" : "json");
  let payload: Record<string, unknown>;
  if (format === "junit") payload = { format: "junit", xml: raw };
  else { let parsed: unknown; try { parsed = JSON.parse(raw); } catch (error) { throw new Error(`Input is not valid JSON: ${error instanceof Error ? error.message : error}`); } if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("JSON report must be an object with results[]."); payload = parsed as Record<string, unknown>; }
  const project = opts.project ?? (payload.projectId === undefined && payload.projectName === undefined ? process.env.TESTIMPRINT_PROJECT : undefined);
  if (project !== undefined) {
    delete payload.projectId;
    payload.projectName = project;
  }
  if (opts.framework) payload.framework = opts.framework;
  if (opts.suite) payload.suiteName = opts.suite;
  if (opts.env) payload.environment = opts.env;
  if (opts.reportId) payload.reportId = opts.reportId;
  if (opts.generationId) payload.generationId = opts.generationId;
  const result = await client.request<{ placement?: { adoptedTests: number; testsInOtherProjects: number; adoptedSuite: boolean }; imported: number; framework: string; duplicate?: boolean; reportId?: string; runs: Array<{ id: string; title: string }> }>("/api/import", { method: "POST", body: JSON.stringify(payload) });
  if (!validReceipt(result, payload.reportId, Array.isArray(payload.results) ? payload.results.length : undefined))
    throw new Error("Server did not confirm the report and its imported runs.");
  success(`${result.duplicate ? "Already imported" : "Imported"} ${result.imported} test(s) as ${result.framework}.`);
  if (result.placement && payload.projectName) info(`Project: ${result.placement.adoptedTests} unassigned tests adopted, ${result.placement.testsInOtherProjects} kept in other projects.`);
  if (result.reportId) info(`Report: ${result.reportId}`);
  for (const run of result.runs.slice(0, 5)) info(`  · ${run.id}  ${run.title}`);
  if (result.runs.length > 5) info(`  · …and ${result.runs.length - 5} more`);
}
