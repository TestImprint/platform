import { z } from "zod";
import type { ParsedTestCase } from "../test-case-io";

const MAX_BYTES = 4 * 1024 * 1024;
const TOO_LARGE = "The Qase response exceeded the size limit.";
const INVALID = "Qase returned an invalid response.";

export class QaseError extends Error {
  // An unconfirmed POST may already have created a result. Never retry it automatically.
  constructor(message: string, public readonly definite = false, public readonly stopBatch = false, public readonly httpStatus?: number) {
    super(message);
    this.name = "QaseError";
  }
}

const id = z.number().int().positive().max(2_147_483_647);
const count = z.number().int().nonnegative();
const text = z.string().trim().transform((value) => value.replace(/\r\n?/g, "\n"));
const title = text.pipe(z.string().min(1));
const envelope = z.object({ status: z.boolean(), result: z.unknown().optional() });
const project = z.object({ code: z.string(), title });
const receipt = z.object({ case_id: id.optional(), hash: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/) });
const page = z.object({ total: count, filtered: count.nullish(), entities: z.array(z.unknown()).max(100) });
const tag = z.union([text, z.object({ title: text }).transform((item) => item.title)]);
const step = z.object({
  action: text.nullish(), value: z.unknown().optional(), data: text.nullish(), expected_result: text.nullish(),
  position: z.number().int().nullish(), steps: z.array(z.unknown()).nullish(),
});
const testCase = z.object({
  id, title, description: text.nullish(), preconditions: text.nullish(), postconditions: text.nullish(),
  priority: count.nullish(), status: count.nullish(),
  tags: z.array(tag).nullish(), steps: z.array(z.unknown()).nullish(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new QaseError(INVALID);
  return result.data;
}

export type QaseStep = ParsedTestCase["steps"][number] & { qaseDepth: number };
export type QaseCase = Omit<ParsedTestCase, "steps"> & { steps: QaseStep[] };

export function normalizeQaseSteps(raw: unknown[]): QaseStep[] {
  const steps: QaseStep[] = [];
  function visit(items: unknown[], depth: number, qaseDepth: number) {
    if (depth > 20 || items.length > 1_000) throw new QaseError(TOO_LARGE);
    const siblings = items.map((item) => parse(step, item));
    // Position is deprecated in v1. Preserve array order unless every sibling has a position.
    if (siblings.every((s) => s.position != null)) siblings.sort((a, b) => a.position! - b.position!);
    for (const item of siblings) {
      // Gherkin steps can carry the instruction in value at any nesting level.
      const action = item.action || (typeof item.value === "string" ? parse(text, item.value) : "");
      const instruction = [action, item.data && `Data: ${item.data}`].filter(Boolean).join("\n");
      const visible = !!(instruction || item.expected_result);
      if (visible) {
        if (steps.length >= 1_000) throw new QaseError(TOO_LARGE);
        steps.push({ position: steps.length, qaseDepth, instruction: instruction || "Verify the expected result", expectedResult: item.expected_result || null });
      }
      // A blank container is skipped in the flat definition. Its children
      // must not appear to belong to an unrelated preceding step.
      if (item.steps?.length) visit(item.steps, depth + 1, visible ? qaseDepth + 1 : qaseDepth);
    }
  }
  visit(raw, 0, 0);
  return steps;
}

function normalizeCase(code: string, raw: unknown): { id: number; data: QaseCase; complete: boolean } {
  const item = parse(testCase, raw);
  const description = [
    item.description,
    item.preconditions && `Preconditions: ${item.preconditions}`,
    item.postconditions && `Postconditions: ${item.postconditions}`,
  ].filter(Boolean).join("\n\n");
  return {
    id: item.id,
    // A listing can omit details that the single-case endpoint includes. Do
    // not replace saved content with the defaults used for a preview.
    complete: item.steps != null && item.tags != null && item.description !== undefined &&
      item.preconditions !== undefined && item.postconditions !== undefined &&
      item.priority !== undefined && item.status !== undefined,
    data: {
      externalId: `qase:${code}:${item.id}`,
      title: item.title.slice(0, 200),
      description: description || null,
      // Qase default system fields. Fall back for unset or workspace-specific values.
      priority: item.priority === 1 ? "high" : item.priority === 3 ? "low" : "medium",
      status: item.status === 1 ? "draft" : item.status === 2 ? "archived" : "active",
      tags: [...new Set(item.tags?.filter(Boolean))],
      steps: normalizeQaseSteps(item.steps ?? []),
    },
  };
}

async function readResult(response: Response, token: string): Promise<unknown> {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    const status = response.status;
    const definite = status >= 400 && status < 500 && ![408, 409, 499].includes(status);
    if (status === 429) throw new QaseError("Qase rate limit reached. Try again later.", true, true, status);
    if (status === 401 || status === 403) throw new QaseError("Qase denied access. Check the token and project permissions.", true, true, status);
    if (definite) throw new QaseError(`Qase rejected the request (HTTP ${status}). Check the token, permissions and selected project or run.`, true, false, status);
    throw new QaseError("Qase did not confirm the request.", false, false, status);
  }
  if (Number(response.headers.get("content-length")) > MAX_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw new QaseError(TOO_LARGE);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new QaseError(INVALID);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        void reader.cancel().catch(() => {});
        throw new QaseError(TOO_LARGE);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  let raw: unknown;
  let echoedToken = false;
  try {
    // Inspect decoded values, including escaped strings, before saving any remote text.
    raw = JSON.parse(Buffer.concat(chunks).toString("utf8"), (_key, value: unknown) => {
      if (typeof value === "string" && (value === token || (token.length >= 8 && value.includes(token)))) {
        echoedToken = true;
      }
      return value;
    });
  } catch { throw new QaseError(INVALID); }
  const data = parse(envelope, raw);
  if (!data.status) throw new QaseError("Qase rejected the request. Check the project and permissions.", true);
  if (echoedToken) throw new QaseError(INVALID);
  return data.result;
}

function checkId(value: number) {
  if (!id.safeParse(value).success) throw new QaseError("Qase IDs must be positive 32-bit integers.", true);
}

export function qaseTransport(code: string, token: string, transport: typeof fetch = fetch) {
  if (typeof code !== "string" || !/^[a-zA-Z]{2,10}$/.test(code.trim())) {
    throw new QaseError("Use a Qase project code with 2 to 10 letters.", true);
  }
  if (typeof token !== "string" || !/^[!-~]{1,2048}$/.test(token)) throw new QaseError("Provide a valid Qase API token.", true);
  code = code.trim().toUpperCase();

  async function request(path: string, write?: { method: "POST" | "PATCH"; body: Record<string, unknown> }) {
    try {
      const response = await transport(`https://api.qase.io/v1/${path}`, {
        method: write?.method ?? "GET", redirect: "error", signal: AbortSignal.timeout(12_000),
        headers: { Token: token, Accept: "application/json", ...(write && { "Content-Type": "application/json" }) },
        body: write && JSON.stringify(write.body),
      });
      return await readResult(response, token);
    } catch (error) {
      if (error instanceof QaseError) throw error;
      throw new QaseError("Qase did not confirm the request. Check the connection.");
    }
  }

  return { code, request };
}

export function qaseClient(projectCode: string, token: string, transport: typeof fetch = fetch) {
  const { code, request } = qaseTransport(projectCode, token, transport);
  async function listImportCases({ offset, limit, search }: { offset: number; limit: number; search?: string }) {
    if (!Number.isInteger(offset) || offset < 0 || offset > 100_000 ||
        !Number.isInteger(limit) || limit < 1 || limit > 100 ||
        (search !== undefined && (typeof search !== "string" || search.length > 200))) {
      throw new QaseError("Invalid Qase search or page range.", true);
    }
    const query = new URLSearchParams({ offset: String(offset), limit: String(limit) });
    if (search?.trim()) query.set("search", search.trim());
    const result = parse(page, await request(`case/${code}?${query}`));
    if (result.entities.length > limit) throw new QaseError(INVALID);
    const cases = result.entities.map((item) => normalizeCase(code, item));
    return { total: result.filtered ?? result.total, cases };
  }

  return {
    async verify() {
      const result = parse(project, await request(`project/${code}`));
      if (result.code.toUpperCase() !== code) throw new QaseError(INVALID);
      return { code, title: result.title };
    },
    listImportCases,
    async listCases(options: Parameters<typeof listImportCases>[0]) {
      const { total, cases } = await listImportCases(options);
      return { total, cases: cases.map(({ id, data }) => ({ id, data })) };
    },
    async getCase(caseId: number) {
      checkId(caseId);
      const result = normalizeCase(code, await request(`case/${code}/${caseId}`));
      if (result.id !== caseId) throw new QaseError(INVALID);
      return result.data;
    },
    async publishResult(runId: number, caseId: number, status: "passed" | "failed") {
      checkId(runId);
      checkId(caseId);
      if (status !== "passed" && status !== "failed") throw new QaseError("Invalid Qase result status.", true);
      const result = parse(receipt, await request(`result/${code}/${runId}`, { method: "POST", body: { case_id: caseId, status } }));
      if (result.case_id !== undefined && result.case_id !== caseId) throw new QaseError(INVALID);
      return { hash: result.hash };
    },
  };
}
