import type { SyncCatalog, SyncFile, SyncItem } from "../../lib/sync";
import { catalogBuilder, checkFiles, checkItems, DEPTH, LocalSyncError, metadata, readMetadata, type Metadata } from "./local-model";
import { statements } from "./native-statements";

export type NativeFormat = "pytest" | "xunit-csharp" | "nunit" | "mstest";
const frameworks = {
  "xunit-csharp": { using: "Xunit", test: /\b(?:Fact|Theory)(?:Attribute)?\b/, skip: '[Fact(Skip = "Implement this test")]' },
  nunit: { using: "NUnit.Framework", test: /\b(?:Test|TestCase|TestCaseSource|Theory)(?:Attribute)?\b/, skip: '[Test, Ignore("Implement this test")]' },
  mstest: { using: "Microsoft.VisualStudio.TestTools.UnitTesting", test: /\b(?:TestMethod|DataTestMethod)(?:Attribute)?\b/, skip: '[TestMethod, Ignore("Implement this test")]' },
};
const maxBytes = 4 * 1024 * 1024;
const fail = (reason: string): never => { throw new LocalSyncError(reason); };
const invalid = "Incomplete or misplaced test declaration or TestImprint comment.";
const titleMarker = "testimprint:title ";
const allowed = (format: NativeFormat) => format === "pytest" || Object.hasOwn(frameworks, format);
const category = /(?:\b(?:TestCategory|Category)\s*\(\s*|\bCategory\s*=\s*|\bTrait\s*\(\s*"\d+"\s*,\s*)"(\d+)"/g;

type Notes = {
  title?: string;
  metadata?: Metadata;
  description?: string;
  skipped?: boolean;
  fixture?: boolean;
  tags: string[];
};
type Scope = {
  depth: number;
  kind: "case" | "suite" | "other";
  notes: Notes;
  item?: SyncItem;
};

// TestImprint metadata takes precedence over the skip marker on exported
// placeholders. A normal ignored test without metadata imports as a draft.
export function parseNative(format: NativeFormat, file: SyncFile): SyncCatalog {
  const python = format === "pytest";
  if (!allowed(format)) fail("Choose a supported test framework.");
  checkFiles(python ? "python" : "csharp", [file]);
  const { items, add } = catalogBuilder(file.path);
  const scopes: Scope[] = [];
  let pending: Notes = { tags: [] };
  let parameterized = false;
  let steps = 0;
  function addCase(method: string, notes: Notes) {
    const meta = notes.metadata;
    const suites = scopes.filter(scope => scope.kind === "suite");
    let parentId: string | null = null;
    if (meta?.parentId !== undefined) parentId = meta.parentId;
    else for (const suite of suites) {
      suite.item ??= add("suite", suite.notes.title!, parentId);
      suite.item.description ??= suite.notes.description ?? null;
      parentId = suite.item.id;
    }
    const item = add("case", notes.title || method, parentId, meta, method);
    if (!meta) {
      item.description = notes.description || null;
      if (notes.skipped || suites.some(suite => suite.notes.skipped)) item.status = "draft";
      item.tags = [...new Set([...suites.flatMap(suite => suite.notes.tags), ...notes.tags])];
    }
    return item;
  }
  function step(item: SyncItem, text: string) {
    if (!text.trim()) return;
    if (++steps > 25_000 || item.steps!.length >= 1000) fail("Too many steps. Select fewer tests.");
    item.steps!.push({ instruction: text.trim(), expectedResult: null });
  }

  for (const line of statements(file.content, python)) {
    const { depth, code, comment, literals } = line;
    while (scopes.length && depth <= scopes.at(-1)!.depth) scopes.pop();
    const parent = scopes.at(-1);
    const current = parent?.kind === "case" && !parent.notes.metadata ? parent.item : undefined;
    if (comment !== undefined) {
      if (comment.startsWith(titleMarker)) {
        if (pending.title !== undefined) fail(invalid);
        try { pending.title = JSON.parse(comment.slice(titleMarker.length)); } catch { fail(invalid); }
        if (typeof pending.title !== "string" || !pending.title.trim()) fail(invalid);
      } else if (comment.startsWith("testimprint:")) {
        if (pending.metadata) fail(invalid);
        pending.metadata = readMetadata(comment);
      } else if (current) {
        const instruction = /^step(?:\s+\d+)?\s*[:.)-]\s*(.+)/i.exec(comment);
        const expected = /^expect(?:ed)?(?: result)?\s*:\s*(.+)/i.exec(comment);
        if (instruction) step(current, instruction[1]);
        if (expected && current.steps!.length) current.steps!.at(-1)!.expectedResult = expected[1];
      } else if (!python && comment.startsWith("/")) {
        const doc = comment.slice(1).replace(/<\/?summary>/gi, "").trim();
        if (doc) pending.description = [pending.description, doc].filter(Boolean).join("\n");
      }
      continue;
    }
    if (scopes.length >= DEPTH + 2) fail("Test classes are nested too deeply.");
    const notes = pending;
    if (python && code.startsWith("@")) {
      if (/^@pytest\.fixture\b/.test(code)) notes.fixture = true;
      const mark = /^@(?:pytest\.)?mark\.(\w+)/.exec(code)?.[1];
      if (mark === "skip" || mark === "skipif") notes.skipped = true;
      else if (mark === "parametrize") parameterized = true;
      else if (mark) notes.tags.push(mark);
      if (/^@allure\.title\(\s*"0"\s*\)$/.test(code)) notes.title = literals[0];
      if (/^@allure\.description\(\s*"0"\s*\)$/.test(code)) notes.description = literals[0];
      continue;
    }
    pending = { tags: [] };
    if (current && python) {
      if (/^[rRuU]?"0"$/.test(code) && !current.description) current.description = literals[0].trim();
      const label = /\ballure\.step\(\s*"(\d+)"\s*\)/.exec(code);
      if (label) step(current, literals[Number(label[1])]);
    }

    let signature = code;
    let attributes = "";
    if (!python) {
      // Attribute lists can be multiline, stacked, qualified and contain arrays.
      let at = 0;
      while (code[at] === "[") {
        let level = 1;
        while (level && ++at < code.length) {
          if (code[at] === "[") level++;
          else if (code[at] === "]") level--;
        }
        while (/\s/.test(code[++at] ?? "")) { /* next attribute or signature */ }
      }
      attributes = code.slice(0, at);
      signature = code.slice(at);
      const first = (pattern: RegExp) => {
        const index = pattern.exec(attributes)?.[1];
        return index === undefined ? undefined : literals[Number(index)];
      };
      notes.title ??= first(/\b(?:DisplayName|TestName)\s*=\s*"(\d+)"/) ?? first(/\b(?:TestMethod|DataTestMethod)\s*\(\s*"(\d+)"/);
      notes.description ??= first(/\bDescription\s*(?:\(|=)\s*"(\d+)"/);
      notes.skipped = /\b(?:Ignore(?:Attribute)?|Explicit|Skip\s*=\s*")/.test(attributes);
      for (const tag of attributes.matchAll(category)) notes.tags.push(literals[Number(tag[1])]);
    }
    const className = (python ? /^class\s+(\w+)\b/ : /^(?:\w+\s+)*class\s+@?(\w+)\b/).exec(signature)?.[1];
    if (className) {
      if (python ? !signature.includes(":") : !line.opens) fail(invalid);
      if (python && (!className.startsWith("Test") || (parent && parent.kind !== "suite"))) {
        scopes.push({ depth, kind: "other", notes });
        continue;
      }
      notes.title ||= className;
      const meta = notes.metadata;
      const item = meta && add("suite", notes.title, meta.parentId ?? null, meta);
      scopes.push({ depth, kind: "suite", notes, item });
      continue;
    }
    if (python && /^(?:async\s+)?def\s+/.test(code)) {
      const declaration = /^(?:async\s+)?def\s+(\w+)\s*\(.*\)\s*(?:->.*)?\s*:/.exec(code);
      if (!declaration) throw new LocalSyncError(invalid);
      const method = declaration[1];
      const test = method.startsWith("test") && !notes.fixture && (!parent || parent.kind === "suite");
      if (notes.metadata && !test) fail(invalid);
      const item = test ? addCase(method, notes) : undefined;
      scopes.push({ depth, kind: test ? "case" : "other", notes, item });
      continue;
    }
    if (!python && frameworks[format].test.test(attributes)) {
      const method = /\b(\w+)\s*(?:<[\w,\s]+>)?\s*\(/.exec(signature)?.[1];
      if (!method || !parent || parent.kind !== "suite" || depth !== parent.depth + 1) throw new LocalSyncError(invalid);
      parameterized ||= /\b(?:Theory|TestCase|TestCaseSource|DataRow|DataTestMethod|DynamicData)(?:Attribute)?\b/.test(attributes);
      const item = addCase(method, notes);
      if (line.opens) scopes.push({ depth, kind: "case", notes, item });
      continue;
    }
    if (notes.metadata) fail(invalid);
  }
  if (pending.metadata || pending.title) fail(invalid);
  checkItems(items);
  const warnings = [];
  if (parameterized) warnings.push("Each parameterized test is imported once. Individual data rows stay in the source file.");
  if (!items.some(item => item.kind === "case")) warnings.push("No supported static test methods found. Check the selected framework.");
  return { items, warnings };
}

const safeLine = (value: string) => value.replace(/[\p{Cc}\u2028\u2029\ufffe\uffff]/gu,
  ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
const slug = (title: string) => title.replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 64) || "case";

// Only identifiers made from a fixed prefix, an ASCII slug and a unique
// ordinal can enter executable source. All user descriptions stay in comments.
export function writeNative(format: NativeFormat, items: SyncItem[]): string {
  if (!allowed(format)) fail("Choose a supported test framework.");
  checkItems(items);
  const py = format === "pytest";
  const comment = py ? "# " : "// ";
  const lines = [comment + "TestImprint skipped test scaffolds. Implement each case before enabling it.",
    py ? "import pytest" : "using " + frameworks[format].using + ";", ""];
  function note(item: SyncItem, indent: string) {
    lines.push(indent + comment + titleMarker + safeLine(JSON.stringify(item.title)),
      indent + comment + safeLine(metadata(item, { parentId: item.parentId })));
  }
  let ordinal = 0;
  const groups = new Map<string | null, SyncItem[]>();
  for (const item of items) {
    if (item.kind !== "case") continue;
    const list = groups.get(item.parentId) ?? [];
    list.push(item);
    groups.set(item.parentId, list);
  }
  function group(suite?: SyncItem) {
    const tests = groups.get(suite?.id ?? null) ?? [];
    if (!suite && !tests.length) return;
    const wrapper = !py || !!suite;
    const indent = wrapper ? "    " : "";
    if (suite) note(suite, "");
    if (format === "mstest") lines.push("[TestClass]");
    if (wrapper) {
      const name = "TestImprint_" + (suite ? slug(suite.title) + "_" + ++ordinal : "Root");
      lines.push(py ? "class " + name + ":" : "public class " + name + " {");
      if (py && !tests.length) lines.push("    pass");
    }
    for (const test of tests) {
      note(test, indent);
      const name = slug(test.title) + "_" + ++ordinal;
      if (py) lines.push(indent + '@pytest.mark.skip(reason="Implement this test")',
        indent + "def test_" + name + (suite ? "(self):" : "():"));
      else lines.push(indent + frameworks[format].skip, indent + "public void Case_" + name + "() {");
      for (const [index, step] of (test.steps ?? []).entries()) {
        lines.push(indent + "    " + comment + "Step " + (index + 1) + ": " + safeLine(step.instruction));
        if (step.expectedResult) lines.push(indent + "    " + comment + "Expected: " + safeLine(step.expectedResult));
      }
      if (py) lines.push(indent + '    raise NotImplementedError("Implement this test")', "");
      else lines.push(indent + "    throw new System.NotImplementedException();", indent + "}", "");
    }
    if (!py) lines.push("}", "");
  }
  group();
  for (const suite of items) if (suite.kind === "suite") group(suite);
  const output = lines.join("\n");
  if (Buffer.byteLength(output) > maxBytes) fail("The generated file exceeds 4 MiB. Select fewer cases.");
  return output;
}
