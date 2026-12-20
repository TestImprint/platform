import type { Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { caseFormats, type CaseFormat, type CasePreview } from "../lib/case-formats";
import type { SyncCatalog, SyncFile, SyncItem } from "../lib/sync";
import { prisma } from "./db";
import { captureTestCaseRevision } from "./definitions";
import { checkFiles, checkItems, fingerprint, LIMIT, LocalSyncError } from "./integrations/local-model";
import { parseNative, writeNative, type NativeFormat } from "./integrations/local-native";
import { parseLocal, writeLocal } from "./integrations/local-sync";
import type { ExportInput } from "./test-case-io";

function native(format: CaseFormat): format is NativeFormat {
  return format === "pytest" || format === "xunit-csharp" || format === "nunit" || format === "mstest";
}

function filename(format: CaseFormat) {
  if (format === "pytest") return "test_testimprint.py";
  if (native(format)) return "TestImprintTests.cs";
  return "testimprint" + caseFormats[format].extension;
}

function readCatalog(format: CaseFormat, body: Record<string, unknown>): SyncCatalog {
  const input = body.files ?? [{ path: body.fileName ?? filename(format), content: body.fileContent }];
  if (!Array.isArray(input) || !input.length || input.length > 50) throw new LocalSyncError("Choose 1–50 files.");
  const files: SyncFile[] = input.map(file => {
    if (typeof file?.path !== "string" || typeof file.content !== "string") throw new LocalSyncError("Each file needs a path and text content.");
    return { path: file.path, content: file.content };
  });
  if (!native(format)) {
    const catalog = parseLocal(format === "playwright-ts" ? "playwright" : format, files);
    return { items: catalog.items, warnings: catalog.warnings.filter(w => !w.startsWith("Only static declarations sync.")) };
  }
  checkFiles(format === "pytest" ? "python" : "csharp", files);
  const items: SyncItem[] = [];
  const warnings = new Set<string>();
  for (const file of files) {
    const parsed = parseNative(format, file);
    items.push(...parsed.items);
    for (const warning of parsed.warnings) warnings.add(warning);
    if (items.length > LIMIT) throw new LocalSyncError("Choose up to 1,000 cases and suites.");
  }
  return { items, warnings: [...warnings] };
}

function suiteResolver(tx: Prisma.TransactionClient, index: Map<string, SyncItem>, workspaceId: string, userId: string) {
  const resolved = new Map<string, string>();
  let created = 0;
  async function resolve(id: string | null): Promise<string | null> {
    if (!id) return null;
    const known = resolved.get(id);
    if (known) return known;
    const suite = index.get("suite:" + id)!;
    const parentId = await resolve(suite.parentId);
    const where = { parentId, name: suite.title, workspaceId };
    const matches = await tx.suite.findMany({ where, select: { id: true }, take: 2 });
    if (matches.length > 1) throw new LocalSyncError('Multiple suites match "' + suite.title + '". Rename them or import without suites.');
    const saved = matches[0] ?? await tx.suite.create({
      data: { ...where, userId, description: suite.description }, select: { id: true },
    });
    if (!matches.length) created++;
    resolved.set(id, saved.id);
    return saved.id;
  }
  return { resolve, count: () => created };
}

// Static discovery only. Never load a user module, instantiate a runner, or import results.
export async function importFramework(format: CaseFormat, body: Record<string, unknown>, workspaceId: string, userId: string) {
  const { items, warnings } = readCatalog(format, body);
  const index = checkItems(items);
  const cases = items.filter(row => row.kind === "case");
  if (!cases.length) throw new LocalSyncError("No static test cases found. Check the framework and use literal test names.");
  const ids = body.caseIds === undefined ? cases.map(row => row.id) : body.caseIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > cases.length || new Set(ids).size !== ids.length ||
    ids.some(id => typeof id !== "string" || !index.has("case:" + id))) {
    throw new LocalSyncError("Select one or more distinct cases from this preview.");
  }
  const selected = new Set<string>(ids);
  return prisma.$transaction(async tx => {
    const matches = await tx.testCase.findMany({
      where: {
        workspaceId,
        OR: [
          { externalId: { in: cases.map(row => "spec:" + row.id) } },
          { id: { in: cases.filter(row => row.id.startsWith("ti-")).map(row => row.id.slice(3)) } },
        ],
      },
      select: {
        id: true, externalId: true, updatedAt: true, qaseCaseId: true, title: true,
        // A step-only edit does not necessarily update the parent timestamp.
        steps: { orderBy: [{ position: "asc" }, { id: "asc" }] },
      },
      orderBy: { id: "asc" },
    });
    const bySource = new Map(matches.map(row => [row.externalId, row]));
    const byId = new Map(matches.map(row => ["ti-" + row.id, row]));
    const rows = cases.map(item => {
      const existing = bySource.get("spec:" + item.id) ?? byId.get(item.id);
      const locked = !!existing && (existing.qaseCaseId !== null || (!!existing.externalId && existing.externalId !== "spec:" + item.id));
      return { item, existing, locked };
    });
    const revision = fingerprint([workspaceId, format, items, matches]);
    if (body.preview === true) {
      const preview: CasePreview = {
        revision, warnings,
        cases: rows.map(({ item, existing, locked }) => {
          const names = [];
          let parent = item.parentId;
          while (parent) {
            const suite = index.get("suite:" + parent)!;
            names.unshift(suite.title);
            parent = suite.parentId;
          }
          return { id: item.id, title: item.title, file: item.file ?? "", suite: names.join(" / "),
            steps: item.steps?.length ?? 0, existing: !!existing, existingTitle: existing?.title, protected: locked };
        }),
      };
      return preview;
    }
    if ((body.revision !== undefined || body.replaceMatching === true || body.caseIds !== undefined) && body.revision !== revision) {
      throw new HTTPException(409, { message: "Preview the files again before importing. The selection or workspace may have changed." });
    }
    const suites = suiteResolver(tx, index, workspaceId, userId);
    let created = 0;
    let replaced = 0;
    for (const { item, existing, locked } of rows) {
      if (!selected.has(item.id) || locked || (existing && body.replaceMatching !== true)) continue;
      const data = {
        title: item.title, description: item.description, status: item.status, priority: item.priority,
        tags: JSON.stringify(item.tags ?? []),
        ...(body.includeSuites === true ? { suiteId: await suites.resolve(item.parentId) } : {}),
        steps: { create: (item.steps ?? []).map((step, position) => ({ ...step, position })) },
      };
      let id;
      if (existing) {
        id = existing.id;
        await captureTestCaseRevision(tx, workspaceId, id, userId);
        await tx.testCaseStep.deleteMany({ where: { testCaseId: id } });
        await tx.testCase.update({ where: { id }, data });
        replaced++;
      } else {
        const saved = await tx.testCase.create({ data: { ...data, workspaceId, userId, externalId: "spec:" + item.id } });
        id = saved.id;
        created++;
      }
      await captureTestCaseRevision(tx, workspaceId, id, userId);
    }
    return { sourceType: format, created, replaced, suitesCreated: suites.count(), total: selected.size,
      skipped: selected.size - created - replaced, errors: [], warnings };
  }, { timeout: 60_000, maxWait: 5000 });
}

export async function exportFramework(format: CaseFormat, workspaceId: string, cases: (ExportInput & { suiteId: string | null })[]) {
  if (!cases.length || cases.length > LIMIT) throw new LocalSyncError("Choose 1–1,000 cases to export.");
  const items: SyncItem[] = [];
  const suites = new Set<string>();
  let parents = new Set(cases.flatMap(row => row.suiteId ? [row.suiteId] : []));
  while (parents.size) {
    const level = await prisma.suite.findMany({
      where: { workspaceId, id: { in: [...parents] } }, select: { id: true, name: true, description: true, parentId: true },
      orderBy: { id: "asc" },
    });
    if (level.length !== parents.size) throw new LocalSyncError("Unable to export a missing suite.");
    parents = new Set();
    for (const row of level) {
      suites.add(row.id);
      items.push({ kind: "suite", id: "ti-" + row.id, title: row.name, description: row.description, parentId: row.parentId ? "ti-" + row.parentId : null });
    }
    for (const row of level) if (row.parentId && !suites.has(row.parentId)) parents.add(row.parentId);
    if (items.length + cases.length > LIMIT) throw new LocalSyncError("Choose up to 1,000 cases and suites.");
  }
  for (const row of cases) {
    items.push({
      kind: "case", id: row.externalId?.startsWith("spec:") ? row.externalId.slice(5) : "ti-" + row.id,
      parentId: row.suiteId ? "ti-" + row.suiteId : null, title: row.title, description: row.description,
      tags: row.tags, priority: row.priority, status: row.status,
      steps: row.steps.map(({ instruction, expectedResult }) => ({ instruction, expectedResult })),
    });
  }
  checkItems(items);
  const content = native(format) ? writeNative(format, items) : writeLocal(format === "playwright-ts" ? "playwright" : format, [], items)[0].content;
  return { content, filename: filename(format) };
}
