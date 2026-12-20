import { SaxesParser } from "saxes";
import type { LocalFormat, SyncFile, SyncItem } from "../../lib/sync";
import { catalogBuilder, LIMIT, LocalSyncError, metadata, readMetadata, type Metadata } from "./local-model";

type Entry = {
  title: string; kind: SyncItem["kind"]; parent?: Entry; qualifier?: string;
  meta?: Metadata; wrapper?: boolean; item?: SyncItem;
  tags: string[]; steps: string[]; description?: string;
};
const wrapper = "testimprint:wrapper";
const fail = (message: string): never => { throw new LocalSyncError(message); };

// Read definitions only. Stack traces, log output, timestamps, execution
// results and machine-specific IDs must never become case descriptions.
export function parseDefinitions(format: LocalFormat, file: SyncFile): SyncItem[] {
  const junit = format === "junit";
  const root = junit ? ["testsuite", "testsuites"] : ["assemblies", "assembly"];
  const suites = junit ? ["testsuite"] : ["assembly", "collection"];
  const test = junit ? "testcase" : "test";
  const entries: Entry[] = [];
  const stack: { tag: string; entry?: Entry }[] = [];
  let count = 0;
  const parser = new SaxesParser({ xmlns: true, defaultXMLVersion: "1.0", forceXMLVersion: true });
  parser.on("error", () => fail("Malformed XML. Check the file and try again."));
  parser.on("doctype", () => fail("XML document types and entity declarations are forbidden."));
  parser.on("processinginstruction", () => fail("XML processing instructions are forbidden."));
  parser.on("xmldecl", declaration => {
    if (declaration.version !== "1.0" || (declaration.encoding && !/^(utf-?8|us-ascii)$/i.test(declaration.encoding))) fail("Use XML 1.0 with UTF-8 encoding.");
  });
  parser.on("opentagstart", () => {
    if (++count > 100_000 || stack.length >= 24) fail("XML exceeds element or nesting limits.");
  });
  parser.on("opentag", node => {
    const tag = node.local;
    const parent = stack.at(-1);
    if (!parent && !root.includes(tag)) fail(junit ? "Expected JUnit testsuites or testsuite XML." : "Expected xUnit.net assemblies or assembly XML.");
    const attr = (name: string) => node.attributes[name]?.value;
    if (Object.keys(node.attributes).length > 100) fail("Too many attributes on an XML element.");
    const frame: typeof stack[number] = { tag };
    if (tag === test || suites.includes(tag)) {
      if (parent && (junit ? !["testsuite", "testsuites"].includes(parent.tag)
        : parent.tag !== (tag === "assembly" ? "assemblies" : tag === "collection" ? "assembly" : "collection"))) {
        fail("Unexpected XML test or suite nesting.");
      }
      // A schema-compatible wrapper may be needed for each xUnit collection.
      if (entries.length >= LIMIT * 2 + 2) fail("Sync supports up to 1,000 cases and suites.");
      const name = attr("name") || (tag === test ? attr("method") : null);
      if (tag === test && !name?.trim()) fail("Every XML test must have a name or method.");
      const title = name || (junit ? "Unnamed suite" : tag === "assembly" ? "Unnamed assembly" : "Unnamed collection");
      frame.entry = {
        title, kind: tag === test ? "case" : "suite", parent: parent?.entry,
        qualifier: tag === test ? attr("classname") || attr("type") : undefined,
        tags: [], steps: [],
      };
      entries.push(frame.entry);
    } else if (root.includes(tag) && parent) {
      fail("XML root containers cannot be nested.");
    } else if (tag === (junit ? "property" : "trait") && parent?.tag === (junit ? "properties" : "traits")) {
      const entry = stack.at(-2)?.entry;
      const name = attr("name")?.toLowerCase();
      const value = attr("value");
      if (entry?.kind === "case" && name && value) {
        if (["category", "tag"].includes(name)) entry.tags.push(value);
        if (name === "description") entry.description = value;
        if (name === "step") entry.steps.push(value);
      }
    }
    stack.push(frame);
  });
  parser.on("comment", comment => {
    const value = comment.trim();
    if (!value.startsWith("testimprint:")) return;
    const entry = stack.at(-1)?.entry;
    if (!entry || entry.meta || entry.wrapper) throw new LocalSyncError("Misplaced or duplicate XML sync comment.");
    if (value === wrapper && entry.kind === "suite") entry.wrapper = true;
    else entry.meta = readMetadata(value);
  });
  parser.on("closetag", () => { stack.pop(); });
  parser.write(file.content).close();
  const { add, items } = catalogBuilder(file.path);
  for (const entry of entries) {
    const parent = entry.parent?.item;
    if (entry.wrapper) { entry.item = parent; continue; }
    // xUnit.net allows assembly / collection only. For deeper catalogs an
    // embedded parent ID restores the logical hierarchy after flattening.
    const parentId = entry.meta?.parentId ?? parent?.id ?? null;
    const item = add(entry.kind, entry.title, parentId, entry.meta, entry.qualifier);
    entry.item = item;
    if (item.kind === "case") {
      if (entry.meta?.tags === undefined) item.tags = [...new Set(entry.tags)];
      if (entry.meta?.description === undefined) item.description = entry.description ?? null;
      if (entry.meta?.steps === undefined) item.steps = entry.steps.map(instruction => ({ instruction, expectedResult: null }));
    }
  }
  return items;
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  .replace(/\r/g, "&#13;").replace(/\n/g, "&#10;").replace(/\t/g, "&#9;");
const reason = "Case definition only. No execution result.";
const note = (item?: SyncItem, flattened = false) => "<!-- " + (item ? metadata(item, flattened ? { parentId: item.parentId } : {}) : wrapper) + " -->";

// These are fresh, explicitly skipped definition snapshots. Replaying an
// earlier pass or failure against an edited definition would be misleading.
export function writeDefinitions(format: LocalFormat, items: SyncItem[]): string {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>'];
  const groups = new Map<string | null, SyncItem[]>();
  for (const item of items) {
    const siblings = groups.get(item.parentId) ?? [];
    siblings.push(item);
    groups.set(item.parentId, siblings);
  }
  const cases = (parent: string | null) => (groups.get(parent) ?? []).filter(item => item.kind === "case");
  const suites = (parent: string | null) => (groups.get(parent) ?? []).filter(item => item.kind === "suite");
  const total = (parent: string | null): number => cases(parent).length + suites(parent).reduce((sum, child) => sum + total(child.id), 0);
  if (format === "junit") {
    const counts = (n: number) => `tests="${n}" failures="0" errors="0" skipped="${n}" time="0"`;
    function suite(parent: SyncItem | undefined, indent: string) {
      const name = escape(parent?.title ?? "TestImprint");
      const nested = cases(parent?.id ?? null);
      lines.push(`${indent}<testsuite name="${name}" ${counts(parent ? total(parent.id) : nested.length)}>`, indent + "  " + note(parent));
      for (const item of nested) {
        lines.push(`${indent}  <testcase name="${escape(item.title)}" classname="${name}" time="0">`,
          indent + "    " + note(item), `${indent}    <skipped message="${reason}"/>`, indent + "  </testcase>");
      }
      if (parent) for (const child of suites(parent.id)) suite(child, indent + "  ");
      lines.push(indent + "</testsuite>");
    }
    lines.push(`<testsuites ${counts(total(null))}>`);
    if (cases(null).length) suite(undefined, "  ");
    for (const root of suites(null)) suite(root, "  ");
    lines.push("</testsuites>");
  } else {
    // The xUnit.net v2 baseline schema requires a date and time on each
    // assembly. They refer to this skipped export, never a historical run.
    const timestamp = new Date().toISOString();
    const counts = (n: number) => `total="${n}" passed="0" failed="0" skipped="${n}" time="0"`;
    function collection(parent: SyncItem | undefined, nested: SyncItem[], flattened = false) {
      const name = escape(parent?.title ?? "TestImprint");
      lines.push(`    <collection name="${name}" ${counts(nested.length)}>`, "      " + note(parent, flattened));
      for (const item of nested) {
        lines.push(`      <test name="${escape(item.title)}" type="${name}" method="${escape(item.title)}" result="Skip" time="0">`,
          "        " + note(item), `        <reason>${reason}</reason>`, "      </test>");
      }
      lines.push("    </collection>");
      if (parent) for (const child of suites(parent.id)) collection(child, cases(child.id), true);
    }
    function assembly(parent?: SyncItem) {
      const nested = cases(parent?.id ?? null);
      lines.push(`  <assembly name="${escape(parent?.title ?? "TestImprint")}" ${counts(parent ? total(parent.id) : nested.length)} errors="0" test-framework="TestImprint" environment="Definition export (UTC)" run-date="${timestamp.slice(0, 10)}" run-time="${timestamp.slice(11, 19)}">`, "    " + note(parent));
      if (nested.length) collection(undefined, nested);
      if (parent) for (const child of suites(parent.id)) collection(child, cases(child.id));
      lines.push("  </assembly>");
    }
    lines.push("<assemblies>");
    if (cases(null).length) assembly();
    for (const root of suites(null)) assembly(root);
    lines.push("</assemblies>");
  }
  return lines.join("\n") + "\n";
}
