import {
  encodePair,
  type CollectionRequest,
  type Pair,
} from "./collection-request";

type Item = Record<string, unknown>;
const object = (value: unknown): Item =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Item)
    : {};
const string = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown) =>
  Array.isArray(value) ? value.map(object) : [];

function pairs(value: unknown): Pair[] {
  return list(value).flatMap((p) =>
    p.disabled !== true && string(p.key)
      ? [{ name: string(p.key), value: String(p.value ?? "") }]
      : [],
  );
}

function readUrl(input: unknown) {
  const detail = object(input);
  let url = string(input) || string(detail.raw);
  if (!url) {
    const host = Array.isArray(detail.host)
      ? detail.host.map(string).join(".")
      : string(detail.host);
    const path = Array.isArray(detail.path)
      ? detail.path.map(string).join("/")
      : string(detail.path);
    const protocol = string(detail.protocol);
    if (host || path)
      url =
        (protocol ? protocol + "://" : "") +
        host +
        (detail.port ? ":" + String(detail.port) : "") +
        (path ? "/" + path.replace(/^\/+/, "") : "");
  }
  // The raw representation may still contain disabled parameters.
  const hasQuery = Array.isArray(detail.query) && detail.query.length > 0;
  return {
    url: hasQuery ? url.split(/[?#]/, 1)[0] : url,
    params: pairs(detail.query),
  };
}

function readBody(input: unknown, headers: Pair[], warnings: string[]) {
  const body = object(input);
  if (!body.mode || body.disabled) return;
  const contentType = (value: string) => {
    if (!headers.some((h) => h.name.toLowerCase() === "content-type"))
      headers.push({ name: "Content-Type", value });
  };
  if (body.mode === "raw" && typeof body.raw === "string") {
    const language = object(object(body.options).raw).language;
    if (language === "json") contentType("application/json");
    if (language === "xml") contentType("application/xml");
    return body.raw;
  }
  if (body.mode === "urlencoded") {
    contentType("application/x-www-form-urlencoded");
    return pairs(body.urlencoded).map(encodePair).join("&");
  }
  if (body.mode === "graphql") {
    const graph = object(body.graphql);
    try {
      const variables =
        typeof graph.variables === "string"
          ? JSON.parse(graph.variables || "{}")
          : graph.variables;
      if (typeof graph.query === "string") {
        contentType("application/json");
        return JSON.stringify({ query: graph.query, variables });
      }
    } catch {
      /* Do not include raw content in the error. */
    }
  }
  warnings.push(
    "This body format could not be converted. Review the request before running.",
  );
}

export function postmanRequests(document: Item) {
  const warnings = new Set<string>();
  const requests: CollectionRequest[] = [];
  const automation =
    "Collection scripts, variables and authentication settings are not imported. Review the request setup.";
  function visit(parent: Item, path: string[], depth: number) {
    if (depth > 15) throw new Error("Collection folders are too deep.");
    if (parent.auth || parent.event || parent.variable)
      warnings.add(automation);
    for (const entry of list(parent.item)) {
      const name = string(entry.name).trim().slice(0, 240);
      if (Array.isArray(entry.item)) {
        visit(entry, [...path, name || "Untitled folder"], depth + 1);
        continue;
      }
      const req =
        typeof entry.request === "string"
          ? { url: entry.request }
          : object(entry.request);
      const { url, params } = readUrl(req.url);
      if (!url || req.disabled) {
        warnings.add(
          "Requests with missing URLs or disabled requests were skipped.",
        );
        continue;
      }
      const notes: string[] = [];
      const headers = pairs(req.header);
      if (typeof req.header === "string")
        notes.push("Raw header blocks were omitted. Review the headers.");
      const events = list(entry.event).filter((e) => !e.disabled);
      if (req.auth || events.some((e) => e.listen !== "test") || entry.variable)
        notes.push(automation);
      const afterResponse = events
        .filter((e) => e.listen === "test")
        .map((e) => {
          const exec = object(e.script).exec;
          return Array.isArray(exec)
            ? exec.map(string).join("\n")
            : string(exec);
        })
        .join("\n");
      if (requests.length >= 250)
        throw new Error("Import is limited to 250 requests.");
      requests.push({
        name,
        folder: path.join(" / "),
        method: string(req.method) || "GET",
        url,
        params,
        headers,
        body: readBody(req.body, headers, notes),
        warnings: notes,
        afterResponse,
      });
    }
  }
  visit(document, [], 0);
  return { requests, warnings: [...warnings] };
}
