import { SaxesParser } from "saxes";
import { isSoapRequest, soapEnvelopes, soapMediaType } from "../soap";
import type { ApiRequestDefinition, ApiStepResult } from "./types";

type Assertions = NonNullable<ApiRequestDefinition["assertions"]>;
type Name = { local: string; uri: string };
type Attribute = Name & { value: string };
type Element = Name & {
  children: Element[]; attributes: Attribute[]; texts: string[]; start: number; end: number;
};
type Document = { root: Element; text: string; hidden: boolean };
type Result = ApiStepResult["assertions"][number];
const nameToken = /^[a-zA-Z_][\w.-]*(?::[a-zA-Z_][\w.-]*)?/;
const invalidPath = "Unsupported XPath. Use / or //, names, *, [1], [@name='value'], @attribute or text().";
const fail = (message: string): never => { throw new Error(message); };

// Keep a single copy of descendant text. Offsets avoid repeatedly concatenating
// large subtrees when an assertion selects both parent and child elements.
export function parseApiXml(input: string, secrets: string[], sensitive: RegExp): Document {
  const stack: Element[] = [];
  const root: Element = { local: "", uri: "", attributes: [], children: [], texts: [], start: 0, end: 0 };
  let parent = root, count = 0, attributeCount = 0, totalAttributes = 0, size = 0, hidden = false;
  const attributes: string[] = [];
  const chunks: string[] = [];
  const parser = new SaxesParser({ xmlns: true, defaultXMLVersion: "1.0", forceXMLVersion: true });
  parser.on("error", () => fail("Expected a well-formed XML document."));
  parser.on("doctype", () => fail("Document types and entity declarations are not supported."));
  parser.on("processinginstruction", () => fail("XML processing instructions are not supported."));
  parser.on("xmldecl", declaration => {
    if (declaration.version !== "1.0" || (declaration.encoding && !/^(utf-?8|us-ascii)$/i.test(declaration.encoding))) {
      fail("Use XML 1.0 with UTF-8 encoding.");
    }
  });
  parser.on("opentagstart", () => {
    if (++count > 20_000 || stack.length >= 64) fail("XML exceeds the element or nesting limit.");
    attributeCount = 0;
  });
  parser.on("attribute", () => {
    if (++attributeCount > 128 || ++totalAttributes > 40_000) fail("XML exceeds the attribute limit.");
  });
  parser.on("opentag", tag => {
    const node: Element = { local: tag.local, uri: tag.uri, attributes: [], children: [], texts: [], start: size, end: size };
    if (sensitive.test(tag.local)) hidden = true;
    for (const attr of Object.values(tag.attributes)) {
      if (attr.uri === "http://www.w3.org/2000/xmlns/") continue;
      if (sensitive.test(attr.local)) hidden = true;
      attributes.push(attr.value);
      node.attributes.push({ local: attr.local, uri: attr.uri, value: attr.value });
    }
    parent.children.push(node);
    stack.push(parent);
    parent = node;
  });
  function addText(value: string) {
    if (parent === root || !value) return;
    if (chunks.length >= 40_000) fail("XML exceeds the text node limit.");
    chunks.push(value);
    parent.texts.push(value);
    size += value.length;
  }
  parser.on("text", addText);
  parser.on("cdata", addText);
  parser.on("closetag", () => {
    parent.end = size;
    parent = stack.pop()!;
  });
  parser.write(input).close();
  const text = chunks.join("");
  // Compare decoded content as well as the wire representation so entity
  // escaping and CDATA boundaries cannot expose known secrets in evidence.
  if (!hidden && secrets.length) {
    const values = attributes.join("\u0000");
    hidden = secrets.some(secret => !!secret && (text.includes(secret) || values.includes(secret) || input.includes(secret)));
  }
  return { root, text, hidden };
}

type Matcher = (name: Name) => boolean;
type Segment = {
  deep: boolean; matches: Matcher; kind: "element" | "attribute" | "text";
  position?: number; predicate?: (node: Element) => boolean;
};

// Compile only location paths. There is no script, extension function, external
// resource, or arbitrary predicate evaluation in this subset.
function parsePath(path: string, namespaces: Assertions["namespaces"]): Segment[] {
  if (typeof path !== "string" || !path || path.length > 512) return fail(invalidPath);
  let rest = path.trim();
  const segments: Segment[] = [];
  function matcher(token: string): Matcher {
    if (token === "*") return () => true;
    const [first, second] = token.split(":");
    if (!second) return node => node.local === first;
    const uri = first === "xml" ? "http://www.w3.org/XML/1998/namespace"
      : namespaces && Object.hasOwn(namespaces, first) ? namespaces[first] : undefined;
    if (!uri) return fail("Declare every XPath namespace prefix in the XML settings.");
    return node => node.local === second && node.uri === uri;
  }
  while (rest) {
    if (segments.length >= 32 || !rest.startsWith("/")) return fail(invalidPath);
    const deep = rest.startsWith("//");
    rest = rest.slice(deep ? 2 : 1);
    if (rest === "text()") return [...segments, { deep, matches: () => true, kind: "text" }];
    const attribute = rest.startsWith("@");
    if (attribute) rest = rest.slice(1);
    const token = rest.startsWith("*") ? "*" : nameToken.exec(rest)?.[0];
    if (!token) return fail(invalidPath);
    rest = rest.slice(token.length);
    const segment: Segment = { deep, matches: matcher(token), kind: attribute ? "attribute" : "element" };
    if (attribute && rest) return fail(invalidPath);
    if (rest.startsWith("[")) {
      const pos = /^\[([1-9]\d{0,5})\]/.exec(rest);
      const attr = /^\[@([a-zA-Z_][\w.-]*(?::[a-zA-Z_][\w.-]*)?)\s*=\s*(?:"([^"]*)"|'([^']*)')\]/.exec(rest);
      if (pos) {
        segment.position = Number(pos[1]);
        rest = rest.slice(pos[0].length);
      } else if (attr) {
        const matches = matcher(attr[1]);
        const value = attr[2] ?? attr[3];
        segment.predicate = node => node.attributes.some(a => matches(a) && a.value === value);
        rest = rest.slice(attr[0].length);
      } else return fail(invalidPath);
    }
    segments.push(segment);
  }
  if (!segments.length) return fail(invalidPath);
  return segments;
}

export function validateXmlChecks(assertions: Assertions): void {
  const { xml, namespaces, soapFault } = assertions;
  if (soapFault !== undefined && soapFault !== "reject" && soapFault !== "expect") fail("Invalid SOAP Fault expectation.");
  if (namespaces !== undefined) {
    if (!namespaces || typeof namespaces !== "object" || Array.isArray(namespaces) || Object.keys(namespaces).length > 16) {
      fail("Use an object with at most 16 XML namespace prefixes.");
    }
    for (const [name, value] of Object.entries(namespaces)) {
      if (!/^[a-zA-Z_][\w.-]{0,63}$/.test(name) || /^(?:xmlns|xml|__proto__|constructor|prototype)$/i.test(name) ||
          typeof value !== "string" || !value || value.length > 2048 || /\s/.test(value)) fail("Invalid XML namespace prefix or URI.");
    }
  }
  if (xml === undefined) return;
  if (!Array.isArray(xml) || xml.length > 25) fail("At most 25 XPath assertions are supported.");
  for (const item of xml) {
    if (!item || !["exists", "equals", "contains"].includes(item.operator) ||
        ((item.operator !== "exists" || item.value !== undefined) && (typeof item.value !== "string" || item.value.length > 8192)) ||
        (item.operator === "contains" && !item.value)) fail("Invalid XPath assertion or expected value.");
    parsePath(item.path, namespaces);
  }
}

function matchesPath(doc: Document, segments: Segment[], test: (text: string) => boolean): boolean {
  let selected = new Set([doc.root]);
  for (const step of segments) {
    // Union descendant-or-self scopes before taking the child axis, including
    // for //item[1] where the position is relative to each individual parent.
    if (step.deep) for (const node of selected) for (const child of node.children) selected.add(child);
    const next = new Set<Element>();
    for (const node of selected) {
      if (step.kind === "text") {
        if (node.texts.some(test)) return true;
      } else if (step.kind === "attribute") {
        if (node.attributes.some(a => step.matches(a) && test(a.value))) return true;
      } else {
        let index = 0;
        for (const child of node.children) {
          if (!step.matches(child) || (step.predicate && !step.predicate(child))) continue;
          if (step.position && ++index !== step.position) continue;
          next.add(child);
          if (step.position) break;
        }
      }
    }
    if (!next.size) return false;
    selected = next;
  }
  for (const node of selected) if (test(doc.text.slice(node.start, node.end))) return true;
  return false;
}

/** Append verdicts and return true when the raw response must be withheld from evidence. */
export function checkXmlResponse(
  request: ApiRequestDefinition, text: string, contentType: string | undefined, secrets: string[],
  sensitive: RegExp, interpolate: (input: string) => string, results: Result[],
): boolean {
  const { xml = [], namespaces, soapFault } = request.assertions ?? {};
  const required = !!soapFault || isSoapRequest(request) || soapMediaType(contentType);
  const candidate = text.trimStart().startsWith("<") && text.includes("Envelope");
  if (!required && !xml.length && !candidate && !/^(?:application|text)\/(?:[\w.-]+\+)?xml(?:\s*;|$)/i.test(contentType ?? "")) return false;
  let doc: Document;
  try { doc = parseApiXml(text, secrets, sensitive); }
  catch (error) {
    if (required || xml.length || (candidate && Array.from(soapEnvelopes).some(uri => text.includes(uri)))) {
      results.push({ label: required ? "SOAP envelope" : "XML response", passed: false,
        message: error instanceof Error ? error.message : "Could not parse XML." });
    }
    return true;
  }
  const envelope = doc.root.children[0];
  const soap = envelope.local === "Envelope" && soapEnvelopes.has(envelope.uri);
  if (soap || required) {
    const inside = (node: Name, local: string) => node.local === local && node.uri === envelope.uri;
    const bodies = envelope.children.filter(node => inside(node, "Body"));
    if (!soap || bodies.length !== 1) {
      results.push({ label: "SOAP envelope", passed: false, message: "Expected a SOAP 1.1 or 1.2 envelope with one Body." });
    } else {
      const faults = bodies[0].children.filter(node => inside(node, "Fault"));
      const expected = soapFault === "expect";
      const passed = expected ? faults.length === 1 && bodies[0].children.length === 1 : !faults.length;
      results.push({ label: expected ? "SOAP Fault expected" : passed ? "No SOAP Fault" : "Unexpected SOAP Fault", passed,
        ...(!passed && { message: expected ? "Expected a single SOAP Fault in the Body." : "The service returned a SOAP Fault." }) });
    }
  }
  for (const [i, item] of xml.entries()) {
    const value = interpolate(item.value ?? "");
    const label = "XPath " + (i + 1) + " · " + item.operator;
    if (item.operator !== "exists" && (value.includes("{{") || (item.operator === "contains" && !value))) {
      results.push({ label, passed: false, message: "Expected value is empty or contains unresolved variables." });
      continue;
    }
    const passed = matchesPath(doc, parsePath(item.path, namespaces), actual =>
      item.operator === "exists" || (item.operator === "equals" ? actual === value : actual.includes(value)));
    results.push({ label, passed, ...(!passed && { message: "No matching XML node satisfied the check." }) });
  }
  return doc.hidden;
}
