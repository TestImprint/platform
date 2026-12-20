import { createHash } from "node:crypto";
import type { LibraryBinding } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import type { SyncAction, SyncItem, SyncRow } from "../lib/sync";

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function itemKey(item: Pick<SyncItem, "kind" | "id">) {
  return item.kind + ":" + item.id;
}

export function fields(item: SyncItem) {
  const base = { title: item.title, description: item.description || null, parentId: item.parentId };
  if (item.kind === "suite") return base;
  return { ...base, status: item.status ?? "draft", priority: item.priority ?? "medium",
    tags: [...(item.tags ?? [])].sort(),
    steps: (item.steps ?? []).map(({ instruction, expectedResult }) => ({ instruction, expectedResult: expectedResult || null })) };
}

export const fingerprint = (item: SyncItem) => digest(fields(item));

export function validateTree(items: SyncItem[]) {
  const suites = new Map(items.filter(i => i.kind === "suite").map(i => [i.id, i.parentId]));
  if (new Set(items.map(itemKey)).size !== items.length) {
    throw new HTTPException(400, { message: "Duplicate case or suite identifiers. Check for repeated files." });
  }
  for (const item of items) {
    let parent = item.parentId;
    const seen = new Set<string>(item.kind === "suite" ? [item.id] : []);
    while (parent !== null) {
      if (!suites.has(parent)) throw new HTTPException(409, { message: "A parent suite is missing. Include the entire suite tree." });
      if (seen.has(parent)) throw new HTTPException(409, { message: "This change would create a circular suite hierarchy." });
      seen.add(parent);
      if (seen.size > 12) throw new HTTPException(400, { message: "Use up to 12 nested suite levels." });
      parent = suites.get(parent)!;
    }
  }
}

type Mapping = Pick<LibraryBinding, "kind" | "localId" | "remoteId" | "localHash" | "remoteHash" | "previousRemoteHash" | "state">;

// Each source has its own IDs. Compare parents through their bindings, never
// by title. Two suites called "Smoke" can be entirely independent.
export function compareLibrary(local: SyncItem[], remote: SyncItem[], mappings: Mapping[], scripts: boolean) {
  validateTree(local);
  validateTree(remote);
  const rows: SyncRow[] = [];
  const locals = new Map(local.map(item => [itemKey(item), item]));
  const remotes = new Map(remote.map(item => [itemKey(item), item]));
  const links = new Map(mappings.map(m => [m.kind + ":" + m.localId, m]));
  const used = new Set<string>();
  const assigned = new Set(mappings.filter(m => m.remoteId).map(m => m.kind + ":" + m.remoteId));
  const uncertain = mappings.filter(m => m.state !== "linked" && !m.remoteId);
  // Never automatically import a possible duplicate after a lost create response.
  const candidates = remote.filter(item => !assigned.has(itemKey(item)));
  for (const item of local) {
    const link = links.get(itemKey(item));
    const target = link?.remoteId ? remotes.get(item.kind + ":" + link.remoteId) : null;
    const row: SyncRow = { key: "local:" + itemKey(item), kind: item.kind, local: item, remote: target ?? null,
      changes: [], state: "push" };
    rows.push(row);
    if (target) used.add(itemKey(target));
    if (!link) continue;
    if (link.state === "unknown" && !link.remoteId) {
      const matches = candidates.filter(i => i.kind === item.kind && fingerprint(i) === link.remoteHash);
      const unique = uncertain.filter(m => m.kind === link.kind && m.remoteHash === link.remoteHash).length === 1;
      if (unique && matches.length === 1) {
        row.state = "conflict";
        row.remote = matches[0];
        used.add(itemKey(matches[0]));
        row.reason = "A matching Qase item appeared after an unconfirmed write. Compare it, then pull to confirm the link.";
        row.pushBlocked = "Confirm this match before making another change.";
        continue;
      }
    }
    if (link.state !== "linked") {
      row.state = "blocked";
      row.reason = "Qase has not confirmed this write. Check the project before submitting it again.";
      continue;
    }
    if (!target) {
      row.state = "missing";
      row.reason = "Missing from this source. The workspace copy will be kept.";
      continue;
    }
    const parent = item.parentId && links.get("suite:" + item.parentId)?.remoteId;
    const a = fields({ ...item, parentId: item.parentId ? parent || "unmapped:" + item.parentId : null });
    const b = fields(target);
    row.changes = Object.keys(a).filter(k => digest(a[k as keyof typeof a]) !== digest(b[k as keyof typeof b]));
    const here = link.localHash !== fingerprint(item);
    const there = link.remoteHash !== fingerprint(target);
    if (!row.changes.length) row.state = "same";
    else if (!here && !there) {
      row.state = "conflict";
      row.reason = "The saved values differ between sources. Review both versions.";
    }
    else if (there && link.previousRemoteHash === fingerprint(target)) {
      row.state = "conflict";
      row.reason = "This file matches the version before the last export. Check that the downloaded update was saved.";
    }
    else if (here && there) row.state = "conflict";
    else row.state = here ? "push" : "pull";
    if (target.pushBlocked) row.pushBlocked = target.pushBlocked;
    if (scripts && row.changes.includes("parentId")) row.pushBlocked = "Move the declaration in the spec file to preserve its test logic.";
    if (row.pushBlocked && row.state === "push") row.reason = row.pushBlocked;
  }

  const missing = new Set(mappings.filter(m => !locals.has(m.kind + ":" + m.localId)).map(m => m.kind + ":" + m.remoteId));
  for (const item of remote) {
    if (used.has(itemKey(item))) continue;
    if (uncertain.some(m => m.kind === item.kind)) {
      rows.push({ key: "remote:" + itemKey(item), kind: item.kind, local: null, remote: item, changes: [],
        state: "blocked", reason: "Verify the unconfirmed Qase creation before importing new items of this kind." });
      continue;
    }
    const removed = missing.has(itemKey(item));
    rows.push({ key: "remote:" + itemKey(item), kind: item.kind, local: null, remote: item, changes: [],
      state: removed ? "missing" : "pull", reason: removed ? "Deleted in the workspace. The source copy will be kept." : undefined });
  }
  const localSuites = new Map<string, SyncRow>(), remoteSuites = new Map<string, SyncRow>();
  for (const row of rows) {
    if (row.kind !== "suite") continue;
    if (row.local) localSuites.set(row.local.id, row);
    if (row.remote) remoteSuites.set(row.remote.id, row);
  }
  for (const row of rows) {
    for (const direction of ["pull", "push"] as const) {
      const from = direction === "pull" ? "remote" : "local";
      const to = direction === "pull" ? "local" : "remote";
      const suites = direction === "pull" ? remoteSuites : localSuites;
      let id = row[from]?.parentId;
      while (id) {
        const parent = suites.get(id);
        if (parent?.[to]) break;
        if (!parent || parent.state !== direction) {
          row[direction === "pull" ? "pullBlocked" : "pushBlocked"] = "The parent suite has no usable link.";
          break;
        }
        (row.dependsOn ??= []).push(parent.key);
        id = parent[from]?.parentId;
      }
    }
  }
  return rows;
}

export function selectChanges(rows: SyncRow[], actions: SyncAction[]) {
  const byKey = new Map(rows.map(row => [row.key, row]));
  const selected = new Map<string, SyncAction["direction"]>();
  const result: { row: SyncRow; direction: SyncAction["direction"] }[] = [];
  function add({ key, direction }: SyncAction) {
    const row = byKey.get(key);
    if (!row || ["missing", "blocked", "same"].includes(row.state) || !(direction === "pull" ? row.remote : row.local)) {
      throw new HTTPException(400, { message: "Invalid sync selection. Refresh the preview." });
    }
    const reason = direction === "pull" ? row.pullBlocked : row.pushBlocked;
    if (reason) throw new HTTPException(409, { message: reason });
    if (selected.has(key)) {
      if (selected.get(key) !== direction) throw new HTTPException(400, { message: "Choose one direction for each item." });
      return;
    }
    selected.set(key, direction);
    for (const dep of row.dependsOn ?? []) {
      if (byKey.get(dep)?.state === direction) add({ key: dep, direction });
    }
    result.push({ row, direction });
  }
  for (const action of actions) add(action);
  return result;
}
