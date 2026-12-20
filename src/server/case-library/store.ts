import type { LabRecord, Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import type { CaseField, Filter, Health, Library, LibraryCase, ReviewState, SharedStep } from "../../lib/case-library";
import { definitionHash } from "../definitions";

export type Tx = Prisma.TransactionClient;
export const kinds = {
  card: "case-library.card", view: "case-library.view",
  shared: "case-library.shared", field: "case-library.field",
};
export type Card = {
  assigneeId: string | null;
  fields: Record<string, string>;
  review?: ReviewState & { signature: string };
};
export function reject(message: string, status: 400 | 403 | 404 | 409 = 400): never {
  throw new HTTPException(status, { message });
}
export const conflict = () => reject("The selection changed. Refresh the library before applying changes.", 409);

// Hook names and polling assertions often appear as literal instructions in imported reports.
function automationNoise(steps: { instruction: string }[]) {
  const assertions = new Set<string>();
  for (const { instruction } of steps) {
    const text = instruction.trim();
    if (/^(?:(?:before|after)(?:Each|All)? hooks?\b|expect ["'“]poll\b|expect\.poll\()/i.test(text)) return true;
    if (!/^(?:expect(?:\s+["'“]|\.|\()|assert(?:ion)?\s+["'“])/i.test(text)) continue;
    if (assertions.has(text)) return true;
    assertions.add(text);
  }
  return false;
}

export function sharedStep(record: LabRecord): SharedStep {
  const { id, name, version } = record;
  return { id, name, version, ...JSON.parse(record.data) };
}

export async function getFields(tx: Tx, workspaceId: string): Promise<CaseField[]> {
  const records = await tx.labRecord.findMany({ where: { workspaceId, kind: kinds.field }, orderBy: { id: "asc" } });
  return records.map(({ id, name, version, data }) => ({ id, name, version, ...JSON.parse(data) }));
}

export async function loadCases(tx: Tx, workspaceId: string, fields: CaseField[], ids?: string[], projectId?: string | null) {
  const rows = await tx.testCase.findMany({
    where: { workspaceId, projectId, ...(ids ? { id: { in: ids } } : {}) },
    include: {
      steps: { select: { id: true, position: true, instruction: true, expectedResult: true }, orderBy: [{ position: "asc" }, { id: "asc" }] },
      flow: { select: { name: true, updatedAt: true } },
      results: { take: 1, orderBy: { createdAt: "desc" }, select: { status: true, createdAt: true } },
    }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
  });
  const records = await tx.labRecord.findMany({ where: { workspaceId, kind: kinds.card, ...(ids ? { parentId: { in: ids } } : {}) } });
  const meta = new Map(records.map(record => [record.parentId, record]));
  return rows.map(row => {
    const { results, steps, userId: _userId, workspaceId: _workspaceId, ...item } = row;
    const record = meta.get(row.id);
    const card: Card = record ? JSON.parse(record.data) : { assigneeId: null, fields: {} };
    const values = Object.fromEntries(fields.map(field => [field.id, card.fields[field.id] ?? ""]));
    const health: Health[] = [];
    if ((!steps.length && !row.flowId) || steps.some(s => !s.instruction.trim())) health.push("incomplete");
    if (steps.some(s => !s.expectedResult?.trim())) health.push("missing");
    if (row.updatedAt.getTime() < Date.now() - 180 * 86_400_000) health.push("stale");
    if (automationNoise(steps)) health.push("automation");
    if (fields.some(field => field.required && !values[field.id])) health.push("required");

    // Do not couple approval to results or the display-only nesting of Qase rows.
    // Re-read the definition at every transition so edits from other routes also invalidate it.
    const signature = definitionHash({
      ...item, updatedAt: item.updatedAt.toISOString(), flowVersion: row.flow?.updatedAt.toISOString(),
      steps, values, schema: fields.map(f => [f.id, f.version]),
    });
    const review = card.review?.signature === signature ? card.review : undefined;
    if (card.review && card.review.stage !== "draft" && !review) health.push("changed");
    const summary: LibraryCase = {
      ...item, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
      _count: { steps: steps.length }, latestResult: results[0] ? { ...results[0], createdAt: results[0].createdAt.toISOString() } : null,
      assigneeId: card.assigneeId, fields: values, health, review: review ?? { stage: "draft" },
      revision: definitionHash([signature, record?.version ?? 0]),
    };
    return { summary, card, record, steps, signature };
  });
}

export type Loaded = Awaited<ReturnType<typeof loadCases>>[number];
export async function selection(tx: Tx, workspaceId: string, selection: { id: string; revision: string }[], fields: CaseField[]) {
  const pins = new Map(selection.map(item => [item.id, item.revision]));
  if (pins.size !== selection.length) reject("Select each case only once.");
  const cases = await loadCases(tx, workspaceId, fields, [...pins.keys()]);
  if (cases.length !== pins.size) reject("A selected case is unavailable.", 404);
  if (cases.some(({ summary }) => pins.get(summary.id) !== summary.revision)) conflict();
  return cases;
}

export async function storeCard(tx: Tx, workspaceId: string, userId: string, item: Loaded, card: Card) {
  const data = JSON.stringify(card);
  if (item.record) {
    const changed = await tx.labRecord.updateMany({
      where: { id: item.record.id, workspaceId, kind: kinds.card, version: item.record.version },
      data: { data, version: { increment: 1 } },
    });
    if (!changed.count) conflict();
    return item.record.id;
  }
  const id = "case-card-" + definitionHash([workspaceId, item.summary.id]);
  await tx.labRecord.create({ data: {
    id, parentId: item.summary.id, workspaceId, createdById: userId, kind: kinds.card,
    name: "Case metadata", data,
  } });
  return id;
}

export async function library(tx: Tx, workspaceId: string, userId: string, projectId?: string | null): Promise<Library> {
  const fields = await getFields(tx, workspaceId);
  const cases = await loadCases(tx, workspaceId, fields, undefined, projectId);
  const folders = await tx.suite.findMany({
    where: { workspaceId }, select: { id: true, name: true, parentId: true }, orderBy: { name: "asc" },
  });
  const members = await tx.workspaceMember.findMany({
    where: { workspaceId }, select: { user: { select: { id: true, name: true, email: true } } },
  });
  const saved = await tx.labRecord.findMany({
    where: { workspaceId, kind: kinds.view, OR: [{ createdById: userId }, { status: "shared" }] }, orderBy: { name: "asc" },
  });
  const shared = await tx.labRecord.findMany({ where: { workspaceId, kind: kinds.shared }, orderBy: { name: "asc" } });
  const stepIds = new Set(cases.flatMap(row => row.steps.map(s => s.id)));
  return {
    cases: cases.map(row => row.summary), fields, folders,
    members: members.map(({ user }) => ({ id: user.id, name: user.name || user.email })),
    views: saved.map(v => ({ id: v.id, name: v.name, filter: JSON.parse(v.data) as Filter, shared: v.status === "shared", mine: v.createdById === userId })),
    shared: shared.map(record => {
      const item = sharedStep(record);
      return { ...item, links: item.links.filter(link => stepIds.has(link.stepId)) };
    }),
  };
}
