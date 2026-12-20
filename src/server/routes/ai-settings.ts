import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { aiProviderIds, isAIProvider } from "../../lib/ai-settings";
import { hostedSpecModel, localOrigin, publicStatus, workspaceConfig } from "../ai/config";
import { testAI } from "../ai/provider";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import { getHostedAIStatus } from "../hosted-ai";
import { requireAuth, requireUserSession, type AppEnv } from "../middleware";
import { decryptSecret, encryptSecret } from "../secret-crypto";
import { readJsonWithSchema } from "../validation";

const provider = z.enum(aiProviderIds);
const workspaceId = z.string().min(1).max(128);
const connection = z.object({
  workspaceId, provider,
  model: z.string().trim().regex(/^(?!sk-)[a-z0-9][a-z0-9._:/+-]{0,159}$/i, "Enter a model ID such as gpt-4o-mini."),
  apiKey: z.string().trim().regex(/^[!-~]{8,4096}$/, "Enter a valid API key.").optional(),
  automatic: z.boolean().default(false),
}).strict();
const choice = z.union([
  connection, z.object({ workspaceId, provider: z.enum(["server", "disabled"]) }).strict(),
]);
const savedFields = { provider: true, model: true, automatic: true } as const;
const removal = z.object({ workspaceId, provider }).strict();
const requireKey = () => new HTTPException(400, { message: "Enter an API key for this provider." });
function pin(requested: string, active: string) {
  if (requested !== active) throw new HTTPException(409, { message: "The workspace changed. Open settings again." });
}
async function settings(id: string) {
  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id }, select: { activeAiProvider: true, aiProviders: { select: savedFields, orderBy: { provider: "asc" } } },
  });
  const saved = workspace.aiProviders.filter(row => isAIProvider(row.provider));
  return { ...publicStatus(workspace.activeAiProvider, saved), workspaceId: id, saved, localAvailable: !!localOrigin() };
}

export const aiSettingsRoutes = new Hono<AppEnv>();
aiSettingsRoutes.use("*", requireAuth, requireUserSession, async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (isHosted() && (!["GET", "HEAD"].includes(c.req.method) || c.req.path !== "/api/ai/status")) {
    return c.json({ error: "AI provider settings are unavailable in the hosted beta." }, 403);
  }
  await next();
});
aiSettingsRoutes.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  return c.json({ error: "Could not access the workspace AI settings." }, 500);
});

aiSettingsRoutes.get("/status", async c => {
  if (isHosted()) {
    const workspaceId = c.get("workspaceId");
    const status = c.get("workspacePermissions").includes("cases:write") ? await getHostedAIStatus(workspaceId) : null;
    const pilot = status?.configured && status.enabled && status.optedIn
      ? { workspaceId, provider: "openai", model: hostedSpecModel, used: status.used, limit: status.limit,
          paused: status.globalSpent >= status.globalLimit }
      : null;
    // Only the manual test assistant understands pilot. Do not advertise a
    // general AI provider to flow generation, run tools or automatic tasks.
    return c.json({ source: "disabled", provider: null, model: null, configurableModel: false, pilot });
  }
  const { source, provider, model, configurableModel } = await settings(c.get("workspaceId"));
  return c.json({ source, provider, model, configurableModel });
});

const manage = requireWorkspacePermission("integrations:manage");
aiSettingsRoutes.get("/settings", manage, async c => c.json(await settings(c.get("workspaceId"))));

aiSettingsRoutes.post("/settings/test", manage, async c => {
  const input = await readJsonWithSchema(c, connection);
  pin(input.workspaceId, c.get("workspaceId"));
  const { workspaceId, provider, model } = input;
  if (provider === "ollama" && (!localOrigin() || input.apiKey)) return c.json({ error: "Local inference uses the operator config. Check OLLAMA_BASE_URL." }, 400);
  let apiKey = provider === "ollama" ? "operator-managed" : input.apiKey;
  if (!apiKey) {
    const saved = await prisma.workspaceAiProvider.findUnique({ where: { workspaceId_provider: { workspaceId, provider } } });
    if (!saved) throw requireKey();
    apiKey = decryptSecret(saved.encryptedApiKey);
  }
  try {
    await testAI(workspaceConfig(provider, apiKey, model));
    return c.json({ ok: true });
  } catch {
    return c.json({ error: "The test failed. Check the provider key, model access, structured output support and network connection." }, 502);
  }
});

aiSettingsRoutes.put("/settings", manage, async c => {
  const input = await readJsonWithSchema(c, choice);
  pin(input.workspaceId, c.get("workspaceId"));
  const { provider, workspaceId } = input;
  await prisma.$transaction(async tx => {
    if ("model" in input) {
      const where = { workspaceId_provider: { workspaceId, provider } };
      const data = { model: input.model, automatic: input.automatic };
      if (provider === "ollama" && (!localOrigin() || input.apiKey)) throw new HTTPException(400, { message: "Local inference requires an operator endpoint and accepts no workspace key." });
      if (input.apiKey || provider === "ollama") {
        const values = { ...data, encryptedApiKey: encryptSecret(input.apiKey ?? "operator-managed") };
        await tx.workspaceAiProvider.upsert({
          where, update: values, create: { workspaceId, provider, ...values }, select: savedFields,
        });
      } else {
        const updated = await tx.workspaceAiProvider.updateMany({ where: { workspaceId, provider }, data });
        if (!updated.count) throw requireKey();
      }
    }
    await tx.workspace.update({ where: { id: workspaceId }, data: { activeAiProvider: provider === "server" ? null : provider } });
    await tx.auditEvent.create({ data: {
      workspaceId, actorId: c.get("userId"), action: "ai.settings", targetType: "ai", targetId: provider,
      metadata: JSON.stringify("model" in input ? { automatic: input.automatic, keyChanged: !!input.apiKey } : {}),
    } });
  });
  c.set("auditRecorded", true);
  return c.json(await settings(workspaceId));
});

aiSettingsRoutes.delete("/settings", manage, async c => {
  const input = await readJsonWithSchema(c, removal);
  pin(input.workspaceId, c.get("workspaceId"));
  const { workspaceId, provider } = input;
  await prisma.$transaction(async tx => {
    await tx.workspace.updateMany({ where: { id: workspaceId, activeAiProvider: provider }, data: { activeAiProvider: "disabled" } });
    await tx.workspaceAiProvider.deleteMany({ where: { workspaceId, provider } });
    await tx.auditEvent.create({ data: {
      workspaceId, actorId: c.get("userId"), action: "ai.remove", targetType: "ai", targetId: provider,
    } });
  });
  c.set("auditRecorded", true);
  return c.json(await settings(workspaceId));
});
