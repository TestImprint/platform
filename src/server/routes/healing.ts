import { projectFilter } from "../projects";
import { requireWorkspacePermission } from "../authorization";
import { Hono } from "hono";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { readJsonObject } from "../validation";
import { emitHealApproved } from "../events/hooks";
import { canHealSelector } from "../../lib/runner/assertions";
import type { FlowStep } from "../../lib/runner/types";
import { HTTPException } from "hono/http-exception";
import { changeDefinition } from "../definitions";

export const healingRoutes = new Hono<AppEnv>();

/* ── GET /api/healing ── */
healingRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");

  const suggestions = await prisma.healSuggestion.findMany({
    where: { workspaceId, flow: { projectId: await projectFilter(c) } },
    include: {
      flow: { select: { name: true } },
      run: { select: { targetUrl: true, createdAt: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return c.json(suggestions);
});

/* ── PATCH /api/healing/:id ── */
healingRoutes.patch("/:id", requireAuth, requireWorkspacePermission("flows:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const suggestion = await prisma.healSuggestion.findFirst({
    where: { id, workspaceId },
  });

  if (!suggestion) return c.json({ error: "Not found" }, 404);

  if (suggestion.status !== "pending") {
    return c.json({ error: "Already reviewed" }, 400);
  }

  const body = await readJsonObject(c);
  const action = body.action;

  if (action !== "approve" && action !== "reject") {
    return c.json({ error: "action must be 'approve' or 'reject'" }, 400);
  }

  const review = {
    where: { id, workspaceId, status: "pending" },
    data: { status: action === "approve" ? "approved" : "rejected", reviewedAt: new Date() },
  };
  if (action === "reject") return c.json(await prisma.healSuggestion.update(review));

  // Suggestions can predate an edit or the assertion-healing guard. Re-read
  // the current step inside the same transaction that records the decision.
  const updated = await changeDefinition(workspaceId, "flow", suggestion.flowId, c.get("userId"), async (tx) => {
    const flow = await tx.flow.findFirstOrThrow({ where: { id: suggestion.flowId, workspaceId } });
    const steps = JSON.parse(flow.steps) as FlowStep[];
    const matches = steps.filter((item) => item.id === suggestion.stepId);
    const step = matches[0];
    if (matches.length !== 1 || !canHealSelector(step) || step.selector !== suggestion.originalSelector ||
        !suggestion.suggestedSelector.trim()) {
      throw new HTTPException(409, { message: "This suggestion no longer applies to an eligible interaction." });
    }
    step.selector = suggestion.suggestedSelector;
    await tx.flow.update({ where: { id: flow.id }, data: { steps: JSON.stringify(steps) } });
    return tx.healSuggestion.update(review);
  });
  emitHealApproved(updated);

  return c.json(updated);
});
