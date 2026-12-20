/**
 * TestRail import adapter.
 *
 * Talks to a customer's TestRail instance over the public REST API
 * (https://support.gurock.com/hc/en-us/articles/7077083596436). Auth is
 * HTTP Basic with the user's email + API key (which the user generates in
 * TestRail under "My Settings → API Keys"). The browser-side flow is:
 *
 *   1. POST /io/testrail/connect — server uses the creds to fetch
 *      /index.php?/api/v2/get_projects, returns the list back.
 *   2. POST /io/testrail/import — same creds + selected project (and
 *      optional suite). Server pages through cases, normalises them,
 *      writes TestImprint TestCase + TestCaseStep rows in a transaction.
 *
 * Credentials are NEVER stored. The user re-enters them per import. If
 * we later add scheduled / two-way sync, we'll add a proper integration
 * row with encrypted secret storage at that point — not before, because
 * one-shot import doesn't justify the extra surface.
 *
 * Caveats handled:
 *   - Cases use one of three step formats. We coalesce to the
 *     "separated" shape if present, otherwise split the legacy text blob.
 *   - Sections form a tree per (project, suite). We flatten section
 *     paths into the case title (e.g. "Login > Happy path > Sign in")
 *     so hierarchy isn't lost.
 *   - Priority is a 1-5 enum in TestRail. We map per their default
 *     (Low/Medium/High/Critical/Don't test).
 *
 * Caveats NOT handled (documented for users):
 *   - Custom fields beyond steps + refs.
 *   - Attachments. TestRail attachments are a separate API call per
 *     case; we'd OOM the server if we eagerly downloaded them.
 *   - Test Plans, Test Runs, Milestones — those are *execution* data,
 *     not test cases. Out of scope.
 */

import type { ParsedTestCase } from "../test-case-io";
import { getSafely } from "../outbound-http";

export type TestRailCreds = {
  url: string; // e.g. "https://acme.testrail.io" — scheme included, no trailing slash
  email: string;
  apiKey: string;
};

export type TestRailProject = {
  id: number;
  name: string;
  is_completed: boolean;
  // TR's project model — single-suite vs multi-suite. We surface this so
  // the UI can fetch suites only when the project actually has them.
  suite_mode: 1 | 2 | 3;
};

export type TestRailSuite = { id: number; name: string };

export type TestRailSection = { id: number; name: string; parent_id: number | null };

type TestRailStepSeparated = {
  content?: string;
  expected?: string;
  additional_info?: string;
};

type TestRailCase = {
  id: number;
  title: string;
  section_id: number | null;
  priority_id?: number | null;
  refs?: string | null;
  custom_steps?: string | null;
  custom_steps_separated?: TestRailStepSeparated[] | null;
  custom_preconds?: string | null;
  custom_expected?: string | null;
  // TR may include arbitrarily-named custom fields. We tolerate them.
  [key: string]: unknown;
};

// Default TestRail priorities. Customer instances can rename these but
// the IDs stay 1-5 in the default config — and that covers ~95% of users.
const PRIORITY_MAP: Record<number, string> = {
  1: "low",
  2: "medium",
  3: "high",
  4: "critical",
  5: "archived", // "Don't test" — closest mapping in our enum
};

function basicAuth(email: string, apiKey: string): string {
  const token = Buffer.from(`${email}:${apiKey}`).toString("base64");
  return `Basic ${token}`;
}

function normalizeBaseUrl(raw: string): string {
  let url = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  return url;
}

/**
 * Single GET against the TestRail v2 API. Their endpoints look like
 *   GET /index.php?/api/v2/get_projects
 * (the leading "/index.php?/api/v2/" is part of their URL scheme; it is
 * not a query string in the normal sense). We follow that exactly.
 *
 * 4xx responses surface a user-visible error. The caller decides whether
 * that becomes a 400 or a 401 to its own client.
 */
async function trGet<T>(creds: TestRailCreds, path: string): Promise<T> {
  const base = normalizeBaseUrl(creds.url);
  const url = `${base}/index.php?/api/v2/${path}`;
  const res = await getSafely(url, {
    timeoutMs: 10_000,
    responseLimit: 8 * 1024 * 1024,
    headers: {
      Authorization: basicAuth(creds.email, creds.apiKey),
      "Content-Type": "application/json",
      "User-Agent": "testimprint-testrail-import/1.0",
    },
  });
  if (!res.ok) {
    let detail = "";
    try {
      const body = JSON.parse(res.body) as { error?: unknown };
      detail = typeof body.error === "string" ? body.error : JSON.stringify(body);
    } catch {
      detail = res.body.slice(0, 200);
    }
    const err = new Error(
      res.status === 401 || res.status === 403
        ? `TestRail rejected the credentials (${res.status}). Double-check the URL, email and API key.`
        : `TestRail responded ${res.status}: ${detail || "(no body)"}`,
    );
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }
  return JSON.parse(res.body) as T;
}

/**
 * TestRail paginated list endpoints sometimes return a bare array, and
 * sometimes wrap in `{ offset, limit, size, _links, cases: [...] }`.
 * Newer instances always wrap; older ones don't. We accept both.
 */
function unwrapList<T>(payload: unknown, key: string): { items: T[]; nextOffset: number | null } {
  if (Array.isArray(payload)) return { items: payload as T[], nextOffset: null };
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    const items = (obj[key] as T[]) ?? [];
    const links = obj._links as { next?: string } | undefined;
    // The next link, when present, looks like "/api/v2/get_cases/123&offset=250"
    if (links?.next) {
      const m = links.next.match(/offset=(\d+)/);
      if (m) return { items, nextOffset: Number.parseInt(m[1], 10) };
    }
  }
  return { items: [], nextOffset: null };
}

// ── Public client surface ─────────────────────────────────────────────────

/** Validate creds + return the project list. Used by the connect step. */
export async function listProjects(creds: TestRailCreds): Promise<TestRailProject[]> {
  const payload = await trGet<unknown>(creds, "get_projects");
  return unwrapList<TestRailProject>(payload, "projects").items;
}

/**
 * Single-suite-mode TestRail projects don't expose `/get_suites` in a
 * useful way; multi-suite projects do. We always call it and tolerate
 * either shape. Used to populate the suite picker after a project is
 * selected.
 */
export async function listSuites(
  creds: TestRailCreds,
  projectId: number,
): Promise<TestRailSuite[]> {
  const payload = await trGet<unknown>(creds, `get_suites/${projectId}`);
  if (Array.isArray(payload)) return payload as TestRailSuite[];
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.suites)) return obj.suites as TestRailSuite[];
  }
  return [];
}

/** Section tree for a project/suite. Used to compose section path strings. */
export async function listSections(
  creds: TestRailCreds,
  projectId: number,
  suiteId?: number,
): Promise<TestRailSection[]> {
  let path = `get_sections/${projectId}`;
  if (suiteId) path += `&suite_id=${suiteId}`;
  const payload = await trGet<unknown>(creds, path);
  return unwrapList<TestRailSection>(payload, "sections").items;
}

/**
 * Page through every case in a project (and optional suite). TestRail caps
 * page size at 250 by default. We follow `_links.next` until exhausted,
 * with a hard ceiling so a misconfigured response can't loop forever.
 */
export async function listAllCases(
  creds: TestRailCreds,
  projectId: number,
  suiteId?: number,
): Promise<TestRailCase[]> {
  const cases: TestRailCase[] = [];
  let offset = 0;
  const HARD_CAP_REQUESTS = 50; // 50 * 250 = 12,500 cases. Plenty.
  for (let i = 0; i < HARD_CAP_REQUESTS; i++) {
    let path = `get_cases/${projectId}&offset=${offset}`;
    if (suiteId) path += `&suite_id=${suiteId}`;
    const payload = await trGet<unknown>(creds, path);
    const { items, nextOffset } = unwrapList<TestRailCase>(payload, "cases");
    cases.push(...items);
    if (nextOffset == null || items.length === 0) break;
    offset = nextOffset;
  }
  return cases;
}

// ── Mapping ───────────────────────────────────────────────────────────────

/**
 * Build a section-path lookup: section_id → "Parent > Child > Grandchild".
 * Lets us emit titles like "Auth > Login > User can log in" so the
 * TestRail folder structure isn't lost when we flatten into TestImprint.
 */
export function buildSectionPathMap(
  sections: TestRailSection[],
): Map<number, string> {
  const byId = new Map(sections.map((s) => [s.id, s]));
  const memo = new Map<number, string>();
  function pathOf(id: number): string {
    if (memo.has(id)) return memo.get(id)!;
    const sec = byId.get(id);
    if (!sec) return "";
    const parent = sec.parent_id ? pathOf(sec.parent_id) : "";
    const here = parent ? `${parent} > ${sec.name}` : sec.name;
    memo.set(id, here);
    return here;
  }
  for (const s of sections) pathOf(s.id);
  return memo;
}

/**
 * Coalesce TestRail's three step shapes into a uniform list. Order of
 * preference:
 *   1. custom_steps_separated (rich, per-step expected)
 *   2. custom_steps (single text blob — split on numbered/lettered lines)
 *   3. fall back to a single step combining custom_preconds + the case's
 *      generic expected_result, if any.
 */
export function normalizeSteps(c: TestRailCase): ParsedTestCase["steps"] {
  if (Array.isArray(c.custom_steps_separated) && c.custom_steps_separated.length > 0) {
    return c.custom_steps_separated.map((s, i) => ({
      position: i,
      instruction: cleanStepText(s.content) || cleanStepText(s.additional_info) || "(empty step)",
      expectedResult: cleanStepText(s.expected) || null,
    }));
  }
  if (typeof c.custom_steps === "string" && c.custom_steps.trim()) {
    const lines = splitStepBlob(c.custom_steps);
    if (lines.length > 0) {
      return lines.map((line, i) => ({
        position: i,
        instruction: line,
        expectedResult: i === 0 && typeof c.custom_expected === "string" ? cleanStepText(c.custom_expected) || null : null,
      }));
    }
  }
  // Last resort: use any preconditions + expected as a single step.
  if (typeof c.custom_preconds === "string" && c.custom_preconds.trim()) {
    return [
      {
        position: 0,
        instruction: cleanStepText(c.custom_preconds) || "(no instructions)",
        expectedResult: typeof c.custom_expected === "string" ? cleanStepText(c.custom_expected) || null : null,
      },
    ];
  }
  return [];
}

function cleanStepText(s: string | null | undefined): string {
  if (!s) return "";
  // TestRail's UI emits Markdown-ish content. We keep it as-is — TestImprint's
  // step view renders plain text and the markdown survives readably.
  return s.replace(/\r\n/g, "\n").trim();
}

/**
 * Split a "custom_steps" blob into individual steps. TestRail's text-mode
 * step format separates steps with blank lines or numbered prefixes. We
 * try blank-line splitting first, fall back to numbered-prefix detection.
 */
function splitStepBlob(blob: string): string[] {
  const text = blob.replace(/\r\n/g, "\n").trim();
  if (!text) return [];
  // Blank-line separation
  const byBlank = text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  if (byBlank.length > 1) return byBlank;
  // Numbered-prefix separation: "1. Foo\n2. Bar"
  const byNum = text.split(/\n(?=\d+[.)]\s)/g).map((s) => s.trim()).filter(Boolean);
  if (byNum.length > 1) return byNum;
  return [text];
}

/** Normalise a TestRail case → ParsedTestCase the importer can persist. */
export function caseToParsed(
  c: TestRailCase,
  sectionPaths: Map<number, string>,
): ParsedTestCase {
  const sectionPath = c.section_id ? sectionPaths.get(c.section_id) ?? "" : "";
  const titleWithPath = sectionPath
    ? `${sectionPath} > ${c.title}`
    : c.title;

  const priority =
    c.priority_id != null && PRIORITY_MAP[c.priority_id]
      ? PRIORITY_MAP[c.priority_id]
      : "medium";

  // Tags: TestRail doesn't have a first-class tags field. We synthesize
  // them from `refs` (linked tickets) which is the closest analogue.
  const tags: string[] = [];
  if (typeof c.refs === "string") {
    for (const t of c.refs.split(/[,;]\s*/)) {
      const trimmed = t.trim();
      if (trimmed) tags.push(trimmed);
    }
  }

  return {
    // Use a TestRail-prefixed external id so re-imports (with replaceMatching)
    // can find the same row even if the case title was edited on either side.
    externalId: `testrail:${c.id}`,
    title: titleWithPath.slice(0, 200),
    description: null,
    status: "active", // imported cases default to active — they came from a real source of truth
    priority,
    tags,
    steps: normalizeSteps(c),
  };
}
