import ts from "typescript";
import type { LocalFormat, SyncFile, SyncItem } from "../../lib/sync";
import { catalogBuilder, children, DEPTH, fingerprint, key, LocalSyncError, metadata, readMetadata } from "./local-model";

type Declaration = {
  item: SyncItem; start: number; end: number; comment?: ts.CommentRange;
  insert?: number; alias: string; sourceSteps?: string;
  callStart: number; callEnd: number;
};
type Edit = { start: number; end: number; value: string };
const literal = (node?: ts.Node) => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node : undefined;
const quote = (str: string) => JSON.stringify(str).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029").replace(/</g, "\\u003c");
const comment = (item: SyncItem, sourceSteps?: string) => "/* " + metadata(item, { sourceSteps }) + " */";

function callName(call: ts.CallExpression) {
  const names: string[] = [];
  let node = call.expression;
  while (ts.isPropertyAccessExpression(node) && names.length < 4) {
    names.unshift(node.name.text);
    node = node.expression;
  }
  if (ts.isIdentifier(node)) names.unshift(node.text);
  else return [];
  return names;
}

function nativeSteps(node: ts.Node, playwright: boolean, alias: string) {
  const steps: string[] = [];
  function visit(current: ts.Node, depth: number) {
    if (depth > 100) throw new LocalSyncError("Spec nesting is too deep.");
    if (ts.isCallExpression(current)) {
      const [object, method, ...rest] = callName(current);
      const step = playwright ? object === alias && method === "step" && (!rest.length || rest.join(".") === "skip") : object === "cy" && method === "log" && !rest.length;
      const name = step && literal(current.arguments[0]);
      if (name && name.text.trim()) steps.push(name.text);
      if (steps.length > 1000) throw new LocalSyncError("A case can have at most 1,000 steps.");
    }
    ts.forEachChild(current, child => visit(child, depth + 1));
  }
  visit(node, 0);
  return steps;
}

function tags(call: ts.CallExpression): string[] {
  const details = call.arguments[1];
  if (!details || !ts.isObjectLiteralExpression(details)) return [];
  const found: string[] = [];
  for (const option of details.properties) {
    if (!ts.isPropertyAssignment(option) || !(ts.isIdentifier(option.name) || ts.isStringLiteral(option.name)) || !["tag", "tags"].includes(option.name.text)) continue;
    for (const entry of ts.isArrayLiteralExpression(option.initializer) ? option.initializer.elements : [option.initializer]) {
      const name = literal(entry)?.text;
      if (name) found.push(name);
    }
  }
  return found;
}

// Parse only the provided text. Never create a TypeScript Program, load an
// import, execute a callback, or evaluate an expression to infer a title.
export function parseSpec(format: LocalFormat, file: SyncFile) {
  const playwright = format === "playwright";
  const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, false);
  if ((source as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics?.length) throw new LocalSyncError("Invalid JavaScript or TypeScript. Fix syntax errors before syncing.");
  const aliases = new Set(["test"]);
  if (playwright) for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    const { name, namedBindings } = statement.importClause;
    if (name && literal(statement.moduleSpecifier)?.text === "@playwright/test") aliases.add(name.text);
    if (namedBindings && ts.isNamedImports(namedBindings)) {
      for (const entry of namedBindings.elements) if (entry.propertyName?.text === "test") aliases.add(entry.name.text);
    }
  }

  const { add, items } = catalogBuilder(file.path);
  const declarations: Declaration[] = [];
  let omitted = 0;
  function discover(node: ts.Node, parentId: string | null, skipped: boolean, depth: number) {
    if (depth > DEPTH) throw new LocalSyncError("Sync supports up to 12 suite levels.");
    if (ts.isBlock(node) || ts.isSourceFile(node)) {
      for (const statement of node.statements) discover(statement, parentId, skipped, depth);
      return;
    }
    if (ts.isExpressionStatement(node)) node = node.expression;
    if (!ts.isCallExpression(node)) {
      if (ts.isIterationStatement(node, false) || ts.isIfStatement(node)) omitted++;
      return;
    }
    const [alias, ...parts] = callName(node);
    if (!alias) return;
    const modifier = parts.join(".");
    const suite = playwright ? aliases.has(alias) && /^describe(?:\.(?:serial|parallel))?(?:\.(?:only|skip|fixme))?$/.test(modifier)
      : /^(?:x?describe|x?context)$/.test(alias) && /^(?:only|skip)?$/.test(modifier);
    const test = playwright ? aliases.has(alias) && /^(?:only|skip|fixme|fail)?$/.test(modifier)
      : /^(?:x?it|x?specify)$/.test(alias) && /^(?:only|skip)?$/.test(modifier);
    if (!suite && !test) {
      if (ts.isPropertyAccessExpression(node.expression) && ["forEach", "map"].includes(node.expression.name.text)) omitted++;
      return;
    }
    const last = node.arguments.at(-1);
    const callback = last && (ts.isArrowFunction(last) || ts.isFunctionExpression(last)) ? last.body : undefined;
    const title = literal(node.arguments[0]);
    const disabled = skipped || parts.includes("skip") || parts.includes("fixme") || (!playwright && alias.startsWith("x"));
    if (suite && !title && node.arguments.length === 1 && callback) return discover(callback, parentId, disabled, depth + 1);
    if (!title || (!callback && (suite || playwright))) { omitted++; return; }
    const comments = ts.getTrailingCommentRanges(file.content, title.end)?.filter(range =>
      range.kind === ts.SyntaxKind.MultiLineCommentTrivia && file.content.slice(range.pos + 2, range.end - 2).trim().startsWith("testimprint:"));
    if (comments && comments.length > 1) throw new LocalSyncError("Duplicate TestImprint sync comment on one declaration.");
    const range = comments?.[0];
    const meta = range ? readMetadata(file.content.slice(range.pos + 2, range.end - 2).trim()) : undefined;
    const item = add(suite ? "suite" : "case", title.text, parentId, meta);
    const declaration: Declaration = {
      item, start: title.getStart(source), end: title.end, comment: range, alias,
      callStart: node.getStart(source), callEnd: node.end,
    };
    declarations.push(declaration);
    if (suite && callback) {
      if (ts.isBlock(callback)) declaration.insert = callback.end - 1;
      discover(callback, item.id, disabled, depth + 1);
    } else {
      if (!meta?.status && (disabled || !callback)) item.status = "draft";
      if (!meta?.tags) item.tags = tags(node);
      const steps = callback ? nativeSteps(callback, playwright, alias) : [];
      declaration.sourceSteps = fingerprint(steps);
      // Manual edits are authoritative until the developer edits native step
      // labels. Preserve matching expectations without modifying test code.
      if (!meta?.steps || (meta.sourceSteps && meta.sourceSteps !== declaration.sourceSteps)) {
        item.steps = steps.map((instruction, i) => ({
          instruction, expectedResult: meta?.steps?.[i]?.instruction === instruction ? meta.steps[i].expectedResult : null,
        }));
      }
    }
  }
  discover(source, null, false, 0);
  return { items, declarations, omitted };
}

function renderNew(item: SyncItem, items: SyncItem[], playwright: boolean, alias: string, indent: string, newline: string): string {
  const title = quote(item.title) + " " + comment(item, item.kind === "case" ? fingerprint([]) : undefined);
  if (item.kind === "case") {
    return [
      `${indent}${playwright ? alias : "it"}.skip(${title}, ${playwright ? "async " : ""}() => {`,
      indent + '  throw new Error("TODO: Implement this test before removing .skip");',
      indent + "});",
    ].join(newline);
  }
  return [
    `${indent}${playwright ? alias + ".describe" : "describe"}(${title}, () => {`,
    ...children(items, item.id).map(child => renderNew(child, items, playwright, alias, indent + "  ", newline)),
    indent + "});",
  ].join(newline);
}

export function writeSpec(format: LocalFormat, file: SyncFile, declarations: Declaration[], items: SyncItem[]): string {
  const playwright = format === "playwright";
  const newline = file.content.includes("\r\n") ? "\r\n" : "\n";
  const current = new Map(declarations.map(entry => [key(entry.item), entry]));
  const desired = new Map(items.map(item => [key(item), item]));
  const additions = items.filter(item => !current.has(key(item)));
  const edits: Edit[] = [];
  for (const declaration of declarations) {
    const { item, start, end, comment: range, insert, alias, sourceSteps } = declaration;
    const next = desired.get(key(item));
    if (!next || next.parentId !== item.parentId) throw new LocalSyncError("Move or remove existing tests in your source editor before syncing. TestImprint cannot move or delete test code.");
    if (next.title !== item.title) edits.push({ start, end, value: quote(next.title) });
    const stamp = comment(next, sourceSteps);
    if (range) edits.push({ start: range.pos, end: range.end, value: stamp });
    else edits.push({ start: end, end, value: " " + stamp });
    if (item.kind !== "suite") continue;
    const nested = children(additions, item.id);
    if (!nested.length) continue;
    if (insert === undefined) throw new LocalSyncError("Use a block callback with braces to add tests to this suite.");
    const text = nested.map(child => renderNew(child, additions, playwright, alias, "  ", newline)).join(newline);
    edits.push({ start: insert, end: insert, value: newline + text + newline });
  }
  const roots = children(additions, null);
  if (roots.length) {
    if (file.content && !file.content.startsWith("// TestImprint skipped test scaffolds.")) throw new LocalSyncError("Create new top-level tests in a separate generated spec.");
    const header = file.content ? "" : "// TestImprint skipped test scaffolds." + newline + (playwright ? 'import { test } from "@playwright/test";' + newline : "");
    const value = header + newline + roots.map(item => renderNew(item, additions, playwright, "test", "", newline)).join(newline) + newline;
    edits.push({ start: file.content.length, end: file.content.length, value });
  }
  // Apply non-overlapping source spans, leaving imports, hooks, executable
  // bodies, unrelated comments, formatting, and line endings byte-for-byte.
  const pieces: string[] = [];
  let cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    if (edit.start < cursor) throw new LocalSyncError("Overlapping source edits. Download a fresh copy and try again.");
    pieces.push(file.content.slice(cursor, edit.start), edit.value);
    cursor = edit.end;
  }
  pieces.push(file.content.slice(cursor));
  return pieces.join("");
}
