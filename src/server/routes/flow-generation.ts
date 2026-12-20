import { checkedProject } from "../projects";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { captureFlowRevision } from "../definitions";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonObject } from "../validation";
import { generatedSteps } from "../ai/generated-steps";
import { runFlowGeneration, MODEL_PRICING } from "../ai/flow-agent";
import { resolveAI, AIUnavailable } from "../ai/config";
import type { FlowStep } from "../../lib/runner/types";

export const flowGenerationRoutes = new Hono<AppEnv>();
const write = requireWorkspacePermission("flows:write");

const DAILY_LIMIT_PER_WORKSPACE = 10;
const DEFAULT_MODEL = "claude-haiku-4-5";

function publicShape(g: {
  id: string;
  prompt: string;
  targetUrl: string;
  environmentId: string | null;
  status: string;
  error: string | null;
  model: string;
  steps: string;
  trace: string;
  finalScreenshot: string | null;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  savedFlowId: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}) {
  let steps: FlowStep[] = [];
  let trace: unknown[] = [];
  try { steps = JSON.parse(g.steps); } catch { /* ignore */ }
  try { trace = JSON.parse(g.trace); } catch { /* ignore */ }
  return {
    id: g.id,
    prompt: g.prompt,
    targetUrl: g.targetUrl,
    environmentId: g.environmentId,
    status: g.status,
    error: g.error,
    model: g.model,
    steps,
    trace,
    finalScreenshot: g.finalScreenshot,
    costUsd: g.costUsd,
    tokensIn: g.tokensIn,
    tokensOut: g.tokensOut,
    cacheReadTokens: g.cacheReadTokens,
    cacheWriteTokens: g.cacheWriteTokens,
    savedFlowId: g.savedFlowId,
    createdAt: g.createdAt,
    finishedAt: g.finishedAt,
  };
}

/* ── POST /api/flows/generate ─ start a new generation, async ── */
flowGenerationRoutes.post("/generate", requireAuth, write, async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const targetUrl = typeof body.targetUrl === "string" ? body.targetUrl.trim() : "";
  const environmentId =
    typeof body.environmentId === "string" && body.environmentId ? body.environmentId : null;
  const requestedModel =
    typeof body.model === "string" && Object.hasOwn(MODEL_PRICING, body.model) ? body.model : DEFAULT_MODEL;

  if (!prompt) return c.json({ error: "prompt is required" }, 400);
  if (prompt.length > 1000) return c.json({ error: "prompt is too long (max 1000 chars)" }, 400);
  if (!targetUrl) return c.json({ error: "targetUrl is required" }, 400);
  try {
    const u = new URL(targetUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return c.json({ error: "targetUrl must be http(s)" }, 400);
    }
  } catch {
    return c.json({ error: "targetUrl must be a valid URL" }, 400);
  }

  if (environmentId) {
    const env = await prisma.environment.findFirst({
      where: { id: environmentId, workspaceId },
      select: { id: true },
    });
    if (!env) return c.json({ error: "Environment not found" }, 404);
  }

  // Daily rate limit
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const recent = await prisma.flowGeneration.count({
    where: { workspaceId, createdAt: { gte: since } },
  });
  if (recent >= DAILY_LIMIT_PER_WORKSPACE) {
    return c.json(
      {
        error: `Daily generation limit reached (${DAILY_LIMIT_PER_WORKSPACE}/24h). Try again later.`,
      },
      429,
    );
  }

  let config;
  try {
    config = await resolveAI(workspaceId, requestedModel);
  } catch (error) {
    if (error instanceof AIUnavailable) return c.json({ error: error.message }, 409);
    throw error;
  }
  const generation = await prisma.flowGeneration.create({
    data: { workspaceId, userId, prompt, targetUrl, environmentId, model: config.model },
  });

  // Kick off the agent in the background; don't await.
  runFlowGeneration(prisma, generation.id, config).catch((err) => {
    console.error(`[flow-generation] runner crashed:`, err);
  });

  return c.json({ id: generation.id, status: generation.status }, 201);
});

/* ── GET /api/flows/generations ─ list recent generations in the workspace ── */
flowGenerationRoutes.get("/generations", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const limit = Math.min(parseInt(c.req.query("limit") || "20"), 50);
  const generations = await prisma.flowGeneration.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  return c.json(generations.map(publicShape));
});

/* ── GET /api/flows/generations/:id ── */
flowGenerationRoutes.get("/generations/:id", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const g = await prisma.flowGeneration.findFirst({ where: { id, workspaceId } });
  if (!g) return c.json({ error: "Not found" }, 404);
  return c.json(publicShape(g));
});

/* ── POST /api/flows/generations/:id/cancel ─ stop a running generation ── */
flowGenerationRoutes.post("/generations/:id/cancel", requireAuth, write, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const g = await prisma.flowGeneration.findFirst({ where: { id, workspaceId } });
  if (!g) return c.json({ error: "Not found" }, 404);
  if (g.status !== "pending" && g.status !== "running") {
    return c.json({ error: `Generation is already ${g.status}` }, 400);
  }

  // Flip the row to cancelled. The agent loop notices on its next iteration
  // boundary, finalizes its captured steps, and closes the browser.
  await prisma.flowGeneration.update({
    where: { id },
    data: { status: "cancelled" },
  });

  return c.json({ ok: true });
});

/* ── POST /api/flows/generations/:id/accept ─ persist as Flow ── */
flowGenerationRoutes.post("/generations/:id/accept", requireAuth, write, async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const body = await readJsonObject(c);
  const customName =
    typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 200) : null;

  const g = await prisma.flowGeneration.findFirst({ where: { id, workspaceId } });
  if (!g) return c.json({ error: "Not found" }, 404);
  // Allow saving from succeeded runs OR from cancelled runs that captured at
  // least one step — the latter lets users keep useful partial work after
  // stopping early.
  if (g.status !== "succeeded" && g.status !== "cancelled") {
    return c.json({ error: `Cannot accept a ${g.status} generation` }, 400);
  }
  if (g.savedFlowId) {
    return c.json({ error: "Already accepted", flowId: g.savedFlowId }, 400);
  }

  let parsedSteps: FlowStep[] = [];
  try { parsedSteps = JSON.parse(g.steps); } catch { /* ignore */ }
  if (!Array.isArray(parsedSteps) || parsedSteps.length === 0) {
    return c.json({ error: "Generation has no captured steps" }, 400);
  }

  try {
    parsedSteps = generatedSteps(parsedSteps, g.status === "cancelled");
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Invalid generated steps." }, 400);
  }

  const flowName = customName || g.prompt.slice(0, 80);

  const projectId = await checkedProject(c, body.projectId);
  const flow = await prisma.$transaction(async (tx) => {
    const saved = await tx.flow.create({
      data: {
        userId, workspaceId, name: flowName, projectId, source: "ai",
        steps: JSON.stringify(parsedSteps), stepCount: parsedSteps.length,
      },
    });
    const claim = await tx.flowGeneration.updateMany({
      where: { id, workspaceId, status: g.status, steps: g.steps, savedFlowId: null },
      data: { savedFlowId: saved.id },
    });
    if (!claim.count) throw new HTTPException(409, { message: "Generation changed or was already accepted." });
    await captureFlowRevision(tx, workspaceId, saved.id, userId);
    return saved;
  });

  // Migrate the generation's rrweb snapshot (if any) into a FlowSnapshot
  // attached to the new flow. The blob path stays the same on disk; we just
  // point the FlowSnapshot row at it.
  if (g.snapshotBlobPath) {
    await prisma.flowSnapshot.create({
      data: {
        flowId: flow.id,
        blobPath: g.snapshotBlobPath,
        byteSize: g.snapshotByteSize ?? 0,
        durationMs: g.snapshotDurationMs ?? 0,
        viewportWidth: 1280,
        viewportHeight: 720,
        stepCheckpoints: g.snapshotCheckpoints ?? "[]",
      },
    }).catch((err) => {
      console.warn("[generation/accept] failed to attach snapshot to flow:", err);
    });
  }

  return c.json({ flowId: flow.id, name: flow.name }, 201);
});
