import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { tagsOf, type SharedStep } from "../../lib/case-library";
import type { WorkspacePermission } from "../../lib/permissions";
import { captureTestCaseRevision } from "../definitions";
import { conflict, getFields, kinds, loadCases, reject, selection, sharedStep, storeCard, type Tx } from "./store";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,150}$/);
const name = z.string().trim().min(1).max(100);
const version = z.number().int().positive();
const record = { id, version };
const pin = z.strictObject({ id, revision: z.string().length(64) });
const cases = z.array(pin).min(1).max(1000);
const sharedText = {
  name, instruction: z.string().trim().min(1).max(5000),
  expectedResult: z.string().trim().max(5000).nullable(),
};
const tags = z.array(z.string().trim().min(1).max(80)).max(50);
const patch = z.strictObject({
  status: z.enum(["draft", "active", "archived"]).optional(),
  priority: z.enum(["low", "medium", "high", "critical"]).optional(),
  automationStatus: z.enum(["Not automated", "To be automated", "Automated"]).optional(),
  addTags: tags.optional(), removeTags: tags.optional(), suiteId: id.nullable().optional(),
  assigneeId: id.nullable().optional(), fields: z.record(id, z.string().trim().max(500)).optional(),
});
export const action = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("edit"), cases, patch }),
  z.strictObject({ op: z.literal("review"), target: pin, move: z.enum(["submit", "return", "approve", "publish"]), note: z.string().trim().max(500).optional() }),
  z.strictObject({ op: z.literal("createField"), name, options: z.array(name).max(50), required: z.boolean() }),
  z.strictObject({ op: z.literal("setRequired"), ...record, required: z.boolean() }),
  z.strictObject({ op: z.literal("newShared"), ...sharedText }),
  z.strictObject({ op: z.literal("editShared"), ...record, ...sharedText }),
  z.strictObject({ op: z.literal("attach"), ...record, cases }),
  z.strictObject({ op: z.literal("detach"), ...record, caseId: id }),
  z.strictObject({ op: z.literal("removeShared"), ...record }),
]);
type Action = z.infer<typeof action>;

async function beforeAndAfter(tx: Tx, workspaceId: string, userId: string, caseId: string, change: () => Promise<unknown>) {
  await captureTestCaseRevision(tx, workspaceId, caseId, userId);
  await change();
  await captureTestCaseRevision(tx, workspaceId, caseId, userId);
}

async function edit(tx: Tx, workspaceId: string, userId: string, input: Extract<Action, { op: "edit" }>) {
  const fields = await getFields(tx, workspaceId);
  const { assigneeId, suiteId, addTags, removeTags, fields: values, ...properties } = input.patch;
  if (!Object.keys(input.patch).length) reject("Choose a change to apply.");
  if (assigneeId && !await tx.workspaceMember.count({ where: { workspaceId, userId: assigneeId } })) reject("Choose a workspace member.");
  if (suiteId && !await tx.suite.count({ where: { workspaceId, id: suiteId } })) reject("Choose a suite in this workspace.");
  for (const [key, value] of Object.entries(values ?? {})) {
    const field = fields.find(item => item.id === key);
    if (!field) reject("Unknown custom field.");
    if (!value && field.required) reject(field.name + " is required.");
    if (value && field.options.length && !field.options.includes(value)) reject("Invalid choice for " + field.name + ".");
  }
  const items = await selection(tx, workspaceId, input.cases, fields);
  for (const item of items) {
    const { summary, card } = item;
    const data: Prisma.TestCaseUncheckedUpdateInput = {};
    for (const key of ["priority", "status", "automationStatus"] as const) {
      if (properties[key] !== undefined && properties[key] !== summary[key]) data[key] = properties[key];
    }
    if (suiteId !== undefined && suiteId !== summary.suiteId) data.suiteId = suiteId;
    if (addTags || removeTags) {
      const next = new Set([...tagsOf(summary.tags), ...(addTags ?? [])]);
      for (const tag of removeTags ?? []) next.delete(tag);
      if (next.size > 100) reject("A case would have more than 100 tags.");
      const updated = JSON.stringify([...next]);
      if (updated !== summary.tags) data.tags = updated;
    }
    if (Object.keys(data).length) {
      await beforeAndAfter(tx, workspaceId, userId, summary.id, () =>
        tx.testCase.update({ where: { workspaceId, id: summary.id }, data }));
    }
    if (assigneeId !== undefined || values) {
      const next = { ...card, fields: { ...card.fields, ...values } };
      if (assigneeId !== undefined) next.assigneeId = assigneeId;
      await storeCard(tx, workspaceId, userId, item, next);
    }
  }
  return { changed: items.length };
}

async function review(tx: Tx, workspaceId: string, userId: string, input: Extract<Action, { op: "review" }>, permissions: readonly WorkspacePermission[]) {
  const fields = await getFields(tx, workspaceId);
  const [item] = await selection(tx, workspaceId, [input.target], fields);
  const { summary, card, signature } = item;
  const { move, note } = input;
  const previous = summary.review;
  if (move !== "return" && summary.health.includes("required")) reject("Complete the required fields first.");
  if (move !== "return" && summary.health.includes("incomplete")) reject("Complete the instructions or link an automated flow first.");
  if ((move === "approve" || move === "publish") && !permissions.includes("quality:manage")) reject("Manage quality permission is required.", 403);
  if (move === "submit" && previous.stage === "draft") {
    card.review = { stage: "review", submittedBy: userId, signature, note };
  } else if (move === "return" && previous.stage !== "draft") {
    card.review = { stage: "draft", signature, note };
  } else if (move === "approve" && previous.stage === "review") {
    if (previous.submittedBy === userId) reject("A different reviewer must approve this version.", 403);
    card.review = { ...previous, stage: "approved", approvedBy: userId, signature, note };
  } else if (move === "publish" && previous.stage === "approved") {
    if (summary.status !== "active") {
      await beforeAndAfter(tx, workspaceId, userId, summary.id, () =>
        tx.testCase.update({ where: { workspaceId, id: summary.id }, data: { status: "active" } }));
    }
    const [active] = await loadCases(tx, workspaceId, fields, [summary.id]);
    card.review = { ...previous, stage: "published", signature: active.signature, note };
  } else reject("The review stage changed. Refresh and review this version.", 409);
  const recordId = await storeCard(tx, workspaceId, userId, item, card);
  await tx.labEvent.create({ data: {
    workspaceId, recordId, kind: "case-review." + move, authorId: userId, data: JSON.stringify(card.review),
  } });
  return { stage: card.review.stage };
}

async function shared(tx: Tx, workspaceId: string, userId: string, input: Extract<Action, { op: "editShared" | "attach" | "detach" | "removeShared" }>) {
  const current = await tx.labRecord.findFirst({ where: { id: input.id, workspaceId, kind: kinds.shared } });
  if (!current || current.version !== input.version) return conflict();
  const previous = sharedStep(current);
  // A step may have been deleted or replaced through the case editor or an import.
  const rows = await tx.testCaseStep.findMany({
    where: { testCase: { workspaceId }, id: { in: previous.links.map(link => link.stepId) } },
  });
  const actual = new Map(rows.map(row => [row.id, row]));
  let links = previous.links.filter(link => actual.get(link.stepId)?.testCaseId === link.caseId);
  const next: Pick<SharedStep, "instruction" | "expectedResult"> = { instruction: previous.instruction, expectedResult: previous.expectedResult };
  if (input.op === "detach") {
    links = links.filter(link => link.caseId !== input.caseId);
  } else if (input.op === "attach") {
    const items = await selection(tx, workspaceId, input.cases, await getFields(tx, workspaceId));
    const existing = new Set(links.map(link => link.caseId));
    for (const item of items) {
      const caseId = item.summary.id;
      if (existing.has(caseId)) continue;
      await beforeAndAfter(tx, workspaceId, userId, caseId, async () => {
        const step = await tx.testCaseStep.create({ data: {
          testCaseId: caseId, position: (item.steps.at(-1)?.position ?? -1) + 1, ...next,
        } });
        await tx.testCase.update({ where: { workspaceId, id: caseId }, data: { updatedAt: new Date() } });
        links.push({ caseId, stepId: step.id });
      });
    }
  } else if (input.op === "removeShared") {
    if (links.length) reject("Detach all cases before removing this step.", 409);
    await tx.labRecord.delete({ where: { id: current.id, workspaceId, version: current.version } });
    return { removed: true };
  } else {
    next.instruction = input.instruction;
    next.expectedResult = input.expectedResult || null;
    for (const { caseId, stepId } of links) {
      const row = actual.get(stepId);
      if (!row || row.instruction !== previous.instruction || row.expectedResult !== previous.expectedResult) {
        reject("A linked step was edited independently. Detach that case first. No changes were applied.", 409);
      }
      if (next.instruction !== previous.instruction || next.expectedResult !== previous.expectedResult) {
        await beforeAndAfter(tx, workspaceId, userId, caseId, async () => {
          await tx.testCaseStep.update({ where: { id: stepId, testCaseId: caseId }, data: next });
          await tx.testCase.update({ where: { workspaceId, id: caseId }, data: { updatedAt: new Date() } });
        });
      }
    }
  }
  await tx.labRecord.update({
    where: { id: current.id, workspaceId, version: current.version },
    data: { name: input.op === "editShared" ? input.name : current.name, data: JSON.stringify({ ...next, links }), version: { increment: 1 } },
  });
  return { linked: links.length };
}

export async function changeLibrary(tx: Tx, workspaceId: string, userId: string, input: Action, permissions: readonly WorkspacePermission[]) {
  switch (input.op) {
    case "edit": return edit(tx, workspaceId, userId, input);
    case "review": return review(tx, workspaceId, userId, input, permissions);
    case "newShared": {
      const data = { instruction: input.instruction, expectedResult: input.expectedResult || null, links: [] };
      return tx.labRecord.create({ data: { workspaceId, kind: kinds.shared, name: input.name, data: JSON.stringify(data), createdById: userId }, select: { id: true } });
    }
    case "createField":
    case "setRequired": {
      if (!permissions.includes("quality:manage")) reject("Manage quality permission is required.", 403);
      const fields = await getFields(tx, workspaceId);
      if (input.op === "setRequired") {
        const field = fields.find(f => f.id === input.id);
        if (!field || field.version !== input.version) return conflict();
        const data = JSON.stringify({ required: input.required, options: field.options });
        return tx.labRecord.update({ where: { id: field.id, workspaceId, version: field.version }, data: { data, version: { increment: 1 } }, select: { id: true } });
      }
      if (fields.length >= 50) reject("The workspace already has 50 custom fields.");
      if (fields.some(field => field.name.toLowerCase() === input.name.toLowerCase())) reject("That field already exists.");
      if (input.options.length && new Set(input.options).size !== input.options.length) reject("Use distinct choices.");
      return tx.labRecord.create({ data: {
        workspaceId, createdById: userId, kind: kinds.field, name: input.name,
        data: JSON.stringify({ required: input.required, options: input.options }),
      }, select: { id: true } });
    }
    default: return shared(tx, workspaceId, userId, input);
  }
}
