import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonObject } from "../validation";
import { isHosted } from "../deployment";
import { cancelQualityLabJob, createPairwiseMatrix, createQualityLabJob, importMutations, importSecurityScan, importSourceCoverage, pestReporterSource, qualityLabJob, qualityLabOverview, reproduceQualityFailure } from "../quality-lab";

export const qualityLabRoutes = new Hono<AppEnv>();
qualityLabRoutes.onError((error, c) => { if (error instanceof z.ZodError) return c.json({ error: error.issues[0]?.message || "Invalid quality configuration." }, 400); if (error instanceof Error && !("status" in error)) return c.json({ error: error.message.slice(0, 500) }, 400); throw error; });
qualityLabRoutes.use("*", requireAuth);
qualityLabRoutes.get("/", c => qualityLabOverview(c.get("workspaceId")).then(value => c.json(value)));
qualityLabRoutes.post("/pairwise", requireWorkspacePermission("flows:write"), async c => c.json(await createPairwiseMatrix(c.get("workspaceId"), c.get("userId"), await readJsonObject(c)), 201));
qualityLabRoutes.post("/coverage/import", requireWorkspacePermission("flows:write"), async c => c.json(await importSourceCoverage(c.get("workspaceId"), c.get("userId"), await readJsonObject(c)), 201));
qualityLabRoutes.post("/mutations/import", requireWorkspacePermission("flows:write"), async c => c.json(await importMutations(c.get("workspaceId"), c.get("userId"), await readJsonObject(c)), 201));
qualityLabRoutes.post("/security/import", requireWorkspacePermission("flows:write"), async c => c.json(await importSecurityScan(c.get("workspaceId"), c.get("userId"), await readJsonObject(c)), 201));
qualityLabRoutes.get("/mutations/pest-reporter", async c => c.text(await pestReporterSource(), 200, { "Content-Disposition": 'attachment; filename="testimprint-mutation-reporter.php"' }));
qualityLabRoutes.post("/jobs", requireWorkspacePermission("runs:execute"), async c => { const body = await readJsonObject(c); if (body.kind === "network-scan") return c.json({ error: "Use the Security scans endpoint for network scans." }, 403); if (body.kind === "zap-active" && isHosted()) return c.notFound(); if (["upgrade", "zap", "zap-active", "mutation-adapter"].includes(String(body.kind)) && !c.get("workspacePermissions").includes("quality:manage")) return c.json({ error: "External engines and deployment adapters require quality:manage permission." }, 403); return c.json(await createQualityLabJob(c.get("workspaceId"), c.get("userId"), body), 201); });
qualityLabRoutes.get("/jobs/:id", async c => c.json(await qualityLabJob(c.get("workspaceId"), c.req.param("id"))));
qualityLabRoutes.post("/jobs/:id/cancel", requireWorkspacePermission("runs:execute"), async c => { const job = await qualityLabJob(c.get("workspaceId"), c.req.param("id")); if (job.data.jobKind === "network-scan") return c.json({ error: "Use the Security scans endpoint for network scans." }, 403); if (job.data.jobKind === "zap-active" && !c.get("workspacePermissions").includes("quality:manage")) return c.json({ error: "Active ZAP scans require quality:manage permission." }, 403); const body = await readJsonObject(c); return c.json(await cancelQualityLabJob(c.get("workspaceId"), c.get("userId"), c.req.param("id"), Number(body.version))); });

qualityLabRoutes.post("/jobs/:id/reproduce", requireWorkspacePermission("runs:execute"), async c => { const body = await readJsonObject(c); return c.json(await reproduceQualityFailure(c.get("workspaceId"), c.get("userId"), c.req.param("id"), Number(body.failureIndex)), 201); });

// Preserve the equivalent trailing-slash collection URL for clients and bookmarks.
qualityLabRoutes.get("/*", async c => c.req.path === "/api/quality-lab/" ? c.json(await qualityLabOverview(c.get("workspaceId"))) : c.notFound());
