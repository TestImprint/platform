import { SaxesParser, type SaxesTagNS } from "saxes";
import type { FlowStep } from "./runner/types";

const WSDL = "http://schemas.xmlsoap.org/wsdl/";
const XSD = "http://www.w3.org/2001/XMLSchema";
const SOAP11 = WSDL + "soap/";
const SOAP12 = WSDL + "soap12/";
const fileLimit = 2 * 1024 * 1024;
const encoder = new TextEncoder();

type Element = { tag: SaxesTagNS; parent?: Element; children: Element[] };
const fail = (message: string): never => { throw new Error(message); };
const is = (node: Element, ns: string, local: string) => node.tag.uri === ns && node.tag.local === local;
const attr = (node: Element, key: string) => node.tag.attributes[key]?.value;
const children = (node: Element, ns: string, local: string) => node.children.filter(child => is(child, ns, local));
function one(nodes: Element[], kind: string) {
  if (nodes.length !== 1) fail(`WSDL needs one unambiguous ${kind}.`);
  return nodes[0];
}
function name(raw?: string) {
  if (!raw || !/^[a-zA-Z_][a-zA-Z_0-9.-]{0,127}$/.test(raw)) throw new Error("Missing or unsupported WSDL name.");
  return raw;
}

function readDocument(text: string) {
  if (text.length > fileLimit || encoder.encode(text).length > fileLimit) fail("Import is limited to 2MB.");
  const parser = new SaxesParser({ xmlns: true, defaultXMLVersion: "1.0", forceXMLVersion: true });
  const stack: Element[] = [];
  let root: Element | undefined;
  let count = 0;
  parser.on("error", () => fail("Malformed WSDL XML."));
  parser.on("doctype", () => fail("WSDL document types and entity declarations are forbidden."));
  parser.on("processinginstruction", () => fail("WSDL processing instructions are forbidden."));
  parser.on("xmldecl", declaration => {
    if (declaration.version !== "1.0" || (declaration.encoding && !/^(utf-?8|us-ascii)$/i.test(declaration.encoding))) fail("Use XML 1.0 with UTF-8 encoding.");
  });
  parser.on("opentag", tag => {
    const attributes = Object.values(tag.attributes);
    if (++count > 20000 || stack.length >= 48 || attributes.length > 96 || attributes.some(a => a.value.length > 8192)) {
      fail("WSDL exceeds the XML complexity limit.");
    }
    const node: Element = { tag, parent: stack.at(-1), children: [] };
    if (is(node, WSDL, "import") || (tag.uri === XSD && ["include", "import", "redefine"].includes(tag.local) && attr(node, "schemaLocation") !== undefined)) {
      fail("External WSDL or schema references are unsupported. Use a self-contained WSDL.");
    }
    if (node.parent) node.parent.children.push(node);
    else root = node;
    stack.push(node);
  });
  parser.on("closetag", () => { stack.pop(); });
  parser.write(text).close();
  if (!root || !is(root, WSDL, "definitions")) throw new Error("Choose a WSDL 1.1 definitions document.");
  return root;
}

// Resolve QNames where they appear. WSDL and its embedded schemas can redeclare prefixes.
function resolve(node: Element, key: string) {
  const ref = attr(node, key);
  if (!ref || ref.length > 257) throw new Error(`Missing or unsupported WSDL ${key} reference.`);
  const colon = ref.indexOf(":");
  const prefix = colon < 0 ? "" : name(ref.slice(0, colon));
  const local = name(ref.slice(colon + 1));
  for (let scope: Element | undefined = node; scope; scope = scope.parent) {
    const ns = scope.tag.ns[prefix];
    if (ns !== undefined) return { ns, local };
  }
  if (prefix) fail("Unknown WSDL namespace prefix.");
  return { ns: "", local };
}

function endpoint(location: string, override: string) {
  const url = override || location;
  const invalid = "Choose a valid HTTP(S) SOAP endpoint without embedded credentials.";
  if (!url || url.length > 8192 || /[\s\\#]/.test(url)) fail(invalid);
  if (override && (/^\/(?!\/)/.test(url) || /^\{\{[\w.-]+\}\}(?:\/|$)/.test(url))) return url;
  if (!/^https?:\/\//i.test(url) || (!override && url.includes("{{"))) fail(invalid);
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error(invalid); }
  if (parsed.username || parsed.password) fail(invalid);
  return url;
}

function envelopeBuilder(root: Element) {
  const schemas = children(root, WSDL, "types").flatMap(types => children(types, XSD, "schema"));
  const elements = new Map<string, Element>();
  const types = new Map<string, Element>();
  for (const schema of schemas) {
    const ns = attr(schema, "targetNamespace") || "";
    if (ns.length > 2048 || ns.includes("{{") || /\s/.test(ns)) fail("Invalid schema namespace.");
    for (const child of schema.children) {
      if (child.tag.uri !== XSD || !["element", "complexType", "simpleType"].includes(child.tag.local)) continue;
      const key = ns + "#" + name(attr(child, "name"));
      const index = child.tag.local === "element" ? elements : types;
      if (index.has(key)) fail("Ambiguous XML schema declaration.");
      index.set(key, child);
    }
  }
  const lookup = (node: Element, key: string) => {
    const { ns, local } = resolve(node, key);
    if (key === "type" && ns === XSD) return;
    return (key === "type" ? types : elements).get(ns + "#" + local) ?? fail("Missing inline schema declaration for " + local + ".");
  };

  // A small file can reference a nested type many times. Bound the expanded tree as well.
  let remaining = 25000;
  return (parts: Element[], version12: boolean) => {
    const prefixes = new Map<string, string>();
    const variables = new Map<string, number>();
    const render = (element: Element, depth: number): string => {
      if (depth > 16 || --remaining < 0) fail("Recursive or excessively large SOAP request schema.");
      if (attr(element, "maxOccurs") === "0") return "";
      if (Number(attr(element, "minOccurs") || 1) > 1) fail("Multiple required copies of a schema field are unsupported.");
      if (attr(element, "ref")) element = lookup(element, "ref")!;
      const field = name(attr(element, "name"));
      let schema = element;
      while (schema.parent && !is(schema, XSD, "schema")) schema = schema.parent;
      const qualified = schema === element.parent || (attr(element, "form") || attr(schema, "elementFormDefault")) === "qualified";
      const ns = qualified ? attr(schema, "targetNamespace") || "" : "";
      if (ns && !prefixes.has(ns)) prefixes.set(ns, "m" + (prefixes.size + 1));
      const tag = ns ? prefixes.get(ns) + ":" + field : field;
      const type = attr(element, "type") ? lookup(element, "type") : children(element, XSD, "complexType")[0];
      let value = "";
      if (type && is(type, XSD, "complexType")) {
        for (const group of type.children) {
          if (is(group, XSD, "annotation")) continue;
          if (!is(group, XSD, "sequence") && !is(group, XSD, "all")) fail("SOAP inputs support simple fields, sequences and all groups only.");
          for (const child of group.children) {
            if (is(child, XSD, "annotation")) continue;
            if (!is(child, XSD, "element")) fail("Only element fields are supported in SOAP input groups.");
            value += render(child, depth + 1);
          }
        }
      } else {
        let variable = field;
        let suffix = variables.get(field) ?? 1;
        while (variables.has(variable)) variable = field + "_" + ++suffix;
        variables.set(field, suffix);
        variables.set(variable, 1);
        value = "{{" + variable + "}}";
      }
      return "<" + tag + ">" + value + "</" + tag + ">";
    };
    const body = parts.map(part => render(lookup(part, "element")!, 1)).join("");
    const uri = version12 ? "http://www.w3.org/2003/05/soap-envelope" : "http://schemas.xmlsoap.org/soap/envelope/";
    const declarations = Array.from(prefixes, ([ns, prefix]) => ' xmlns:' + prefix + '="' + ns.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;") + '"').join("");
    return `<soap:Envelope xmlns:soap="${uri}"${declarations}>\n  <soap:Body>${body}</soap:Body>\n</soap:Envelope>`;
  };
}

/** Resolve local document/literal ports. Importing never contacts the service or a schema URL. */
export function importWsdl(text: string, baseUrl = ""): FlowStep[] {
  const root = readDocument(text);
  const envelope = envelopeBuilder(root);
  const resolveComponent = (source: Element, field: string, kind: string) => {
    const { ns, local } = resolve(source, field);
    if (ns !== (attr(root, "targetNamespace") || "")) fail("Only references to local WSDL components are supported.");
    return one(children(root, WSDL, kind).filter(node => attr(node, "name") === local), kind);
  };
  const steps: FlowStep[] = [];
  let total = 0;
  const ports = children(root, WSDL, "service").flatMap(service => children(service, WSDL, "port"));
  if (ports.length > 250) fail("WSDL is limited to 250 service ports.");
  for (const port of ports) {
    const binding = resolveComponent(port, "binding", "binding");
    const soapBindings = binding.children.filter(node => is(node, SOAP11, "binding") || is(node, SOAP12, "binding"));
    if (!soapBindings.length) continue; // A service can also publish unrelated HTTP GET/POST ports.
    const soap = one(soapBindings, "SOAP binding");
    const ns = soap.tag.uri;
    const version12 = ns === SOAP12;
    const transport = attr(soap, "transport");
    if (transport && !["http://schemas.xmlsoap.org/soap/http", "http://www.w3.org/2003/05/soap/bindings/HTTP/"].includes(transport)) fail("Only SOAP over HTTP is supported.");
    const address = children(port, ns, "address");
    const url = endpoint(address.length ? attr(one(address, "service address"), "location") || "" : "", baseUrl.trim());
    const portType = resolveComponent(binding, "type", "portType");
    const operations = children(portType, WSDL, "operation");
    for (const operation of children(binding, WSDL, "operation")) {
      if (steps.length >= 250) fail("Import is limited to 250 requests.");
      const title = name(attr(operation, "name"));
      const descriptor = one(children(operation, ns, "operation"), "SOAP operation");
      const input = one(children(operation, WSDL, "input"), "operation input");
      const bodySpec = one(children(input, ns, "body"), "SOAP input body");
      const style = attr(descriptor, "style") || attr(soap, "style") || "document";
      if (style !== "document" || attr(bodySpec, "use") !== "literal" || children(input, ns, "header").length) {
        fail("Only document/literal SOAP inputs without custom SOAP headers are supported.");
      }
      const action = attr(descriptor, "soapAction") || "";
      if (action.length > 2048 || /[^!-~]|["\\{}]/.test(action) || (!action && /^(true|1)$/.test(attr(descriptor, "soapActionRequired") || ""))) fail("Invalid or missing SOAP action.");
      const headers: Record<string, string> = version12
        ? { "Content-Type": 'application/soap+xml; charset=utf-8' + (action ? '; action="' + action + '"' : "") }
        : { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '"' + action + '"' };
      const abstract = one(operations.filter(node => attr(node, "name") === title), "port type operation");
      const message = resolveComponent(one(children(abstract, WSDL, "input"), "input message"), "message", "message");
      const parts = children(message, WSDL, "part");
      const selected = attr(bodySpec, "parts")?.trim().split(/\s+/).filter(Boolean);
      if (parts.length > 250 || (selected && (selected.length > parts.length || new Set(selected).size !== selected.length))) fail("Invalid or excessive message parts.");
      const bodyParts = selected === undefined ? parts : selected.map(key => one(parts.filter(part => attr(part, "name") === key), "message part"));
      const body = envelope(bodyParts, version12);
      const size = encoder.encode(body).length;
      total += size + url.length + action.length;
      if (size > 1024 * 1024 || total > fileLimit) fail("Generated SOAP requests exceed the size limit.");
      steps.push({
        id: crypto.randomUUID(), action: "api", selector: "", tag_name: "", timestamp: Date.now(), url, source: "api-import",
        text_content: `${title} · ${name(attr(port, "name"))} (SOAP ${version12 ? "1.2" : "1.1"})`,
        api: { method: "POST", url, headers, body, assertions: { soapFault: "reject" } },
      });
    }
  }
  if (!steps.length) fail("No SOAP 1.1 or 1.2 operations found. Include service ports and bindings in a single WSDL 1.1 file.");
  return steps;
}
