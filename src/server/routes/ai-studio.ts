import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { aiProviderIds } from "../../lib/ai-settings";
import { languages } from "../../lib/ai-studio";
import { AIUnavailable, resolveAI } from "../ai/config";
import { manualPreview, PreviewError } from "../ai/step-preview";
import { analyzeCoverage, explainRun, proposeAutomation, suggestCases } from "../ai/studio";
import { BudgetError, updateBudget, usage } from "../ai/usage";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import { hostedSpecPreview } from "../hosted-ai";
import { requireAuth, requireUserSession, type AppEnv } from "../middleware";
import { readJsonObject, readJsonWithSchema } from "../validation";

export const aiStudioRoutes = new Hono<AppEnv>();
const id = z.string().min(1).max(128);
const provider = z.enum(aiProviderIds);
const stamp = { workspaceId: id, provider, model: z.string().min(1).max(160) };
const write = requireWorkspacePermission("cases:write");
const review = requireWorkspacePermission("runs:review");
const runRequest = z.strictObject({
  ...stamp, id, task: z.enum(["failure", "summary"]), question: z.string().trim().max(2000),
});
const finished = ["passed", "failed", "error"];
const rate = z.number().finite().min(0).max(1_000_000);
const money = z.number().finite().min(0).max(1_000_000);
const budget = z.strictObject({
  tokenLimit: z.number().int().min(0).max(1_000_000_000),
  dollarLimit: money,
  rates: z.partialRecord(provider, z.strictObject({ input: rate, output: rate })),
});
const controls = z.strictObject({ workspaceId: id, version: z.number().int().min(0), budget });
const criteria = z.string().trim().min(1).max(16_000);
const request = z.discriminatedUnion("task", [
  z.strictObject({ ...stamp, task: z.literal("spec"), specification: criteria }),
  z.strictObject({ ...stamp, task: z.literal("gaps"), specification: criteria, search: z.string().trim().max(140) }),
  z.strictObject({ ...stamp, task: z.literal("cleanup"), id }),
  z.strictObject({ ...stamp, task: z.literal("automation"), id, language: z.enum(languages) }),
]);
function check(workspaceId: string, requested: string) {
  if (requested !== workspaceId) throw new HTTPException(409, { message: "The workspace changed. Reopen AI Studio." });
}

aiStudioRoutes.use("*", requireAuth, requireUserSession, async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (isHosted() && (c.req.method !== "POST" || c.req.path !== "/api/ai-studio/preview")) {
    return c.json({ error: "This AI feature is unavailable in the hosted beta." }, 403);
  }
  await next();
});
aiStudioRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof BudgetError) return c.json({ error: error.message }, 409);
  if (error instanceof AIUnavailable) return c.json({ error: error.message }, 503);
  if (error instanceof PreviewError) return c.json({ error: error.message }, error.status);
  if (isHosted()) return c.json({ error: "Unable to generate the test drafts. Check your remaining allowance before trying again." }, 502);
  return c.json({ error: "The request failed. Check the provider, model and structured output support." }, 502);
});

aiStudioRoutes.get("/usage", async c => c.json(await usage(c.get("workspaceId"))));

aiStudioRoutes.get("/runs", review, async c => {
  const workspaceId = c.get("workspaceId");
  const search = (c.req.query("search") ?? "").trim().slice(0, 140);
  const current = (c.req.query("current") ?? "").slice(0, 128);
  const status = { in: c.req.query("task") === "failure" ? ["failed", "error"] : finished };
  const where = { workspaceId, status, flow: { workspaceId } };
  const select = { id: true, status: true, createdAt: true, flow: { select: { name: true } } };
  const runs = await prisma.run.findMany({
    where: { ...where, ...(search && { OR: [{ id: { contains: search } }, { flow: { name: { contains: search } } }] }) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 40, select,
  });
  if (current && !search && !runs.some(run => run.id === current)) {
    const active = await prisma.run.findFirst({ where: { ...where, id: current }, select });
    if (active) runs.unshift(active);
  }
  return c.json({ workspaceId, runs });
});

aiStudioRoutes.post("/run-preview", review, async c => {
  const input = await readJsonWithSchema(c, runRequest);
  const workspaceId = c.get("workspaceId");
  check(workspaceId, input.workspaceId);
  const run = await prisma.run.findFirst({
    where: { id: input.id, workspaceId, flow: { workspaceId } },
    select: {
      status: true, duration: true, attempt: true,
      stepResults: {
        where: { status: { in: ["failed", "error"] } }, orderBy: { stepIndex: "asc" }, take: 5,
        select: { stepIndex: true, action: true, errorMessage: true, duration: true },
      },
    },
  });
  if (!run) return c.json({ error: "Run not found." }, 404);
  if (!finished.includes(run.status) || (input.task === "failure" && run.status === "passed")) {
    return c.json({ error: "Choose a completed run matching this task." }, 422);
  }
  const config = await resolveAI(workspaceId);
  if (input.provider !== config.provider || input.model !== config.model) {
    return c.json({ error: "The AI connection changed. Reopen the assistant to review the destination." }, 409);
  }
  const counts = await prisma.stepResult.groupBy({
    by: ["status"], _count: { _all: true },
    where: { runId: input.id, status: { in: ["passed", "failed", "error", "pending", "healed", "skipped"] } },
  });
  return c.json(await explainRun(config, input.task, input.question, { ...run, counts }));
});

aiStudioRoutes.put("/budget", requireWorkspacePermission("integrations:manage"), async c => {
  const input = await readJsonWithSchema(c, controls);
  check(c.get("workspaceId"), input.workspaceId);
  await updateBudget(input.workspaceId, c.get("userId"), input.budget, input.version);
  c.set("auditRecorded", true);
  return c.json(await usage(input.workspaceId));
});

aiStudioRoutes.get("/sources", write, async c => {
  const workspaceId = c.get("workspaceId");
  const search = (c.req.query("search") ?? "").trim().slice(0, 140);
  const [cases, requirements] = await Promise.all([
    prisma.testCase.findMany({
      where: { workspaceId, status: { not: "archived" }, ...(search && { title: { contains: search } }) },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 100,
      select: { id: true, title: true, externalId: true, _count: { select: { steps: true } } },
    }),
    prisma.requirement.findMany({
      where: { workspaceId, status: "active", ...(search && { OR: [{ title: { contains: search } }, { key: { contains: search } }] }) },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 100,
      select: { id: true, key: true, title: true, description: true },
    }),
  ]);
  return c.json({ workspaceId, cases, requirements });
});

aiStudioRoutes.post("/preview", write, async c => {
  const workspaceId = c.get("workspaceId");
  if (isHosted()) {
    const origin = c.req.header("Origin");
    if (!origin || origin !== process.env.PUBLIC_APP_URL) {
      return c.json({ error: "Use the configured TestImprint origin." }, 403);
    }
    return c.json(await hostedSpecPreview(workspaceId, c.get("userId"), await readJsonObject(c)));
  }
  const input = await readJsonWithSchema(c, request);
  check(workspaceId, input.workspaceId);
  const config = await resolveAI(workspaceId);
  if (input.provider !== config.provider || input.model !== config.model) {
    return c.json({ error: "The AI connection changed. Refresh and review the destination." }, 409);
  }
  if (input.task === "spec") return c.json(await suggestCases(config, input.specification));

  const select = { instruction: true, expectedResult: true };
  const orderBy = [{ position: "asc" }, { id: "asc" }] as const;
  if (input.task === "gaps") {
    const where = { workspaceId, status: { not: "archived" }, ...(input.search && { title: { contains: input.search } }) };
    const [sample, total] = await Promise.all([
      prisma.testCase.findMany({
        where, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 50,
        select: { id: true, title: true, steps: { orderBy: [...orderBy], take: 3, select } },
      }),
      prisma.testCase.count({ where }),
    ]);
    if (!sample.length) return c.json({ error: "No matching unarchived test cases. Adjust the title filter." }, 422);
    const gaps = await analyzeCoverage(config, input.specification, sample);
    return c.json({ gaps, compared: sample.map(({ id, title }) => ({ id, title })), total });
  }

  const item = await prisma.testCase.findFirst({
    where: { id: input.id, workspaceId },
    select: { id: true, title: true, steps: { orderBy: [...orderBy], take: 1001, select } },
  });
  if (!item) return c.json({ error: "Test case not found." }, 404);
  if (!item.steps.length) return c.json({ error: "This case has no steps to convert." }, 422);
  if (item.steps.length > 1000 || Buffer.byteLength(JSON.stringify(item.steps)) > 128_000) {
    return c.json({ error: "Choose a smaller source case." }, 413);
  }
  if (input.task === "automation") {
    if (item.steps.length > 60 || Buffer.byteLength(JSON.stringify(item.steps)) > 32_000) {
      return c.json({ error: "Automation proposals support up to 60 steps and 32 KB of source text." }, 413);
    }
    return c.json(await proposeAutomation(config, item, input.language));
  }
  const preview = await manualPreview(workspaceId, item, input.provider, input.model);
  return c.json({ original: item, proposed: { title: item.title, steps: preview.steps }, warnings: preview.warnings });
});
