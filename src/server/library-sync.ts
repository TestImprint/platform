import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import type { SyncAction, SyncCatalog, SyncInput, SyncItem, SyncPreview, SyncResult } from "../lib/sync";
import { prisma } from "./db";
import { captureTestCaseRevision } from "./definitions";
import { decryptSecret } from "./secret-crypto";
import { QaseError, type QaseStep } from "./integrations/qase";
import { qaseSyncClient } from "./integrations/qase-sync";
import { parseLocal, writeLocal } from "./integrations/local-sync";
import { restoreQaseNesting } from "./qase-nesting";
import { compareLibrary, digest, fingerprint, itemKey, selectChanges, validateTree } from "./library-diff";

type Scope = { workspaceId: string; source: SyncInput["source"]; project: string };
type Tx = Prisma.TransactionClient;
const stale = () => new HTTPException(409, { message: "The library or source changed. Preview again before syncing." });
const transaction = { timeout: 60_000, maxWait: 5000 };
const limit = 1000;

function parseTags(value: string): string[] {
  try {
    const tags = JSON.parse(value);
    if (Array.isArray(tags) && tags.every(v => typeof v === "string")) return tags;
  } catch { /* Invalid legacy field. Never export raw storage. */ }
  throw new HTTPException(409, { message: "A case has invalid tags. Fix it before syncing." });
}

async function workspaceSnapshot(tx: Tx, scope: Scope) {
  const { workspaceId, source, project } = scope;
  const connection = source === "qase" ? await tx.qaseConnection.findFirst({
    where: { workspaceId, code: project, enabled: true },
  }) : null;
  if (source === "qase" && !connection) throw new HTTPException(409, { message: "Select an enabled Qase project in workspace settings." });
  const suites = await tx.suite.findMany({ where: { workspaceId }, orderBy: { id: "asc" }, take: limit + 1,
    select: { id: true, name: true, description: true, parentId: true } });
  const cases = await tx.testCase.findMany({ where: { workspaceId }, orderBy: { id: "asc" }, take: limit + 1,
    select: { id: true, title: true, description: true, priority: true, status: true, tags: true, externalId: true,
      qaseCaseId: true, suiteId: true, steps: { orderBy: [{ position: "asc" }, { id: "asc" }],
        select: { instruction: true, expectedResult: true } } } });
  if (suites.length + cases.length > limit) throw new HTTPException(400, { message: "Sync supports up to 1,000 workspace cases and suites combined." });
  const items: SyncItem[] = [
    ...suites.map(({ name, ...rest }) => ({ ...rest, title: name, kind: "suite" as const })),
    ...cases.map(({ tags, suiteId, id, title, description, priority, status, steps }) => ({
      kind: "case" as const, id, title, description, priority, status, steps, tags: parseTags(tags), parentId: suiteId,
    })),
  ];
  const links = await tx.libraryBinding.findMany({ where: scope, orderBy: { id: "asc" } });
  // The original Qase importer verified this numeric ID independently of
  // externalId, which is also accepted by generic JSON and CSV imports.
  const legacy = cases.filter(c => source === "qase" && c.qaseCaseId && c.externalId === `qase:${project}:${c.qaseCaseId}`);
  const version = digest([scope, connection?.updatedAt, items, links, cases.map(c => [c.externalId, c.qaseCaseId])]);
  return { version, connection, items, links, legacy };
}

type Snapshot = Awaited<ReturnType<typeof workspaceSnapshot>>;

async function prepare(workspaceId: string, input: SyncInput) {
  const source = input.source;
  const scope = { workspaceId, source, project: source === "qase" ? input.code! : input.project!.normalize("NFC").toLowerCase() };
  const snapshot = await prisma.$transaction(tx => workspaceSnapshot(tx, scope), transaction);
  const files = input.files ?? [];
  const { connection, items, version, links, legacy } = snapshot;
  const qase = connection && qaseSyncClient(connection.code, decryptSecret(connection.encryptedToken));
  const catalog: SyncCatalog = qase ? await qase.list() :
    source !== "qase" ? parseLocal(source, files) : { items: [], warnings: [] };
  const remote = catalog.items.sort((a, b) => itemKey(a).localeCompare(itemKey(b)));
  const initial = legacy.filter(c => !links.some(link => link.kind === "case" && (link.localId === c.id || link.remoteId === String(c.qaseCaseId))))
    .map(c => ({ kind: "case", localId: c.id, remoteId: String(c.qaseCaseId), localHash: "", remoteHash: "",
      previousRemoteHash: null, state: "linked" }));
  const blank = source !== "qase" && !files.length;
  const rows = compareLibrary(items, remote, blank ? [] : [...links, ...initial], source === "playwright" || source === "cypress");
  const warnings = [...catalog.warnings];
  if (blank && links.length) warnings.push("No files selected. This creates a new copy of the selected definitions. Include the current files to preserve existing test code.");
  if (initial.length) warnings.push("Earlier Qase imports have no shared sync history. Choose a direction for any differences.");
  const revision = digest([version, remote, files, warnings]);
  return { scope, snapshot, qase, preview: { rows, warnings, revision } };
}

export async function previewLibrary(workspaceId: string, input: SyncInput): Promise<SyncPreview> {
  return (await prepare(workspaceId, input)).preview;
}

type Change = { local: SyncItem; remote: SyncItem; creating: boolean; direction: SyncAction["direction"]; previous?: SyncItem };
type Plan = Awaited<ReturnType<typeof prepare>>;

function materialize(plan: Plan, actions: SyncAction[]) {
  const changes: Change[] = [];
  const { preview, snapshot, qase } = plan;
  const selections = selectChanges(preview.rows, actions);
  const localToRemote = new Map<string, string>();
  const remoteToLocal = new Map<string, string>();
  const localItems = new Map(snapshot.items.map(i => [itemKey(i), i]));
  const remoteItems = new Map<string, SyncItem>();
  for (const row of preview.rows) {
    if (row.remote) remoteItems.set(itemKey(row.remote), row.remote);
    if (row.kind === "suite" && row.local && row.remote) {
      localToRemote.set(row.local.id, row.remote.id);
      remoteToLocal.set(row.remote.id, row.local.id);
    }
  }
  if (qase && selections.filter(change => change.direction === "push").length > 50) {
    throw new HTTPException(400, { message: "Select at most 50 Qase writes, including new parent suites." });
  }
  for (const { row, direction } of selections) {
    const pull = direction === "pull";
    const original = (pull ? row.remote : row.local)!;
    const previous = (pull ? row.local : row.remote) ?? undefined;
    const existing = snapshot.links.find(l => l.kind === row.kind && l.localId === row.local?.id);
    const id = previous?.id ?? (pull ? randomUUID() : existing?.remoteId ?? "ti-" + original.id);
    const parentId = original.parentId === null ? null : (pull ? remoteToLocal : localToRemote).get(original.parentId);
    if (parentId === undefined) throw new HTTPException(409, { message: "Include the parent suite before syncing this item." });
    if (!pull && !previous && remoteItems.has(original.kind + ":" + id)) {
      throw new HTTPException(409, { message: "An unlinked item already uses this ID. Select the original project instead." });
    }
    const target = { ...original, id, parentId, file: previous?.file, pushBlocked: undefined };
    const local = pull ? target : original;
    const remote = pull ? original : target;
    if (row.kind === "suite") {
      remoteToLocal.set(remote.id, local.id);
      localToRemote.set(local.id, remote.id);
    }
    (pull ? localItems : remoteItems).set(itemKey(target), target);
    changes.push({ direction, local, remote, creating: !previous, previous });
  }
  for (const map of [localItems, remoteItems]) {
    if (map.size > limit) throw new HTTPException(400, { message: "This selection exceeds the 1,000 item limit." });
    validateTree([...map.values()]);
  }
  return { changes, remoteItems: [...remoteItems.values()] };
}

function bindingData(scope: Scope, change: Change) {
  const { local, remote } = change;
  return { ...scope, kind: local.kind, localId: local.id, remoteId: remote.id, localHash: fingerprint(local),
    remoteHash: fingerprint(remote), state: "linked",
    previousRemoteHash: scope.source !== "qase" && change.direction === "push" && change.previous ? fingerprint(change.previous) : null };
}

async function applyPull(tx: Tx, scope: Scope, userId: string, change: Change, qaseSteps?: QaseStep[]) {
  const { workspaceId, project, source } = scope;
  const { local: item, creating, remote } = change;
  const { id, description, title, parentId } = item;
  if (item.kind === "suite") {
    const data = { name: title, description, parentId };
    if (creating) await tx.suite.create({ data: { ...data, id, workspaceId, userId } });
    else await tx.suite.update({ where: { id, workspaceId }, data });
    return;
  }
  const data = {
    title, description, suiteId: parentId, priority: item.priority ?? "medium", status: item.status ?? "draft",
    tags: JSON.stringify(item.tags ?? []),
    steps: { create: qaseSteps ?? (item.steps ?? []).map(({ instruction, expectedResult }, position) => ({ instruction, expectedResult, position })) },
  };
  if (creating) {
    const identity = source === "qase" ? { externalId: `qase:${project}:${remote.id}`, qaseCaseId: Number(remote.id) } : {};
    await tx.testCase.create({ data: { ...data, ...identity, id, userId, workspaceId } });
  } else {
    await captureTestCaseRevision(tx, workspaceId, id, userId);
    const sameSteps = digest(change.previous?.steps ?? []) === digest(item.steps ?? []);
    if (!sameSteps) await tx.testCaseStep.deleteMany({ where: { testCaseId: id } });
    await tx.testCase.update({ where: { id, workspaceId }, data: { ...data, steps: sameSteps ? undefined : data.steps } });
    if (source === "qase") {
      if (sameSteps && qaseSteps) await restoreQaseNesting(tx, id, qaseSteps);
      await tx.testCase.updateMany({ where: { id, workspaceId, externalId: null },
        data: { externalId: `qase:${project}:${remote.id}`, qaseCaseId: Number(remote.id) } });
    }
  }
  await captureTestCaseRevision(tx, workspaceId, id, userId);
}

function checkSnapshot(current: Snapshot, previous: Snapshot) {
  if (current.version !== previous.version) throw stale();
}

async function saveLocal(plan: Plan, userId: string, changes: Change[]) {
  const { scope, snapshot } = plan;
  await prisma.$transaction(async tx => {
    checkSnapshot(await workspaceSnapshot(tx, scope), snapshot);
    for (const change of changes) {
      if (change.direction === "push" && plan.qase) continue;
      if (change.direction === "pull") await applyPull(tx, scope, userId, change, plan.qase?.caseSteps(change.remote.id));
      const data = bindingData(scope, change);
      if (change.direction === "push" && change.creating) {
        // A blank export offers no current file for comparison. Keep the
        // previous fingerprint so a stale copy cannot undo the export.
        const previous = snapshot.links.find(l => l.kind === data.kind && l.localId === data.localId);
        if (previous) data.previousRemoteHash = previous.remoteHash === data.remoteHash ? previous.previousRemoteHash : previous.remoteHash;
      }
      await tx.libraryBinding.upsert({
        where: { workspaceId_source_project_kind_localId: { ...scope, kind: data.kind, localId: data.localId } },
        create: data, update: data,
      });
    }
    await tx.auditEvent.create({ data: {
      workspaceId: scope.workspaceId, actorId: userId, action: "library.sync", targetType: "library", targetId: scope.source,
      metadata: JSON.stringify({ pulls: changes.filter(c => c.direction === "pull").length,
        requestedPushes: changes.filter(c => c.direction === "push").length }),
    } });
  }, transaction);
}

// A remote request cannot be rolled back with SQLite. Reserve only the
// current write. Unknown outcomes survive a restart and cannot be replayed.
async function reserve(plan: Plan, change: Change) {
  const { scope, snapshot } = plan;
  const prior = snapshot.links.find(l => l.localId === change.local.id && l.kind === change.local.kind);
  const data = bindingData(scope, change);
  const id = await prisma.$transaction(async tx => {
    const current = await workspaceSnapshot(tx, scope);
    const item = current.items.find(i => itemKey(i) === itemKey(change.local));
    if (!item || fingerprint(item) !== data.localHash ||
      current.connection?.updatedAt.getTime() !== snapshot.connection?.updatedAt.getTime()) throw stale();
    const link = current.links.find(l => l.localId === data.localId && l.kind === data.kind);
    if (link?.id !== prior?.id || link?.updatedAt.getTime() !== prior?.updatedAt.getTime() || link && link.state !== "linked") throw stale();
    if (prior) {
      await tx.libraryBinding.update({ where: { id: prior.id }, data: { state: "pending" } });
      return prior.id;
    }
    const pending = await tx.libraryBinding.create({ data: { ...data, remoteId: change.previous?.id ?? null, state: "pending" } });
    return pending.id;
  }, transaction);
  return { id, prior };
}

async function pushQase(plan: Plan, changes: Change[], result: SyncResult) {
  const { qase, scope } = plan;
  if (!qase) return;
  const suiteIds = new Map<string, string>();
  for (const change of changes) {
    if (change.direction !== "push") continue;
    const target = change.remote;
    if (target.parentId) target.parentId = suiteIds.get(target.parentId) ?? target.parentId;
    if (target.parentId?.startsWith("ti-")) {
      result.errors.push("A parent suite was not published. Refresh the preview.");
      break;
    }
    const label = change.local.title;
    let pending: Awaited<ReturnType<typeof reserve>> | undefined;
    try {
      pending = await reserve(plan, change);
      const saved = change.previous ? await qase.update(target, change.previous) : await qase.create(target);
      if (saved.kind === "suite") suiteIds.set(target.id, saved.id);
      change.remote = saved;
      const bindingId = pending.id;
      await prisma.$transaction(async tx => {
        await tx.libraryBinding.update({ where: { id: bindingId }, data: bindingData(scope, change) });
        if (saved.kind === "case") {
          // Preserve an independent TestRail or other verified source ID.
          await tx.testCase.updateMany({
            where: { id: change.local.id, workspaceId: scope.workspaceId, externalId: null },
            data: { qaseCaseId: Number(saved.id), externalId: `qase:${scope.project}:${saved.id}` },
          });
        }
      });
      result.pushed++;
      if (fingerprint(saved) !== fingerprint(target)) {
        result.warnings.push(label + " was saved with different values in Qase. Review it before syncing again.");
      }
    } catch (error) {
      if (!pending) result.errors.push(label + " changed. Refresh the preview.");
      else if (error instanceof QaseError && error.definite) {
        if (pending.prior) await prisma.libraryBinding.update({ where: { id: pending.id }, data: { state: "linked" } });
        else await prisma.libraryBinding.delete({ where: { id: pending.id } });
        result.errors.push(label + " — " + error.message);
      } else {
        await prisma.libraryBinding.update({ where: { id: pending.id }, data: { state: "unknown" } });
        result.errors.push(label + " — delivery is uncertain. Check Qase before resolving the link.");
      }
      result.warnings.push("Remaining Qase writes were stopped. Successful changes were kept.");
      break;
    }
  }
}

export async function syncLibrary(workspaceId: string, userId: string, input: SyncInput, revision: string, actions: SyncAction[]): Promise<SyncResult> {
  const plan = await prepare(workspaceId, input);
  if (plan.preview.revision !== revision) throw stale();
  const { changes, remoteItems } = materialize(plan, actions);
  const result: SyncResult = { pulled: 0, pushed: 0, files: [], warnings: [...plan.preview.warnings], errors: [] };
  if (input.source !== "qase") {
    result.files = writeLocal(input.source, input.files ?? [], remoteItems);
    // Validate that generated files will bind to the same records on re-import.
    const output = parseLocal(input.source, result.files);
    const written = new Map(output.items.map(i => [itemKey(i), i]));
    for (const change of changes) {
      const saved = written.get(itemKey(change.remote));
      if (!saved || fingerprint(saved) !== fingerprint(change.remote)) {
        throw new HTTPException(409, { message: "These changes cannot round-trip safely in this format. Check the case fields and suite hierarchy." });
      }
      change.remote = saved;
    }
  }
  await saveLocal(plan, userId, changes);
  result.pulled = changes.filter(c => c.direction === "pull").length;
  if (plan.qase) await pushQase(plan, changes, result);
  else result.pushed = changes.length - result.pulled;
  return result;
}
