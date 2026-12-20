import { isAlias, parseDocument, visit } from "yaml";
import { insomniaRequests } from "./insomnia-import";
import { postmanRequests } from "./postman-import";
import { convertRequest, collectionBase } from "./collection-request";
import type { ApiRequestDefinition, FlowStep } from "./runner/types";
import { importWsdl } from "./wsdl-import";

const HTTP_METHODS = [
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
] as const;
type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {};

function resolveLocal(
  value: unknown,
  document: unknown,
  seen: string[] = [],
  depth = 0,
): unknown {
  if (depth > 20) throw new Error("Imported schema is too deep.");
  if (Array.isArray(value))
    return value.map((child) => resolveLocal(child, document, seen, depth + 1));
  if (!value || typeof value !== "object") return value;
  const record = object(value);
  if (typeof record.$ref === "string") {
    const ref = record.$ref;
    if (!ref.startsWith("#/") || seen.includes(ref))
      throw new Error("Imports support non-recursive local references only.");
    const resolved = ref
      .slice(2)
      .split("/")
      .reduce<unknown>((current, key) => {
        const part = key.replaceAll("~1", "/").replaceAll("~0", "~");
        if (["__proto__", "constructor", "prototype"].includes(part))
          throw new Error("Unsafe import reference.");
        return object(current)[part];
      }, document);
    if (resolved === undefined)
      throw new Error("Missing local reference in the API document.");
    return resolveLocal(resolved, document, [...seen, ref], depth + 1);
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, child]) => [
      key,
      resolveLocal(child, document, seen, depth + 1),
    ]),
  );
}

function importedStep(api: ApiRequestDefinition, title: string): FlowStep {
  return {
    id: crypto.randomUUID(),
    action: "api",
    selector: "",
    tag_name: "",
    timestamp: Date.now(),
    url: api.url,
    source: "api-import",
    text_content: title,
    api,
  };
}

function openApi(document: JsonObject, baseUrl: string) {
  const steps: FlowStep[] = [];

  const servers = Array.isArray(document.servers) ? document.servers : [];
  const server =
    baseUrl ||
    String(
      object(servers[0]).url ||
        (document.host
          ? `https://${document.host}${document.basePath || ""}`
          : ""),
    );
  for (const [path, pathValue] of Object.entries(object(document.paths))) {
    const pathObject = object(resolveLocal(pathValue, document));
    for (const method of HTTP_METHODS) {
      if (!pathObject[method]) continue;
      const operation = object(pathObject[method]);
      let url = `${server.replace(/\/$/, "")}${path.replace(/\{([^}]+)\}/g, "{{$1}}")}`;
      const parameters = [
        ...(Array.isArray(pathObject.parameters) ? pathObject.parameters : []),
        ...(Array.isArray(operation.parameters) ? operation.parameters : []),
      ].map(object);
      const query = parameters
        .filter((parameter) => parameter.in === "query")
        .map(
          (parameter) =>
            `${encodeURIComponent(String(parameter.name))}={{${String(parameter.name)}}}`,
        );
      if (query.length) url += `?${query.join("&")}`;
      const responses = object(operation.responses);
      const status = Object.keys(responses).find((key) => /^2\d\d$/.test(key));
      const response = object(
        resolveLocal(status ? responses[status] : undefined, document),
      );
      const responseContent = object(
        object(response.content)["application/json"],
      );
      const schema = object(responseContent.schema || response.schema);
      const requestContent = object(
        object(object(operation.requestBody).content)["application/json"],
      );
      const bodyExample =
        requestContent.example ?? object(requestContent.schema).example;
      const api: ApiRequestDefinition = {
        method: method.toUpperCase() as ApiRequestDefinition["method"],
        url,
        assertions: {
          ...(status ? { status: Number(status) } : {}),
          ...(Object.keys(schema).length
            ? { schema: object(resolveLocal(schema, document)) }
            : {}),
        },
      };
      if (bodyExample !== undefined && !["get", "head"].includes(method)) {
        api.body = JSON.stringify(bodyExample, null, 2);
        api.headers = { "Content-Type": "application/json" };
      }
      if (steps.length >= 250)
        throw new Error("Import is limited to 250 requests.");
      steps.push(
        importedStep(
          api,
          String(
            operation.summary ||
              operation.operationId ||
              `${method.toUpperCase()} ${path}`,
          ),
        ),
      );
    }
  }
  return steps;
}

export type ApiImportPreview = {
  format: "Insomnia" | "Postman" | "OpenAPI" | "WSDL";
  entries: { step: FlowStep; folder: string; warnings: string[] }[];
  warnings: string[];
};

function readDocument(text: string) {
  try {
    if (text.startsWith("{") || text.startsWith("["))
      return object(JSON.parse(text));
    const doc = parseDocument(text, {
      schema: "core",
      prettyErrors: false,
      uniqueKeys: true,
      stringKeys: true,
    });
    if (doc.errors.length || doc.warnings.length) throw new Error();
    // Reject even aliases to empty collections, which have no expansion cost.
    visit(doc, (_key, node, path) => {
      if (isAlias(node) || path.length > 100) throw new Error();
    });
    return object(doc.toJS({ maxAliasCount: 0 }));
  } catch {
    throw new Error(
      "Invalid JSON or YAML. Choose a single collection without YAML aliases, custom tags or duplicate keys.",
    );
  }
}

/** Parse only local content. Keep raw credentials, environments and scripts out of the preview object. */
export function previewApiCollection(
  source: string,
  baseUrl = "",
): ApiImportPreview {
  if (new TextEncoder().encode(source).length > 2 * 1024 * 1024)
    throw new Error("Import is limited to 2MB.");
  const text = source.trimStart();
  const unchanged = (
    format: "WSDL" | "OpenAPI",
    steps: FlowStep[],
  ): ApiImportPreview => {
    if (!steps.length)
      throw new Error("The file contains no supported requests.");
    return {
      format,
      entries: steps.map((step) => ({ step, folder: "", warnings: [] })),
      warnings: [],
    };
  };
  if (text.startsWith("<")) return unchanged("WSDL", importWsdl(text, baseUrl));
  const document = readDocument(text);
  if (typeof document.openapi === "string" || document.swagger === "2.0")
    return unchanged("OpenAPI", openApi(document, baseUrl));
  const insomnia = insomniaRequests(document);
  const parsed =
    insomnia ??
    (Array.isArray(document.item) ? postmanRequests(document) : null);
  if (!parsed)
    throw new Error(
      "Choose Insomnia v4 or v5, Postman collection JSON, OpenAPI, Swagger or WSDL 1.1.",
    );
  if (parsed.requests.length > 250)
    throw new Error("Import is limited to 250 requests.");
  const base = collectionBase(baseUrl.trim());
  const entries: ApiImportPreview["entries"] = [];
  const warnings = new Set(parsed.warnings);
  for (const req of parsed.requests) {
    const safe = convertRequest(req, base);
    if (!safe) {
      warnings.add(
        "Skipped unsupported methods, invalid URLs or requests exceeding size limits.",
      );
      continue;
    }
    entries.push({
      step: importedStep(safe.api, req.name || safe.api.method + " request"),
      folder: req.folder,
      warnings: safe.warnings,
    });
  }
  if (!entries.length)
    throw new Error("The file contains no supported HTTP requests.");
  return {
    format: insomnia ? "Insomnia" : "Postman",
    entries,
    warnings: [...warnings],
  };
}

export function importApiCollection(source: string, baseUrl = ""): FlowStep[] {
  return previewApiCollection(source, baseUrl).entries.map(
    (entry) => entry.step,
  );
}
