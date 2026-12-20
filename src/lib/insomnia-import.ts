import { encodePair, type CollectionRequest, type Pair } from "./collection-request";

type Item = Record<string, unknown>;
export type InsomniaRequest = CollectionRequest;

const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const scriptsWarning = "Insomnia scripts are not imported or run. Review any checks and setup they performed.";
const authWarning = "Authentication is omitted. Configure credentials using environment secrets.";
const skippedWarning = "Skipped unsupported or incomplete requests. Only HTTP requests can be imported.";
const omittedBody = "File uploads, multipart and unsupported bodies are omitted. Review this request before running it.";
const item = (value: unknown): Item =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Item : {};
const str = (value: unknown) => typeof value === "string" ? value : "";

function pairs(value: unknown, warnings: Set<string>): Pair[] {
  if (!Array.isArray(value)) return [];
  if (value.length > 1000) throw new Error("Too many Insomnia request fields.");
  const result: Pair[] = [];
  for (const field of value) {
    const pair = item(field);
    if (pair.disabled || pair.enabled === false) continue;
    const name = str(pair.name).trim();
    if (!name || (pair.value != null && !["string", "number", "boolean"].includes(typeof pair.value))) {
      warnings.add("Some unnamed or invalid fields were omitted.");
      continue;
    }
    result.push({ name, value: String(pair.value ?? "") });
  }
  return result;
}

function readBody(request: Item, method: string, headers: Pair[], warnings: Set<string>): string | undefined {
  const body = item(request.body);
  const mimeType = str(body.mimeType).trim();
  const type = mimeType.split(";")[0].trim().toLowerCase();
  const fields = Array.isArray(body.params) ? body.params : [];
  let text = str(body.text);
  if (body.fileName || type.startsWith("multipart/") ||
      fields.some(field => item(field).fileName || item(field).type === "file")) {
    warnings.add(omittedBody);
    return;
  }
  if (fields.length) {
    if (type !== "application/x-www-form-urlencoded") {
      warnings.add(omittedBody);
      return;
    }
    text = pairs(fields, warnings).map(encodePair).join("&");
  }
  if (!text) {
    if (body.text != null && typeof body.text !== "string") warnings.add(omittedBody);
    return;
  }
  if (method === "GET" || method === "HEAD") {
    warnings.add("This method does not support a request body. The body was omitted.");
    return;
  }
  const header = headers.find(h => h.name.toLowerCase() === "content-type");
  if (type === "application/x-www-form-urlencoded" && header && !/x-www-form-urlencoded/i.test(header.value)) {
    warnings.add("Conflicting form content type. The body was omitted.");
    return;
  }
  if (type === "application/graphql") {
    // Insomnia stores the GraphQL JSON envelope as text under a special MIME type.
    let parsed: Item;
    try { parsed = item(JSON.parse(text)); } catch { parsed = {}; }
    if (typeof parsed.query !== "string") text = JSON.stringify({ query: text });
    if (!header) headers.push({ name: "Content-Type", value: "application/json" });
    else if (header.value.toLowerCase() === type) header.value = "application/json";
  } else if (!header && mimeType) {
    headers.push({ name: "Content-Type", value: mimeType });
  }
  return text;
}

// v4 stores a flat resource graph. Build a tree in two passes because a
// request may appear before its parent. Never follow unbounded parent chains.
function legacyTree(resources: unknown[], warnings: Set<string>) {
  const folders = new Map<string, Item[]>();
  const roots: Item[] = [];
  const nodes: Item[] = [];
  for (const value of resources) {
    const node = item(value);
    if (node._type === "workspace" || node._type === "request_group") {
      const id = str(node._id);
      if (!id || folders.has(id)) throw new Error("Invalid or duplicate Insomnia folder ID.");
      const children: Item[] = [];
      folders.set(id, children);
      nodes.push({ ...node, children });
    } else if (node._type === "request") {
      nodes.push(node);
    } else if (node._type === "unit_test" || node._type === "unit_test_suite") {
      warnings.add(scriptsWarning);
    } else if (str(node._type).endsWith("_request")) {
      warnings.add(skippedWarning);
    }
  }
  for (const node of nodes) {
    const parent = node._type === "workspace" ? undefined : folders.get(str(node.parentId));
    (parent ?? roots).push(node);
  }
  return { roots, count: nodes.length };
}

/** Intermediate data for convertRequest only. It removes sensitive fields and
 * reads afterResponse for literal status assertions without running scripts. */
export function insomniaRequests(document: Item): { requests: InsomniaRequest[]; warnings: string[] } | null {
  const legacy = document.__export_format === 4 && (document._type === "export" || !document._type);
  if (!legacy && !/^(?:collection|spec)\.insomnia\.rest\/5\.0$/.test(str(document.type))) return null;
  const source = legacy ? document.resources : document.collection;
  if (!Array.isArray(source)) throw new Error("Choose an Insomnia collection with HTTP requests.");
  if (source.length > 5000) throw new Error("This Insomnia file contains too many resources.");

  const requests: InsomniaRequest[] = [];
  const warnings = new Set<string>();
  if (Array.isArray(document.testSuites) && document.testSuites.length) warnings.add(scriptsWarning);
  const tree = legacy ? legacyTree(source, warnings) : null;
  let visited = 0;

  function options(node: Item, inherited: Pair[], notes: Set<string>) {
    if (node.preRequestScript || node.afterResponseScript || Object.keys(item(node.scripts)).length) {
      notes.add(scriptsWarning);
    }
    const auth = item(node.authentication);
    if (Object.keys(auth).length && auth.type !== "none") notes.add(authWarning);
    const own = pairs(node.headers, notes);
    const names = new Set(own.map(h => h.name.toLowerCase()));
    const headers = inherited.filter(h => !names.has(h.name.toLowerCase())).concat(own);
    if (headers.length > 1000) throw new Error("Too many inherited Insomnia headers.");
    return headers;
  }

  function visit(items: unknown[], folder: string, inherited: Pair[], depth: number) {
    if (depth > 15) throw new Error("Collection folders are too deep.");
    if (items.length > 5000) throw new Error("This Insomnia file contains too many resources.");
    const nodes = items.map(item);
    const sortKey = (node: Item) => {
      const key = legacy ? node.metaSortKey : item(node.meta).sortKey;
      return typeof key === "number" ? key : 0;
    };
    nodes.sort((a, b) => sortKey(a) - sortKey(b));
    for (const node of nodes) {
      if (++visited > 5000) throw new Error("This Insomnia file contains too many resources.");
      const name = str(node.name).trim();
      if (Array.isArray(node.children) && (!legacy || node._type !== "request")) {
        const path = legacy && node._type === "workspace" ? folder : [folder, name || "Untitled folder"].filter(Boolean).join(" / ");
        if (path.length > 2048) throw new Error("An Insomnia folder path is too long.");
        visit(node.children, path, options(node, inherited, warnings), depth + 1);
        continue;
      }
      const method = str(node.method).trim().toUpperCase();
      const url = str(node.url).trim();
      if (!url || !methods.has(method)) {
        warnings.add(skippedWarning);
        continue;
      }
      if (requests.length >= 250) throw new Error("Import is limited to 250 requests.");
      const notes = new Set<string>();
      const headers = options(node, inherited, notes).map(h => ({ ...h }));
      const params = pairs(node.parameters, notes);
      const body = readBody(node, method, headers, notes);
      if (Array.isArray(node.pathParameters) && node.pathParameters.length) {
        notes.add("Path parameter values are omitted. Review URL placeholders before running.");
      }
      const afterResponse = str(legacy ? node.afterResponseScript : item(node.scripts).afterResponse);
      requests.push({
        name: name || "Imported request", folder, method, url, headers, params, body,
        warnings: [...notes], ...(afterResponse ? { afterResponse } : {}),
      });
    }
  }
  visit(tree?.roots ?? source, "", options(document, [], warnings), 0);
  if (tree && tree.count !== visited) throw new Error("Insomnia collection contains circular folder links.");
  return { requests, warnings: [...warnings] };
}
