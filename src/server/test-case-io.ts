import { caseFormatOptions, type CaseFormat } from "../lib/case-formats";

/**
 * Test-case import/export format helpers.
 *
 * Decoupled from the Hono route file so the parsing/serialization rules
 * are easy to find and test. Two formats are parsed locally:
 *  - `testimprint-json`: native, lossless. Round-trips id/tags/steps cleanly.
 *  - `csv`: universal interchange. One row per (testCase, step).
 *
 * Framework files use the case definition service to preview and preserve suites.
 * TestRail and Qase use dedicated API routes. Remaining source types are
 * accepted by the validator but the parser raises a NotImplemented error
 * — the importer route returns a 501 with a friendly "use CSV in the
 * meantime" hint until those adapters are written.
 */

export type ParsedTestCase = {
  externalId?: string | null; // id from the source — used for "replace matching"
  title: string;
  description: string | null;
  status: string;
  priority: string;
  tags: string[];
  steps: Array<{ position: number; instruction: string; expectedResult: string | null }>;
};

export const VALID_STATUSES = ["draft", "active", "archived"] as const;
export const VALID_PRIORITIES = ["critical", "high", "medium", "low"] as const;

const DEFAULT_STATUS = "draft";
const DEFAULT_PRIORITY = "medium";

// ── Source type registry ──────────────────────────────────────────────────

export type SourceType =
  | CaseFormat
  | "testimprint-json"
  | "csv"
  | "qase"
  | "testrail"
  | "practitest"
  | "xray"
  | "testlodge"
  | "testcollab"
  | "testcaselab"
  | "testpad"
  | "alluretestops"
  | "allurereporter"
  | "qtest";

export const SUPPORTED_SOURCE_TYPES: ReadonlyArray<{
  id: SourceType;
  label: string;
  formats: string;
  status: "ready" | "stub";
}> = [
  { id: "testimprint-json", label: "TestImprint (native JSON)", formats: "JSON", status: "ready" },
  { id: "csv", label: "Generic CSV", formats: "CSV", status: "ready" },
  ...caseFormatOptions,
  { id: "qase", label: "Qase", formats: "API", status: "ready" },
  { id: "testrail", label: "TestRail", formats: "API", status: "ready" },
  { id: "practitest", label: "PractiTest", formats: "JSON | API", status: "stub" },
  { id: "xray", label: "Xray", formats: "JSON", status: "stub" },
  { id: "testlodge", label: "TestLodge", formats: "XML", status: "stub" },
  { id: "testcollab", label: "TestCollab", formats: "JSON", status: "stub" },
  { id: "testcaselab", label: "TestCaseLab", formats: "JSON", status: "stub" },
  { id: "testpad", label: "TestPad", formats: "JSON", status: "stub" },
  { id: "alluretestops", label: "AllureTestOps", formats: "JSON", status: "stub" },
  { id: "allurereporter", label: "AllureReporter", formats: "JSON", status: "stub" },
  { id: "qtest", label: "qTest", formats: "JSON | API", status: "stub" },
];

export class NotImplementedSourceError extends Error {
  constructor(sourceType: string) {
    super(
      `Importer for "${sourceType}" is coming soon. For now, export from your tool to CSV and use Source type "Generic CSV".`,
    );
    this.name = "NotImplementedSourceError";
  }
}

// ── JSON: native round-trip ───────────────────────────────────────────────

export function exportJson(
  cases: ExportInput[],
): {
  $schema: string;
  exportedAt: string;
  testCases: ExportInput[];
} {
  return {
    $schema: "testimprint/test-cases/v1",
    exportedAt: new Date().toISOString(),
    testCases: cases,
  };
}

export type ExportInput = {
  id: string;
  externalId: string | null;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  tags: string[];
  flowName: string | null;
  steps: Array<{ position: number; instruction: string; expectedResult: string | null }>;
};

export function parseTestImprintJson(raw: string): ParsedTestCase[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Accept either { testCases: [...] } envelope or a bare array.
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { testCases?: unknown }).testCases)
      ? (parsed as { testCases: unknown[] }).testCases
      : null;
  if (!list) {
    throw new Error('Expected a JSON array or an object with a "testCases" array.');
  }
  return list.map((row, i) => parseRow(row, i));
}

function parseRow(row: unknown, idx: number): ParsedTestCase {
  if (!row || typeof row !== "object") {
    throw new Error(`Row ${idx + 1}: expected an object`);
  }
  const r = row as Record<string, unknown>;
  const title = typeof r.title === "string" ? r.title.trim() : "";
  if (!title) throw new Error(`Row ${idx + 1}: title is required`);

  const description = typeof r.description === "string" ? r.description.trim() || null : null;
  const status = VALID_STATUSES.includes(r.status as never)
    ? (r.status as string)
    : DEFAULT_STATUS;
  const priority = VALID_PRIORITIES.includes(r.priority as never)
    ? (r.priority as string)
    : DEFAULT_PRIORITY;

  let tags: string[] = [];
  if (Array.isArray(r.tags)) {
    tags = r.tags.filter((t): t is string => typeof t === "string" && t.length > 0);
  }

  const steps: ParsedTestCase["steps"] = [];
  if (Array.isArray(r.steps)) {
    r.steps.forEach((s, j) => {
      if (!s || typeof s !== "object") return;
      const sr = s as Record<string, unknown>;
      const instruction = typeof sr.instruction === "string" ? sr.instruction.trim() : "";
      if (!instruction) return;
      steps.push({
        position: typeof sr.position === "number" ? sr.position : j,
        instruction,
        expectedResult:
          typeof sr.expectedResult === "string" ? sr.expectedResult.trim() || null : null,
      });
    });
  }

  // Prefer an explicit `externalId` over the row's id, since the row id
  // may be a TestImprint cuid from a previous export. Fall back to id only
  // for hand-authored payloads that didn't include externalId.
  const externalId =
    typeof r.externalId === "string" && r.externalId
      ? r.externalId
      : typeof r.id === "string"
        ? r.id
        : null;

  return {
    externalId,
    title,
    description,
    status,
    priority,
    tags,
    steps,
  };
}

// ── CSV ───────────────────────────────────────────────────────────────────
//
// One row per (testCase, step). For test cases without steps, a single row
// is emitted with empty step columns. The first row is a header.
//
// Columns:
//   id, title, description, status, priority, tags, flow_name,
//   step_position, step_instruction, step_expected_result
//
// Tags are pipe-joined ("smoke|critical") because commas inside a CSV cell
// require quoting and pipes are visually unambiguous; the parser accepts
// either.

const CSV_HEADER = [
  "id",
  "title",
  "description",
  "status",
  "priority",
  "tags",
  "flow_name",
  "step_position",
  "step_instruction",
  "step_expected_result",
] as const;

export function exportCsv(cases: ExportInput[]): string {
  const lines: string[] = [CSV_HEADER.join(",")];
  for (const tc of cases) {
    const tagStr = tc.tags.join("|");
    const baseCols = [
      tc.id,
      tc.title,
      tc.description ?? "",
      tc.status,
      tc.priority,
      tagStr,
      tc.flowName ?? "",
    ];
    if (tc.steps.length === 0) {
      lines.push([...baseCols, "", "", ""].map(csvEscape).join(","));
      continue;
    }
    for (const step of tc.steps) {
      lines.push(
        [
          ...baseCols,
          String(step.position),
          step.instruction,
          step.expectedResult ?? "",
        ]
          .map(csvEscape)
          .join(","),
      );
    }
  }
  return lines.join("\r\n") + "\r\n";
}

function csvEscape(v: string): string {
  if (v == null) return "";
  const needs = /[",\r\n]/.test(v);
  if (!needs) return v;
  return `"${v.replace(/"/g, '""')}"`;
}

/**
 * RFC-4180-ish CSV parser. Handles quoted fields, escaped quotes (""),
 * and CRLF / LF / CR line endings. Trades correctness on exotic edge
 * cases (e.g. multi-byte BOMs in unusual places) for being self-contained.
 */
export function parseCsv(raw: string): string[][] {
  // Strip optional UTF-8 BOM.
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  let inQuotes = false;
  while (i < raw.length) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch === '"') {
        if (raw[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
        i += 1;
      } else if (ch === ",") {
        row.push(field);
        field = "";
        i += 1;
      } else if (ch === "\r" || ch === "\n") {
        row.push(field);
        field = "";
        rows.push(row);
        row = [];
        // Consume CRLF as one line break.
        if (ch === "\r" && raw[i + 1] === "\n") i += 2;
        else i += 1;
      } else {
        field += ch;
        i += 1;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.length > 0));
}

export function parseGenericCsv(raw: string): ParsedTestCase[] {
  const rows = parseCsv(raw);
  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const idx = (name: string) => headers.indexOf(name);
  const titleCol = idx("title");
  if (titleCol < 0) {
    throw new Error('CSV is missing required "title" column.');
  }

  // Group rows by (id || title). Both supported so an exporter that
  // doesn't include ids still groups correctly.
  const grouped = new Map<string, { meta: Record<string, string>; steps: ParsedTestCase["steps"] }>();
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const get = (col: string): string => {
      const i = idx(col);
      return i >= 0 ? (row[i] ?? "").trim() : "";
    };
    const title = get("title");
    if (!title) continue;
    const id = get("id") || title;
    const existing = grouped.get(id);
    const stepInstruction = get("step_instruction");
    const step = stepInstruction
      ? {
          position: Number.parseInt(get("step_position") || "0", 10) || 0,
          instruction: stepInstruction,
          expectedResult: get("step_expected_result") || null,
        }
      : null;

    if (existing) {
      if (step) existing.steps.push(step);
    } else {
      grouped.set(id, {
        meta: {
          id: get("id"),
          title,
          description: get("description"),
          status: get("status"),
          priority: get("priority"),
          tags: get("tags"),
        },
        steps: step ? [step] : [],
      });
    }
  }

  const result: ParsedTestCase[] = [];
  for (const [, group] of grouped) {
    const status = VALID_STATUSES.includes(group.meta.status as never)
      ? group.meta.status
      : DEFAULT_STATUS;
    const priority = VALID_PRIORITIES.includes(group.meta.priority as never)
      ? group.meta.priority
      : DEFAULT_PRIORITY;
    // Tags: accept pipe- or comma-separated.
    const tags = group.meta.tags
      ? group.meta.tags.split(/[|,]/).map((t) => t.trim()).filter(Boolean)
      : [];
    result.push({
      externalId: group.meta.id || null,
      title: group.meta.title,
      description: group.meta.description || null,
      status,
      priority,
      tags,
      steps: group.steps.sort((a, b) => a.position - b.position),
    });
  }
  return result;
}

// ── Dispatcher ────────────────────────────────────────────────────────────

export function parseImport(sourceType: SourceType, raw: string): ParsedTestCase[] {
  switch (sourceType) {
    case "testimprint-json":
      return parseTestImprintJson(raw);
    case "csv":
      return parseGenericCsv(raw);
    default:
      throw new NotImplementedSourceError(sourceType);
  }
}
