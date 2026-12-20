import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonWithSchema } from "../validation";
import { AUTOMATION_TARGETS, previewAutomation, bundleAutomation } from "../automation-generation";
import { platformChecksForPolicy } from "../../lib/codegen/platform-checks";
import { prisma } from "../db";
import { DEFAULT_QUALITY_POLICY } from "../quality-intelligence";

export const automationRoutes = new Hono<AppEnv>();
automationRoutes.use("*", requireAuth);
automationRoutes.use("*", async (c, next) => { c.header("Cache-Control", "private, no-store"); await next(); });
const options = z.object({ target: z.enum(["playwright-ts", "playwright-java-junit", "pest-browser", "pest-laravel-api", "appium-ts"]), targetUrl: z.url().max(2000).refine((value) => ["http:", "https:"].includes(new URL(value).protocol), "Use an HTTP(S) target URL.").optional(), environmentId: z.string().min(1).max(200).optional(), deviceProfileId: z.string().min(1).max(200).optional(), browser: z.enum(["chromium", "firefox", "webkit"]).optional(), buildTool: z.enum(["maven", "gradle"]).optional(), includePlatformPolicies: z.boolean().optional() });
automationRoutes.get("/targets", async (c) => {
  const policy = await prisma.qualityPolicy.findUnique({ where: { workspaceId: c.get("workspaceId") } });
  return c.json({ targets: AUTOMATION_TARGETS, platformChecks: platformChecksForPolicy(policy ?? DEFAULT_QUALITY_POLICY) });
});
automationRoutes.post("/flows/:id/preview", requireWorkspacePermission("flows:write"), async (c) => c.json(await previewAutomation(c.get("workspaceId"), c.get("userId"), c.req.param("id"), await readJsonWithSchema(c, options.strict()))));
automationRoutes.post("/flows/:id/bundle", requireWorkspacePermission("flows:write"), async (c) => {
  const { generationId, expectedDefinitionHash, files, ...config } = await readJsonWithSchema(c, options.extend({ generationId: z.string().min(1).max(200), expectedDefinitionHash: z.string().min(1).max(200), files: z.array(z.object({ path: z.string().min(1).max(300), content: z.string().max(2 * 1024 * 1024) }).strict()).max(100).optional() }).strict());
  const zip = await bundleAutomation(c.get("workspaceId"), c.get("userId"), c.req.param("id"), config, generationId, expectedDefinitionHash, files);
  return c.body(Buffer.from(zip), 200, { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="testimprint-${config.target}.zip"` });
});
