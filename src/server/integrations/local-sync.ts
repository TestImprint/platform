import type { LocalFormat, SyncCatalog, SyncFile, SyncItem } from "../../lib/sync";
import { checkFiles, checkItems, key, LIMIT, LocalSyncError } from "./local-model";
import { parseSpec, writeSpec } from "./local-spec";
import { parseDefinitions, writeDefinitions } from "./local-xml";

export { LocalSyncError };
const scripts = (format: LocalFormat) => format === "playwright" || format === "cypress";
const extensions = { playwright: ".spec.ts", cypress: ".cy.ts", junit: ".junit.xml", xunit: ".xunit.xml" };

function inspect(format: LocalFormat, files: SyncFile[]) {
  checkFiles(format, files);
  const entries = new Map<string, ReturnType<typeof parseSpec>["declarations"]>();
  const items: SyncItem[] = [];
  const warnings: string[] = [];
  let omitted = 0;
  for (const file of files) {
    try {
      if (scripts(format)) {
        const source = parseSpec(format, file);
        entries.set(file.path, source.declarations);
        items.push(...source.items);
        omitted += source.omitted;
        if (!source.items.length) warnings.push(`No static test declarations in ${file.path}. This file will stay unchanged.`);
      } else {
        const definitions = parseDefinitions(format, file);
        checkItems(definitions);
        items.push(...definitions);
        if (!definitions.length) warnings.push(`No cases or suites found in ${file.path}.`);
      }
    } catch (error) {
      if (error instanceof LocalSyncError) throw error;
      throw new LocalSyncError("Unable to parse this file safely. Check the syntax and nesting depth.");
    }
    if (items.length > LIMIT) throw new LocalSyncError("Sync supports up to 1,000 cases and suites.");
  }
  if (omitted) warnings.push("Dynamic declarations or generated tests were skipped. Use literal titles and inline callbacks for static discovery.");
  if (scripts(format)) warnings.push("Only static declarations sync. Existing test code stays intact. Step edits are saved as metadata. New tests are skipped until implemented.");
  else warnings.push("XML exports contain case definitions marked skipped. Keep original test results separately.");
  return { items, warnings, entries, byKey: checkItems(items) };
}

export function parseLocal(format: LocalFormat, files: SyncFile[]): SyncCatalog {
  const { items, warnings } = inspect(format, files);
  return { items, warnings };
}

function generatedPath(format: LocalFormat, files: SyncFile[]) {
  const names = new Map(files.map(file => [file.path.toLowerCase(), file]));
  for (let i = 1; ; i++) {
    const path = "testimprint" + (i > 1 ? "-" + i : "") + extensions[format];
    const existing = names.get(path);
    if (!existing) return path;
    if (!scripts(format) || existing.content.startsWith("// TestImprint skipped test scaffolds.")) return existing.path;
  }
}

/** Return download contents only. No disk access, test discovery command or live runner. */
export function writeLocal(format: LocalFormat, files: SyncFile[], items: SyncItem[]): SyncFile[] {
  const original = inspect(format, files);
  const desired = checkItems(items);
  for (const item of original.items) {
    if (!desired.has(key(item))) throw new LocalSyncError("Keep every existing case and suite in this sync. Deletions are not supported.");
  }
  const generated = generatedPath(format, files);
  const groups = new Map(files.map(file => [file.path, [] as SyncItem[]]));
  for (const item of items) {
    let root = item;
    while (root.parentId !== null) root = desired.get("suite:" + root.parentId)!;
    const path = original.byKey.get(key(root))?.file ?? generated;
    if (scripts(format) && item.file && item.file !== path) throw new LocalSyncError("Move tests between files in the source editor before syncing.");
    if (!groups.has(path)) groups.set(path, []);
    groups.get(path)!.push(item);
  }

  const output: SyncFile[] = [];
  for (const [path, group] of groups) {
    const file = files.find(entry => entry.path === path) ?? { path, content: "" };
    const content = scripts(format)
      ? writeSpec(format, file, original.entries.get(path) ?? [], group)
      : group.length || original.items.some(item => item.file === path) ? writeDefinitions(format, group) : file.content;
    output.push({ path, content });
  }
  // Check the generated files against the same bounded parser used for the
  // next preview before the caller persists any new source bindings.
  const written = inspect(format, output);
  if (written.items.length !== items.length || items.some(item => {
    const result = written.byKey.get(key(item));
    return !result || result.title !== item.title || result.parentId !== item.parentId;
  })) throw new LocalSyncError("Could not preserve every test and suite. The original files were kept.");
  return output;
}
