import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { aiProviderIds } from "../../lib/ai-settings";
import type { Guidance, GuidancePreview } from "../../lib/security-guidance";
import { SECURITY_REPORT_FORMATS } from "../../lib/security-formats";
import { assessmentCheckForId, assessmentRules } from "../../lib/security-assessment";
import { AIUnavailable, hostedSpecModel, resolveAI } from "../ai/config";
import { requestStructured } from "../ai/provider";
import { BudgetError } from "../ai/usage";
import { verifyInteractiveSession } from "../auth";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import { getHostedAIStatus, reserveHostedGuidance, setAiOptIn } from "../hosted-ai";
import { requireAuth, requireUserSession, type AppEnv } from "../middleware";
import { readJsonWithSchema } from "../validation";

export const securityGuidanceRoutes = new Hono<AppEnv>();
const path = "/:reportId/:index";
const workspaceId = z.string().min(1).max(128);
const consent = z.strictObject({ workspaceId, enabled: z.boolean() });
const approval = z.strictObject({
  workspaceId, version: z.number().int().positive(), consent: z.literal(true),
  provider: z.enum(aiProviderIds), model: z.string().min(1).max(160),
});
const summary = z.object({
  format: z.enum(SECURITY_REPORT_FORMATS),
  findings: z.array(z.object({
    id: z.string(), severity: z.enum(["critical", "high", "moderate", "low", "info"]),
  })).max(100),
});

const local = {
  network: "Review the approved target’s open ports and TLS configuration with the service owner. Restrict unnecessary access and correct any certificate or protocol settings that conflict with policy. Verify the change with a fresh report for the same target and scope.",
  infrastructure: "Look up the plugin ID in the original Nessus report. Review the suggested fix with the system owner. Verify the change with a new report covering the same hosts and policy.",
  dependency: "Check the affected package in the original advisory. Review the maintainer’s supported versions and test the smallest compatible update in a branch.",
  authorization: "Ask the feature owner which roles should have access. Review the server-side permissions and add tests for both permitted and denied actions.",
  validation: "Check where the application accepts or displays the affected data. Apply the framework’s validation and encoding controls at the appropriate boundary.",
  privacy: "Review where sensitive fields are collected and stored. Remove unnecessary fields and apply the project’s masking and access rules.",
  rule: "Open the original CI result for the affected commit. Review the rule documentation with the code owner and record whether it applies to the shipped build.",
};
function category(format: string, rule: string) {
  if (format === "network") return "network";
  if (format === "nessus") return "infrastructure";
  if (format === "npm-audit") return "dependency";
  if (/^CWE-(?:269|284|285|639|862|863)$/i.test(rule)) return "authorization";
  if (/^CWE-(?:20|79|89|116)$/i.test(rule)) return "validation";
  if (/^CWE-(?:200|201|312|359|532)$/i.test(rule)) return "privacy";
  return "rule";
}

// Server-generated metadata only. Never forward an identifier, path, file,
// report name, tool message, commit, instance, or arbitrary user question.
async function finding(workspace: string, reportId: string, index: string) {
  if (!/^(?:0|[1-9]\d?)$/.test(index) || reportId.length > 128) {
    throw new HTTPException(400, { message: "Invalid finding reference." });
  }
  const row = await prisma.labRecord.findFirst({
    where: { workspaceId: workspace, kind: "security-report", id: reportId },
    select: { version: true, data: true },
  });
  if (!row) throw new HTTPException(404, { message: "Security report not found." });
  const { format, findings } = summary.parse(JSON.parse(row.data));
  const item = findings[Number(index)];
  if (!item) throw new HTTPException(404, { message: "Finding not found." });
  const topic = category(format, item.id);
  return {
    version: row.version,
    local: (format === "har" || format === "run-checks") && assessmentCheckForId(item.id)
      ? assessmentRules[assessmentCheckForId(item.id)!].remediation : local[topic],
    evidence: { format, severity: item.severity, category: topic },
  };
}

// The model can tailor a review using approved explanations and follow-ups.
// Only exact matches reach the UI, even if a provider ignores the schema.
const networkSuggestions = z.strictObject({
  reason: z.enum([
    "The service owner can confirm which ports are required and who should have access.",
    "The expected TLS configuration depends on the service policy and the clients it supports.",
  ]),
  action: z.enum([
    "Review access rules for each required service and remove unnecessary exceptions.",
    "Review certificate validity and TLS settings with the service owner before changing them.",
  ]),
  verification: z.enum([
    "Compare a fresh report for the same approved target and scope with the original finding.",
    "Confirm the same target meets the approved service policy and record the updated evidence.",
  ]),
});

const suggestions = z.strictObject({
  reason: z.enum([
    "The reported severity warrants a review before the next release. Confirm whether the affected component ships to users.",
    "A shared dependency can affect several features. Check which builds use the affected version before planning a change.",
    "Access decisions depend on both the role and the resource. A passing test for one role may miss a policy mismatch for another.",
    "A data handling issue can affect more than one output. Review all consumers of the affected field with the owner.",
    "A rule match is a review signal. The original report and the intended behavior determine whether a change is needed.",
  ]),
  action: z.enum([
    "Ask the release owner to track the decision and the evidence needed to clear it.",
    "Review the release notes and lockfile changes with the package owner. Include transitive dependencies in the review.",
    "Keep permission checks consistent across the affected feature and its API.",
    "Prefer the project’s existing safety controls for handling user data. Review the change with the component owner.",
    "Link the rule documentation and record the affected build, scope and owner in a defect.",
  ]),
  verification: z.enum([
    "Compare equivalent reports for the previous and corrected commits. Check that the same analysis completed on both.",
    "Run the existing dependency and compatibility checks on the updated lockfile. Attach the new CI result to the release.",
    "Add a regression test for each affected role. Verify the expected behavior with isolated test fixtures.",
    "Use synthetic data in regression tests. Verify the expected output and confirm sensitive fields stay private.",
  ]),
});

securityGuidanceRoutes.use("*", requireAuth, requireUserSession, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  if (isHosted() && !["GET", "HEAD"].includes(c.req.method) &&
      (!c.req.header("Origin") || c.req.header("Origin") !== process.env.PUBLIC_APP_URL)) {
    return c.json({ error: "Use the configured TestImprint origin." }, 403);
  }
  await next();
});
securityGuidanceRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof BudgetError) return c.json({ error: error.message }, 409);
  if (error instanceof AIUnavailable) return c.json({ error: "The AI connection is unavailable." }, 503);
  return c.json({ error: "Guidance is unavailable. Check the report and provider before trying again." }, 502);
});

securityGuidanceRoutes.put("/consent", requireWorkspacePermission("workspace:manage"), async c => {
  if (!isHosted()) return c.notFound();
  const session = await verifyInteractiveSession(c);
  if (!session || session.sso || session.userId !== c.get("userId")) {
    return c.json({ error: "Sign in with a primary method to change AI consent." }, 403);
  }
  const input = await readJsonWithSchema(c, consent);
  if (input.workspaceId !== c.get("workspaceId")) return c.json({ error: "Workspace changed." }, 409);
  await setAiOptIn(input.workspaceId, input.enabled, session.userId, "security");
  c.set("auditRecorded", true);
  return c.json({ ok: true });
});

securityGuidanceRoutes.get(path, async c => {
  const id = c.get("workspaceId");
  const details = await finding(id, c.req.param("reportId"), c.req.param("index"));
  const preview: GuidancePreview = { ...details, destination: null, pilot: null };
  if (!c.get("workspacePermissions").includes("runs:review")) return c.json(preview);
  if (isHosted()) {
    const status = await getHostedAIStatus(id, "security");
    const available = status.configured && status.enabled;
    const paused = status.used >= status.limit || status.globalSpent >= status.globalLimit;
    preview.pilot = { available, paused, optedIn: status.optedIn, owner: c.get("workspaceRole") === "owner" };
    if (available && status.optedIn && !paused) preview.destination = { provider: "openai", model: hostedSpecModel };
  } else {
    try {
      const { provider, model } = await resolveAI(id);
      preview.destination = { provider, model };
    } catch (error) {
      if (!(error instanceof AIUnavailable)) throw error;
    }
  }
  return c.json(preview);
});

securityGuidanceRoutes.post(path, requireWorkspacePermission("runs:review"), async c => {
  const session = await verifyInteractiveSession(c);
  if (!session || session.userId !== c.get("userId")) return c.json({ error: "Sign in to request AI guidance." }, 403);
  const input = await readJsonWithSchema(c, approval);
  const id = c.get("workspaceId");
  if (input.workspaceId !== id) return c.json({ error: "Workspace changed." }, 409);
  const { evidence, version } = await finding(id, c.req.param("reportId"), c.req.param("index"));
  if (input.version !== version) return c.json({ error: "Report changed. Reopen remediation." }, 409);
  const destination = isHosted() ? { provider: "openai", model: hostedSpecModel } : await resolveAI(id);
  if (destination.provider !== input.provider || destination.model !== input.model) {
    return c.json({ error: "AI connection changed. Reopen remediation." }, 409);
  }
  const config = "apiKey" in destination ? destination : await reserveHostedGuidance(id, c.get("userId"));
  const schema = evidence.category === "network" ? networkSuggestions : suggestions;
  const result = await requestStructured<Guidance>(config, {
    schemaName: "SecurityGuidance", schema, maxTokens: 512, ollamaNativeSchema: true,
    system: "Select the most relevant defensive review explanation, follow-up and verification from the permitted sentences. Match the category and severity. For generic rule findings prefer general review guidance. The report contains no proof of impact.",
    messages: [{ role: "user", content: JSON.stringify(evidence) }],
  });
  const guidance: Guidance = schema.parse(result.parsed_output);
  return c.json(guidance);
});
