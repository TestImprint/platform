import { SaxesParser } from "saxes";
import { gate, object } from "./types";

export type SourceFile = { path: string; lines: Array<{ line: number; hits: number }>; branches: { covered: number; total: number } };
const path = (raw: unknown) => { const value = String(raw || "").replaceAll("\\", "/"); if (!value || value.length > 1000 || /[\r\n\0]/.test(value) || value.split("/").includes("..")) throw new Error("Report source paths must be bounded without traversal."); return value; };
const count = (raw: unknown) => { const value = Number(raw); if (typeof raw === "string" && !/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000) throw new Error("Invalid coverage or report count."); return value; };
function bounded(raw: unknown) { if (Buffer.byteLength(typeof raw === "string" ? raw : JSON.stringify(raw) || "") > 5 * 1024 * 1024) throw new Error("Reports are limited to 5MiB."); }
export function parseSourceCoverage(format: "lcov" | "jacoco" | "clover", content: string) {
  bounded(content); const files = new Map<string, SourceFile>(); const lineIndexes = new Map<string, Map<number, {line:number;hits:number}>>(); let current: SourceFile | undefined;
  const file = (name: string) => { const key = path(name); let entry = files.get(key); if (!entry) { if (files.size >= 1000) throw new Error("At most 1000 source files are supported."); entry = { path: key, lines: [], branches: { covered: 0, total: 0 } }; files.set(key, entry); } return entry; };
  let points = 0; const line = (number: unknown, hits: unknown) => { const n = count(number); if (!n || !current || ++points > 100000) throw new Error("Coverage line bounds exceeded."); let index = lineIndexes.get(current.path); if (!index) { index = new Map(); lineIndexes.set(current.path, index); } const existing = index.get(n); if (existing) existing.hits = Math.max(existing.hits, count(hits)); else { const point = { line: n, hits: count(hits) }; current.lines.push(point); index.set(n, point); } };
  if (format === "lcov") {
    for (const text of content.split(/\r?\n/)) { if (text.startsWith("SF:")) current = file(text.slice(3)); else if (text.startsWith("DA:")) { const [n, hits] = text.slice(3).split(","); line(n, hits); } else if (text.startsWith("BRDA:")) { if (!current) throw new Error("Branch outside source record."); const value = text.slice(5).split(",")[3]; current.branches.total++; if (value !== "-" && count(value) > 0) current.branches.covered++; } else if (text === "end_of_record") current = undefined; }
  } else {
    // Standard JaCoCo's fixed external DTD is metadata only. Saxes never loads it.
    let xml = content; if (format === "jacoco") xml = xml.replace(/<!DOCTYPE\s+report\s+PUBLIC\s+["']-\/\/JACOCO\/\/DTD Report 1\.[01]\/\/EN["']\s+["'](?:report\.dtd|https?:\/\/www\.jacoco\.org\/jacoco\/trunk\/coverage\/report\.dtd)["']\s*>/, "");
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("XML entities and custom DTDs are not supported.");
    const parser = new SaxesParser({ xmlns: false }); let depth = 0, elements = 0, packageName = "", root = "";
    parser.on("doctype", () => { throw new Error("Custom DTDs are not supported."); }); parser.on("error", error => { throw error; });
    parser.on("opentag", tag => { if (++depth > 30 || ++elements > 250000 || Object.keys(tag.attributes).length > 50) throw new Error("Coverage XML complexity exceeded."); const a = tag.attributes as Record<string, string>; if (!root) root = tag.name;
      if (format === "jacoco") { if (tag.name === "package") packageName = a.name || ""; if (tag.name === "sourcefile") current = file(`${packageName ? packageName + "/" : ""}${a.name}`); if (tag.name === "line" && current) { line(a.nr, count(a.ci) > 0 ? 1 : 0); current.branches.covered += count(a.cb); current.branches.total += count(a.cb) + count(a.mb); } }
      else { if (tag.name === "file") current = file(a.name); if (tag.name === "line" && current && a.type === "stmt") line(a.num, a.count); if (tag.name === "line" && current && a.type === "cond") { const yes = count(a.truecount || 0), no = count(a.falsecount || 0); current.branches.total += 2; current.branches.covered += Number(yes > 0) + Number(no > 0); } }
    }); parser.on("closetag", tag => { if (["sourcefile", "file"].includes(tag.name)) current = undefined; depth--; }); parser.write(xml).close();
    if (root !== (format === "jacoco" ? "report" : "coverage")) throw new Error("Unexpected coverage XML root.");
  }
  const result = [...files.values()].map(file => ({ ...file, lines: file.lines.sort((a, b) => a.line - b.line) })); const total = result.reduce((n, file) => n + file.lines.length, 0), covered = result.reduce((n, file) => n + file.lines.filter(line => line.hits > 0).length, 0); if (!total) throw new Error("The report contains no measured source lines.");
  return { schemaVersion: 1, format, files: result, totalLines: total, coveredLines: covered, linePercent: covered / total * 100, branches: result.reduce((sum, file) => ({ covered: sum.covered + file.branches.covered, total: sum.total + file.branches.total }), { covered: 0, total: 0 }), note: "Source measurements are imported engine evidence. Explicit mappings associate measured files/lines with cases and requirements; they do not prove which test executed each line." };
}

export function parseMutationReport(format: "stryker" | "pest", raw: unknown, minimumScore = 80) {
  bounded(raw); const report = object(typeof raw === "string" ? JSON.parse(raw) : raw); const mutants: Array<{ id: string; file: string; line?: number; mutator: string; status: string; killedBy: string[] }> = [];
  const statuses = new Set(["Killed", "Survived", "NoCoverage", "Timeout", "CompileError", "RuntimeError", "Ignored", "Pending"]);
  const add = (raw: unknown, filename: string) => { const m = object(raw); const status = String(m.status); if (mutants.some(existing => existing.file === filename && existing.id === String(m.id))) throw new Error("Duplicate mutant identity in a source file."); if (!statuses.has(status) || !m.id || mutants.length >= 20000) throw new Error("Unsupported or oversized mutation report."); const location = object(object(m.location).start); mutants.push({ id: String(m.id).slice(0, 200), file: path(filename), ...(location.line ? { line: count(location.line) } : {}), mutator: String(m.mutatorName || m.mutator || "unknown").slice(0, 150), status, killedBy: Array.isArray(m.killedBy) ? m.killedBy.slice(0, 100).map(v => String(v).slice(0, 200)) : [] }); };
  // Pest's supported exchange is its mutation-testing-elements JSON reporter/adapter, not terminal score scraping.
  if (!/^[12](?:\.\d+){0,2}$/.test(String(report.schemaVersion))) throw new Error("Use a mutation-testing-elements v1/v2 JSON report from Stryker or the configured Pest adapter.");
  for (const [filename, source] of Object.entries(object(report.files))) { const list = object(source).mutants; if (!Array.isArray(list)) throw new Error("A mutation file must contain mutants."); for (const m of list) add(m, filename); }
  if (!mutants.length) throw new Error("A mutation report without executed mutants cannot pass.");
  const counts = Object.fromEntries([...statuses].map(status => [status, mutants.filter(m => m.status === status).length])); const detected = counts.Killed + counts.Timeout, valid = detected + counts.Survived + counts.NoCoverage, score = valid ? detected / valid * 100 : 0; const incomplete = counts.Pending > 0 || counts.RuntimeError > 0;
  return { schemaVersion: 1, format, mutants, counts, score, minimumScore, gate: gate(valid > 0 && !incomplete && score >= minimumScore, ...(valid === 0 ? ["No valid measured mutants."] : []), ...(incomplete ? ["Pending/runtime-error mutants require review."] : []), ...(score < minimumScore ? ["Mutation score is below the required threshold."] : [])) };
}

function zapInstance(value: unknown, origin?: string): boolean {
  const { uri } = object(value);
  if (typeof uri !== "string" || !/^https?:\/\//i.test(uri)) return false;
  try {
    const url = new URL(uri);
    return origin === undefined || url.origin === origin;
  } catch {
    return false;
  }
}

export function parseZapReport(raw: unknown, maximumRisk = 1, expectedOrigin?: string) {
  bounded(raw);
  const report = object(typeof raw === "string" ? JSON.parse(raw) : raw);
  if (!Array.isArray(report.site) || !report.site.length || report.site.length > 100) {
    throw new Error("Use a complete ZAP JSON report with measured sites.");
  }
  const alerts: Array<{ id: string; name: string; risk: number; confidence: string; count: number }> = [];
  for (const rawSite of report.site) {
    const site = object(rawSite);
    if (!Array.isArray(site.alerts)) throw new Error("ZAP site is missing its alerts array.");
    for (const rawAlert of site.alerts) {
      if (alerts.length >= 10000) throw new Error("Too many security alerts.");
      const alert = object(rawAlert);
      const code = alert.riskcode;
      if (!(typeof code === "string" && /^[0-3]$/.test(code)) &&
          !(typeof code === "number" && Number.isInteger(code) && code >= 0 && code <= 3)) {
        throw new Error("Invalid ZAP risk code.");
      }
      const id = alert.pluginid ?? alert.alertRef;
      const name = alert.name ?? alert.alert;
      if (!((typeof id === "string" && /^[0-9]+(?:-[0-9]+)?$/.test(id) && id.length <= 100) ||
            (typeof id === "number" && Number.isSafeInteger(id) && id >= 0)) ||
          typeof name !== "string" || !name.trim()) {
        throw new Error("ZAP alert is missing its rule identity.");
      }
      if (!Array.isArray(alert.instances) || !alert.instances.length ||
          !alert.instances.every(instance => zapInstance(instance, expectedOrigin))) {
        throw new Error("ZAP alert has no verifiable instances for this report.");
      }
      alerts.push({ id: String(id), name: name.trim().slice(0, 300), risk: Number(code),
        confidence: String(alert.confidence || "").slice(0, 50), count: alert.instances.length });
    }
  }
  const failed = alerts.filter(alert => alert.risk > maximumRisk);
  return { schemaVersion: 1, engine: "zap", alerts, siteCount: report.site.length, maximumRisk,
    gate: gate(!failed.length, ...(failed.length ? [String(failed.length) + " findings exceed the accepted risk."] : [])),
    note: "Imported scanner evidence. Empty alerts alone cannot establish coverage. Payloads, URLs and captured credentials are omitted." };
}
