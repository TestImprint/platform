import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { deleteFlowArtifacts } from "../flow-artifacts";
import { z } from "zod";
import { ACTIVATION_EVENTS, getActivationStatus } from "../activation";
import { readJsonWithSchema } from "../validation";

export const onboardingRoutes = new Hono<AppEnv>();

const DEMO_FLOW_NAME = "Demo · Login flow";
const DEMO_SUITE_NAME = "Demo · Smoke tests";
const DEMO_SUITE_DESCRIPTION = "Sample suite - feel free to delete from Settings → Demo data.";
const createDemo = requireWorkspacePermission("flows:write", "suites:write");
const deleteDemo = requireWorkspacePermission("flows:write", "flows:delete", "suites:write", "suites:delete", "schedules:manage");

/* ── GET /api/onboarding/status ──────────────────────────────────────────── */
onboardingRoutes.get("/status", requireAuth, async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");

  return c.json(await getActivationStatus(workspaceId, userId));
});

onboardingRoutes.post("/events", requireAuth, async (c) => {
  const { name } = await readJsonWithSchema(c, z.object({ name: z.enum(ACTIVATION_EVENTS) }).strict());
  const workspaceId = c.get("workspaceId");
  const userId = c.get("userId");
  await prisma.activationEvent.upsert({
    where: { workspaceId_userId_name: { workspaceId, userId, name } },
    create: { workspaceId, userId, name },
    update: {},
  });
  return c.json({ ok: true });
});

/* ── POST /api/onboarding/dismiss ────────────────────────────────────────── */
onboardingRoutes.post("/dismiss", requireAuth, async (c) => {
  const userId = c.get("userId");
  await prisma.user.update({
    where: { id: userId },
    data: { onboardingDismissedAt: new Date() },
  });
  return c.json({ ok: true });
});

/* ── POST /api/onboarding/restore - un-dismiss ───────────────────────────── */
onboardingRoutes.post("/restore", requireAuth, async (c) => {
  const userId = c.get("userId");
  await prisma.user.update({
    where: { id: userId },
    data: { onboardingDismissedAt: null },
  });
  return c.json({ ok: true });
});

/* ── POST /api/onboarding/seed - populate workspace with demo data ───────── */
onboardingRoutes.post("/seed", requireAuth, createDemo, async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  return c.json(await prisma.$transaction(tx => seedDemo(tx, workspaceId, userId)));
});

async function seedDemo(tx: Prisma.TransactionClient, workspaceId: string, userId: string) {
  // Another member may have added flows since this user's checklist loaded.
  if (await tx.flow.findFirst({ where: { workspaceId }, select: { id: true } })) {
    return { ok: true, seeded: false, message: "This workspace already has flows. Your existing data was preserved." };
  }

  const now = Date.now();
  const daysAgo = (n: number, hour = 9) => {
    const d = new Date(now);
    d.setDate(d.getDate() - n);
    d.setHours(hour, 0, 0, 0);
    return d;
  };

  // ── Demo flow with realistic step shape ──────────────────────────────────
  const demoSteps = [
    { id: "d1", action: "navigate", selector: "body", value: "https://app.example.com/login", tag_name: "body", text_content: "", timestamp: now, url: "https://app.example.com/login", source: "demo" },
    { id: "d2", action: "click", selector: "input#email", tag_name: "input", text_content: "", timestamp: now, url: "https://app.example.com/login", source: "demo" },
    { id: "d3", action: "input", selector: "input#email", value: "demo@example.com", tag_name: "input", timestamp: now, url: "https://app.example.com/login", source: "demo" },
    { id: "d4", action: "input", selector: "input#password", value: "••••••", tag_name: "input", timestamp: now, url: "https://app.example.com/login", source: "demo" },
    { id: "d5", action: "click", selector: "button[type='submit']", tag_name: "button", text_content: "Sign in", timestamp: now, url: "https://app.example.com/login", source: "demo" },
  ];

  const flow = await tx.flow.create({
    data: {
      userId,
      workspaceId,
      name: DEMO_FLOW_NAME,
      source: "demo",
      steps: JSON.stringify(demoSteps),
      stepCount: demoSteps.length,
    },
  });

  const suite = await tx.suite.create({
    data: {
      userId,
      workspaceId,
      name: DEMO_SUITE_NAME,
      description: DEMO_SUITE_DESCRIPTION,
    },
  });
  await tx.suiteFlow.create({
    data: { suiteId: suite.id, flowId: flow.id, position: 0 },
  });

  // ── Three runs across recent days: passed / failed / passed ──────────────
  const runPlan: Array<{ daysAgo: number; status: string; duration: number; failAt: number | null }> = [
    { daysAgo: 2, status: "passed", duration: 4200, failAt: null },
    { daysAgo: 1, status: "failed", duration: 5500, failAt: 1 },
    { daysAgo: 0, status: "passed", duration: 4100, failAt: null },
  ];

  const runs: { id: string; failAt: number | null }[] = [];
  for (const plan of runPlan) {
    const created = daysAgo(plan.daysAgo);
    const finished = new Date(created.getTime() + plan.duration);

    const run = await tx.run.create({
      data: {
        userId,
        workspaceId,
        flowId: flow.id,
        suiteId: suite.id,
        targetUrl: "https://staging.example.com",
        environment: "staging",
        browser: "chromium",
        triggerSource: "manual",
        executionMode: "cloud",
        status: plan.status,
        duration: plan.duration,
        createdAt: created,
        finishedAt: finished,
      },
    });
    runs.push({ id: run.id, failAt: plan.failAt });

    for (let i = 0; i < demoSteps.length; i++) {
      const step = demoSteps[i];
      let stepStatus = "passed";
      let errorMessage: string | null = null;
      if (plan.failAt === i) {
        stepStatus = "failed";
        errorMessage = `Timeout 5000ms exceeded waiting for selector "${step.selector}"`;
      } else if (plan.failAt !== null && i > plan.failAt) {
        stepStatus = "skipped";
      }
      await tx.stepResult.create({
        data: {
          runId: run.id,
          stepIndex: i,
          stepId: step.id,
          action: step.action,
          selector: step.selector,
          status: stepStatus,
          errorMessage,
          duration: stepStatus === "passed" ? 200 + Math.floor(Math.random() * 800) : stepStatus === "skipped" ? null : 5000,
        },
      });
    }
  }

  // ── One pending heal suggestion on the failed run ────────────────────────
  const failedRun = runs.find((r) => r.failAt !== null);
  if (failedRun) {
    await tx.healSuggestion.create({
      data: {
        userId,
        workspaceId,
        runId: failedRun.id,
        flowId: flow.id,
        stepIndex: 1,
        stepId: "d2",
        originalSelector: "input#email",
        suggestedSelector: "[data-testid='email-input']",
        confidence: 0.92,
        reasoning:
          "The email input no longer has an id attribute, but a data-testid was added. The new selector is more stable and recommended for automated testing.",
        status: "pending",
      },
    });
  }

  return { ok: true, seeded: true, flowId: flow.id, suiteId: suite.id, runCount: runs.length };
}

/* ── DELETE /api/onboarding/seed - remove demo data ──────────────────────── */
onboardingRoutes.delete("/seed", requireAuth, deleteDemo, async (c) => {
  const workspaceId = c.get("workspaceId");
  const demoFlows = await prisma.$transaction(async tx => {
    const flows = await tx.flow.findMany({
      where: { workspaceId, source: "demo" },
      select: {
        id: true,
        snapshot: { select: { blobPath: true } },
        runs: { select: { id: true } },
      },
    });
    if (!flows.length) return flows;

    // Never remove a same-named personal suite or one containing real flows.
    const demoIds = { in: flows.map(flow => flow.id) };
    await tx.suite.deleteMany({
      where: {
        workspaceId, name: DEMO_SUITE_NAME, description: DEMO_SUITE_DESCRIPTION,
        suiteFlows: { some: { flowId: demoIds }, every: { flowId: demoIds } },
      },
    });
    await tx.flow.deleteMany({ where: { workspaceId, source: "demo", id: demoIds } });
    return flows;
  });
  if (demoFlows.length === 0) {
    return c.json({ ok: true, removed: 0, message: "Demo data was already cleared. Your existing flows were preserved." });
  }

  await Promise.all(
    demoFlows.map((flow) => deleteFlowArtifacts(workspaceId, flow)),
  );
  return c.json({ ok: true, removed: demoFlows.length });
});
