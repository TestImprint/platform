import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { requireWorkspacePermission } from "../authorization";
import { requireAuth, type AppEnv } from "../middleware";
import { readJsonObject } from "../validation";
import { parseJUnitXml, normalizeJsonReport, MAX_JUNIT_BYTES, type JUnitParseOptions } from "../../lib/reports";
import { ingestReport } from "../reporter-service";

export const importRoutes = new Hono<AppEnv>();
importRoutes.use("*", requireAuth, requireWorkspacePermission("runs:execute", "flows:write"));
async function receive(c: import("hono").Context<AppEnv>) {
  let raw: Record<string, unknown>;
  if (c.req.header("Content-Type")?.match(/(?:application|text)\/(?:[^;]+\+)?xml/i)) {
    const xml = await c.req.text();
    if (Buffer.byteLength(xml) > MAX_JUNIT_BYTES) throw new HTTPException(413, { message: "JUnit XML exceeds 10 MiB." });
    raw = { ...c.req.query(), format: "junit", xml };
  } else raw = await readJsonObject(c);
  let report;
  try {
    if (raw.format === "junit" || c.req.path.endsWith("/junit")) {
      if (typeof raw.xml !== "string") throw new Error("xml is required for a JUnit report.");
      const options: JUnitParseOptions = {};
      for (const key of ["framework", "reportId", "generationId", "suiteName", "environment", "browser", "targetUrl"] as const) {
        if (raw[key] !== undefined && typeof raw[key] !== "string") throw new Error(`${key} must be a string.`);
        if (typeof raw[key] === "string") options[key] = raw[key];
      }
      report = parseJUnitXml(raw.xml, options);
    } else report = normalizeJsonReport(raw);
    if (raw.projectId !== undefined && raw.projectName !== undefined) throw new Error("Supply projectId or projectName, not both.");
    for (const key of ["projectId", "projectName"] as const) {
      const value = raw[key];
      if (value === undefined) continue;
      if (typeof value !== "string" || !value.trim() || value.trim().length > 100) throw new Error(`${key} must be a non-empty string of up to 100 characters.`);
      report[key] = value.trim();
    }
  } catch (error) { throw new HTTPException(400, { message: error instanceof Error ? error.message : "Invalid test report." }); }
  // Ingestion creates missing external flows and can also populate a suite.
  if (report.suiteName && !c.get("workspacePermissions").includes("suites:write")) {
    return c.json({ error: "Importing a report into a suite requires suites:write permission." }, 403);
  }
  return c.json(await ingestReport(c.get("workspaceId"), c.get("userId"), report), 201);
}
importRoutes.post("/", receive);
importRoutes.post("/junit", receive);
