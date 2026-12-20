import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { parse } from "yaml";

export const openapiRoutes = new Hono();

/**
 * Load and parse the canonical OpenAPI YAML at process startup. Parsing once
 * avoids repeating the ~50 KB YAML parse on every request, and any syntax
 * error in the spec fails the server boot loudly instead of returning bad
 * JSON to clients.
 */
const SPEC_PATH = join(process.cwd(), "docs", "openapi.yaml");
const RAW_YAML = readFileSync(SPEC_PATH, "utf8");
const SPEC_JSON = parse(RAW_YAML) as Record<string, unknown>;

openapiRoutes.get("/openapi.json", (c) => {
  return c.json(SPEC_JSON);
});

openapiRoutes.get("/openapi.yaml", (c) => {
  return c.body(RAW_YAML, 200, {
    "Content-Type": "application/yaml; charset=utf-8",
    "Content-Disposition": 'inline; filename="testimprint-openapi.yaml"',
  });
});
