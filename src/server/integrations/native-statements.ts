import { LocalSyncError } from "./local-model";

const malformed = () => new LocalSyncError("Unterminated string, comment or unbalanced delimiters. Check the test source.");
type Statement = { depth: number; code: string; literals: string[]; comment?: string; opens?: boolean };

// Replace literals with indexed tokens before looking at declarations. In
// particular a multiline string containing test-shaped code is never scanned
// again as source, and comments cannot introduce methods or decorators.
export function* statements(input: string, python: boolean): Generator<Statement> {
  const source = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const tokens = python ? /#|["']|[()[\]{}]|\n/g : /#|\/\/|\/\*|["']|[()[\]{};]|\n/g;
  let code = "", literals: string[] = [], from = 0, depth = 0, hasCode = false;
  function append(text: string) {
    if (code.length + text.length > 128 * 1024) throw new LocalSyncError("Test statement is too long.");
    if (!hasCode && text.trim()) hasCode = true;
    code += text;
  }
  const delimiters: string[] = [];
  const openers = "([{", closers = ")]}";
  function flush(opens = false): Statement {
    const indent = python ? code.match(/^[ \t]*/)![0].replace(/\t/g, "        ").length : depth;
    const result = { depth: indent, code: code.trim(), literals, opens };
    code = "";
    hasCode = false;
    literals = [];
    return result;
  }
  for (let match; (match = tokens.exec(source)); from = tokens.lastIndex) {
    const token = match[0];
    append(source.slice(from, match.index));
    if (token === "#" || token === "//") {
      const end = source.indexOf("\n", tokens.lastIndex);
      const comment = source.slice(tokens.lastIndex, end < 0 ? source.length : end).trim();
      if (!hasCode && !delimiters.length && (python || token === "//")) yield { ...flush(), comment };
      tokens.lastIndex = end < 0 ? source.length : end;
    } else if (token === "/*") {
      const end = source.indexOf("*/", tokens.lastIndex);
      if (end < 0) throw malformed();
      tokens.lastIndex = end + 2;
      code += " ";
    } else if (token === '"' || token === "'") {
      const verbatim = !python && (code.endsWith("@") || code.endsWith("@$"));
      const triple = !verbatim && (python || token === '"') && source.startsWith(token.repeat(3), match.index);
      let delimiter = triple ? token.repeat(3) : token;
      if (!python && triple) {
        while (delimiter.length < 32 && source[match.index + delimiter.length] === token) delimiter += token;
      }
      const start = match.index + delimiter.length;
      let end = start;
      while (end < source.length) {
        if (verbatim && source.startsWith('""', end)) { end += 2; continue; }
        if (source.startsWith(delimiter, end)) break;
        if (source[end] === "\n" && !verbatim && !triple) throw malformed();
        end += source[end] === "\\" && !verbatim && !(triple && !python) ? 2 : 1;
      }
      if (end >= source.length) throw malformed();
      const raw = source.slice(start, end);
      if (verbatim) code = code.slice(0, -1);
      const text = verbatim ? raw.replaceAll('""', '"') : raw.replace(/\\(["'\\nrt])/g, (_, ch: string) =>
        ch === "n" ? "\n" : ch === "r" ? "\r" : ch === "t" ? "\t" : ch);
      append('"' + literals.length + '"');
      literals.push(text);
      tokens.lastIndex = end + delimiter.length;
    } else if (token === "\n") {
      if (!hasCode && !delimiters.length) { code = ""; continue; }
      if (python && !delimiters.length && !code.endsWith("\\")) yield flush();
      else code = (python && code.endsWith("\\") ? code.slice(0, -1) : code) + " ";
    } else if (!python && !delimiters.length && "{};".includes(token)) {
      if (token === "}" && code.trim()) throw malformed();
      const statement = flush(token === "{");
      if (statement.code) yield statement;
      if (token === "}") depth--;
      if (token === "{") depth++;
      if (depth < 0) throw malformed();
    } else {
      const index = openers.indexOf(token);
      if (index >= 0) delimiters.push(closers[index]);
      else if (closers.includes(token) && delimiters.pop() !== token) throw malformed();
      append(token);
    }
    if (depth + delimiters.length > 128 || literals.length > 4096) throw new LocalSyncError("Test source is too deeply nested or complex.");
  }
  append(source.slice(from));
  if (depth || delimiters.length || (!python && code.trim())) throw malformed();
  if (code.trim()) yield flush();
}
