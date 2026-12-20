import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ApiError, createApiClient } from "../api.js";
import { resolveConfig } from "../config.js";
import { info, table } from "../output.js";

export async function reportsListCommand(options: { api?: string }): Promise<void> {
  const client = createApiClient(resolveConfig({ apiUrl: options.api }));
  const result = await client.request<{ items: Array<{ id: string; reportId: string; framework: string; format: string; status: string; summary: { total?: number }; createdAt: string }> }>("/api/reports/imports");
  info(table(result.items.map((item) => ({ id: item.id, report: item.reportId, framework: item.framework, format: item.format, status: item.status, tests: item.summary?.total ?? "-", created: item.createdAt })), [{ key: "id", label: "ID" }, { key: "report", label: "Report ID" }, { key: "framework", label: "Framework" }, { key: "format", label: "Format" }, { key: "status", label: "Status" }, { key: "tests", label: "Tests" }, { key: "created", label: "Created" }]));
}
export async function reportsBatchesCommand(suiteId: string, options: { api?: string }): Promise<void> {
  const client = createApiClient(resolveConfig({ apiUrl: options.api }));
  const result = await client.request<{ items: Array<{ id: string; label: string; createdAt: string; runCount: number }> }>(`/api/reports/suites/${encodeURIComponent(suiteId)}/batches`);
  info(table(result.items.map((batch) => ({ id: batch.id, label: batch.label, runs: batch.runCount, created: batch.createdAt })), [{ key: "id", label: "Batch ID" }, { key: "label", label: "Label" }, { key: "runs", label: "Runs" }, { key: "created", label: "Created" }]));
}
export async function reportsExportCommand(options: { api?: string; run?: string; suite?: string; batch?: string; format?: string; output?: string; force?: boolean }): Promise<void> {
  if (options.format && options.format !== "junit") throw new Error("Report export currently supports --format junit.");
  if (Boolean(options.run) === Boolean(options.suite)) throw new Error("Choose exactly one --run <id> or --suite <id>.");
  if (options.suite && !options.batch) throw new Error("Suite exports require --batch <id>. List batches with: testimprint reports batches <suite-id>.");
  if (options.batch && !options.suite) throw new Error("--batch is only valid with --suite.");
  const client = createApiClient(resolveConfig({ apiUrl: options.api }));
  const path = options.run ? `/api/reports/runs/${encodeURIComponent(options.run)}/junit` : `/api/reports/suites/${encodeURIComponent(options.suite!)}/junit?batchId=${encodeURIComponent(options.batch!)}`;
  const response = await client.raw(path, { headers: { Accept: "application/xml" } });
  if (!response.ok) { const body = await response.json().catch(() => null) as { error?: string } | null; throw new ApiError(response.status, body?.error || `Report export failed: HTTP ${response.status}`, body); }
  const chunks: Uint8Array[] = []; let size = 0; const reader = response.body?.getReader();
  if (!reader) throw new Error("Report response has no content.");
  try { while (true) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength; if (size > 10 * 1024 * 1024) throw new Error("Exported report exceeds 10MB."); chunks.push(next.value); } } catch (error) { await reader.cancel(); throw error; } finally { reader.releaseLock(); }
  const xml = Buffer.concat(chunks).toString("utf8");
  if (!xml.trimStart().startsWith("<?xml") && !xml.trimStart().startsWith("<testsuite")) throw new Error("Server did not return a JUnit XML report.");
  if (!options.output || options.output === "-") { process.stdout.write(xml); return; }
  const destination = resolve(options.output);
  try { writeFileSync(destination, xml, { encoding: "utf8", flag: options.force ? "w" : "wx" }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`Output already exists: ${destination}. Use --force to replace it.`); throw error; }
  info(`JUnit XML saved to ${destination}`);
}
