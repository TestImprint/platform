import { projectFilter, checkedProject, auditProjectUpdate } from "../projects";
import { canReadWebhook, requireWorkspacePermission } from "../authorization";
import { Hono } from "hono";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import {
  launchSuiteRuns,
  SuiteRunLaunchError,
} from "../suite-runner";
import { validateOutboundUrl } from "../outbound-http";
import { readJsonObject } from "../validation";
import { safeJson } from "../quality-intelligence";
import { isHosted } from "../deployment";
import { assertHostedTarget, assertManagedUrl, isManagedRunner, resolveRunnerLocation } from "../hosted-runners";

export const suiteRoutes = new Hono<AppEnv>();

const MIN_INTERVAL_MINUTES = 5;
const MAX_INTERVAL_MINUTES = 7 * 24 * 60;
const ALLOWED_BROWSERS = new Set(["chromium", "firefox", "webkit"]);

function parseBrowser(value: unknown): string {
  if (typeof value !== "string") return "chromium";
  const next = value.trim().toLowerCase();
  return ALLOWED_BROWSERS.has(next) ? next : "chromium";
}

function parseWebhookUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const next = value.trim();
  try {
    const parsed = new URL(next);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseIntervalMinutes(value: unknown): number | null {
  const next =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : Number.NaN;
  if (!Number.isInteger(next)) return null;
  if (next < MIN_INTERVAL_MINUTES || next > MAX_INTERVAL_MINUTES) return null;
  return next;
}

function parseNextRunAt(value: unknown): Date | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/* ── GET /api/suites ── */
suiteRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");

  const suites = await prisma.suite.findMany({
    where: { workspaceId, projectId: await projectFilter(c) },
    include: { _count: { select: { suiteFlows: true, runs: true, testCases: true } } },
    orderBy: { updatedAt: "desc" },
  });

  return c.json(suites.map((suite) => ({ ...suite, caseCount: suite._count.testCases })));
});

/* ── POST /api/suites ── */
suiteRoutes.post("/", requireAuth, requireWorkspacePermission("suites:write"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);
  const name = typeof body.name === "string" ? body.name.trim() : "";

  if (!name || name.length > 200) {
    return c.json({ error: "Name must be between 1 and 200 characters" }, 400);
  }

  const suite = await prisma.suite.create({
    data: {
      name,
      projectId: await checkedProject(c, body.projectId),
      description: typeof body.description === "string" ? body.description.trim() : null,
      userId,
      workspaceId,
    },
  });

  return c.json(suite, 201);
});

/* ── GET /api/suites/:id ── */
suiteRoutes.get("/:id", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const suite = await prisma.suite.findFirst({
    where: { id, workspaceId },
    include: {
      testCases: {
        where: { workspaceId },
        select: { id: true, title: true, status: true, priority: true },
        orderBy: { title: "asc" },
      },
      suiteFlows: {
        include: { flow: true },
        orderBy: { position: "asc" },
      },
      runs: {
        omit: { alertWebhookUrl: true, browserCloudTarget: true, mobileTarget: true, deviceSessionToken: true, workerClaimToken: true, environmentSnapshot: true, executionDefinition: true, mobileResult: true },
        orderBy: { createdAt: "desc" },
        take: 10,
        include: { flow: { select: { name: true } } },
      },
      schedules: {
        omit: { webhookUrl: !canReadWebhook(c) },
        orderBy: { createdAt: "desc" },
      },
    },
  });

  if (!suite) return c.json({ error: "Not found" }, 404);

  return c.json(suite);
});

/* ── PATCH /api/suites/:id ── */
suiteRoutes.patch("/:id", requireAuth, requireWorkspacePermission("suites:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const body = await readJsonObject(c);
  const data: { name?: string; description?: string | null } = {};

  if (typeof body.name === "string") {
    const name = body.name.trim();
    if (!name || name.length > 200) return c.json({ error: "Invalid name" }, 400);
    data.name = name;
  }

  if ("description" in body) {
    data.description = typeof body.description === "string" ? body.description.trim() : null;
  }

  const projectId = await checkedProject(c, body.projectId);
  const updated = await prisma.$transaction(async tx => {
    const existing = await tx.suite.findFirst({ where: { id, workspaceId } });
    if (!existing) return null;
    await auditProjectUpdate(tx, c, "suite", existing, projectId);
    return tx.suite.update({ where: { id, workspaceId }, data: { ...data, projectId } });
  });

  if (!updated) return c.json({ error: "Not found" }, 404);

  return c.json(updated);
});

/* ── DELETE /api/suites/:id ── */
suiteRoutes.delete("/:id", requireAuth, requireWorkspacePermission("suites:write", "suites:delete"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  // Schedules cascade on delete. Check for them in the delete itself.
  const canManageSchedules = c.get("workspacePermissions").includes("schedules:manage");
  const deleted = await prisma.suite.deleteMany({
    where: { id, workspaceId, ...(!canManageSchedules && { schedules: { none: {} } }) },
  });
  if (!deleted.count) {
    if (!canManageSchedules && await prisma.suiteSchedule.count({ where: { suiteId: id, workspaceId } })) {
      return c.json({ error: "Removing a scheduled suite requires schedules:manage permission." }, 403);
    }
    return c.json({ error: "Not found" }, 404);
  }

  return c.body(null, 204);
});

/* ── POST /api/suites/:id/flows ── */
suiteRoutes.post("/:id/flows", requireAuth, requireWorkspacePermission("suites:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const suite = await prisma.suite.findFirst({ where: { id, workspaceId } });
  if (!suite) return c.json({ error: "Suite not found" }, 404);

  const body = await readJsonObject(c);
  const flowIds: string[] = Array.isArray(body.flowIds) ? body.flowIds : [];

  if (flowIds.length === 0) {
    return c.json({ error: "No flow IDs provided" }, 400);
  }

  const flows = await prisma.flow.findMany({
    where: { id: { in: flowIds }, workspaceId },
    select: { id: true },
  });
  const validIds = new Set(flows.map((f) => f.id));

  const maxPos = await prisma.suiteFlow.aggregate({
    where: { suiteId: id },
    _max: { position: true },
  });
  let position = (maxPos._max.position ?? -1) + 1;

  const created = [];
  for (const flowId of flowIds) {
    if (!validIds.has(flowId)) continue;
    try {
      const sf = await prisma.suiteFlow.create({
        data: { suiteId: id, flowId, position: position++ },
      });
      created.push(sf);
    } catch {
      // Duplicate - skip
    }
  }

  return c.json({ added: created.length }, 201);
});

/* ── DELETE /api/suites/:id/flows/:flowId ── */
suiteRoutes.delete("/:id/flows/:flowId", requireAuth, requireWorkspacePermission("suites:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const flowId = c.req.param("flowId");

  const suite = await prisma.suite.findFirst({ where: { id, workspaceId } });
  if (!suite) return c.json({ error: "Suite not found" }, 404);

  const deleted = await prisma.suiteFlow
    .delete({ where: { suiteId_flowId: { suiteId: id, flowId } } })
    .catch(() => null);

  if (!deleted) return c.json({ error: "Flow not in suite" }, 404);

  return c.body(null, 204);
});

/* ── GET /api/suites/:id/schedules ── */
suiteRoutes.get("/:id/schedules", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const suite = await prisma.suite.findFirst({ where: { id, workspaceId } });
  if (!suite) return c.json({ error: "Suite not found" }, 404);

  const schedules = await prisma.suiteSchedule.findMany({
    where: { suiteId: id, workspaceId },
    omit: { webhookUrl: !canReadWebhook(c) },
    orderBy: { createdAt: "desc" },
  });
  return c.json(schedules);
});

/* ── POST /api/suites/:id/schedules ── */
suiteRoutes.post("/:id/schedules", requireAuth, requireWorkspacePermission("schedules:manage", "runs:execute"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const suite = await prisma.suite.findFirst({ where: { id, workspaceId } });
  if (!suite) return c.json({ error: "Suite not found" }, 404);

  const body = await readJsonObject(c);
  const requestedEnvId =
    typeof body.environmentId === "string" ? body.environmentId.trim() : "";
  const executionConfig = safeJson<Record<string, unknown>>(suite.executionConfig, {});
  assertHostedTarget(body);
  assertHostedTarget(executionConfig);
  const nativeMatrix = executionConfig.mobileMode === "native" && Array.isArray(executionConfig.mobileDeviceIds) && executionConfig.mobileDeviceIds.length > 0;
  const matrixEnvironment = Array.isArray(executionConfig.environmentIds) && executionConfig.environmentIds.length > 0;
  let targetUrl = typeof body.targetUrl === "string" ? body.targetUrl.trim() : "";
  let environmentLabel =
    typeof body.environment === "string" ? body.environment.trim() : "";
  let environmentId: string | null = null;

  if (requestedEnvId) {
    const env = await prisma.environment.findFirst({
      where: { id: requestedEnvId, workspaceId },
      select: { id: true, name: true, baseUrl: true },
    });
    if (!env) return c.json({ error: "Environment not found" }, 404);
    environmentId = env.id;
    targetUrl = env.baseUrl;
    if (!environmentLabel) environmentLabel = env.name;
  } else if (!targetUrl && !nativeMatrix && !matrixEnvironment) {
    return c.json({ error: "Either environmentId or targetUrl is required" }, 400);
  }

  const intervalMinutes = parseIntervalMinutes(body.intervalMinutes);
  if (!intervalMinutes) {
    return c.json(
      {
        error: `intervalMinutes must be an integer between ${MIN_INTERVAL_MINUTES} and ${MAX_INTERVAL_MINUTES}`,
      },
      400,
    );
  }

  let webhookUrl: string | null = null;
  if ("webhookUrl" in body) {
    webhookUrl = parseWebhookUrl(body.webhookUrl);
    if (body.webhookUrl && !webhookUrl) {
      return c.json({ error: "webhookUrl must be a valid http(s) URL" }, 400);
    }
    if (webhookUrl) {
      try {
        await validateOutboundUrl(webhookUrl);
      } catch (error) {
        return c.json(
          { error: error instanceof Error ? error.message : "webhookUrl is not allowed" },
          400,
        );
      }
    }
  }

  const explicitNextRunAt = parseNextRunAt(body.nextRunAt);
  if ("nextRunAt" in body && !explicitNextRunAt) {
    return c.json({ error: "nextRunAt must be a valid ISO date string" }, 400);
  }
  const nextRunAt =
    explicitNextRunAt ??
    new Date(Date.now() + intervalMinutes * 60_000);

  const name =
    typeof body.name === "string" && body.name.trim() !== ""
      ? body.name.trim().slice(0, 120)
      : null;
  const environment = environmentLabel || "staging";
  const browser = parseBrowser(body.browser);
  const requestedLocationId = resolveRunnerLocation(workspaceId, typeof body.locationId === "string" ? body.locationId.trim() : "");
  let privateLocationId: string | null = null;
  if (requestedLocationId) {
    const location = await prisma.privateLocation.findFirst({
      where: { id: requestedLocationId, workspaceId, active: true },
      select: { id: true },
    });
    if (!location) return c.json({ error: "Private location not found" }, 404);
    privateLocationId = location.id;
  }

  const managed = isManagedRunner(workspaceId, privateLocationId);
  if (managed && targetUrl) assertManagedUrl(targetUrl);
  const schedule = await prisma.suiteSchedule.create({
    data: {
      suiteId: id,
      userId,
      workspaceId,
      environmentId,
      name,
      targetUrl,
      environment,
      browser,
      intervalMinutes,
      nextRunAt,
      active: body.active !== false,
      webhookUrl,
      privateLocationId,
      ...(isHosted() ? { executionConfig: JSON.stringify({ managedRunner: managed }) } : {}),
    },
  });

  return c.json(schedule, 201);
});

/* ── PATCH /api/suites/:id/schedules/:scheduleId ── */
suiteRoutes.patch("/:id/schedules/:scheduleId", requireAuth, requireWorkspacePermission("schedules:manage", "runs:execute"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const scheduleId = c.req.param("scheduleId");

  const schedule = await prisma.suiteSchedule.findFirst({
    where: { id: scheduleId, suiteId: id, workspaceId },
    include: { suite: { select: { executionConfig: true } } },
  });
  if (!schedule) return c.json({ error: "Schedule not found" }, 404);

  const body = await readJsonObject(c);
  assertHostedTarget(body);
  const data: {
    name?: string | null;
    active?: boolean;
    targetUrl?: string;
    environment?: string;
    browser?: string;
    intervalMinutes?: number;
    nextRunAt?: Date;
    webhookUrl?: string | null;
    privateLocationId?: string | null;
    executionConfig?: string;
  } = {};

  if ("name" in body) {
    if (typeof body.name === "string") {
      const next = body.name.trim();
      data.name = next ? next.slice(0, 120) : null;
    } else {
      data.name = null;
    }
  }
  if ("active" in body) data.active = body.active === true;
  if ("targetUrl" in body) {
    const targetUrl = typeof body.targetUrl === "string" ? body.targetUrl.trim() : "";
    if (!targetUrl) return c.json({ error: "targetUrl must be non-empty" }, 400);
    data.targetUrl = targetUrl;
  }
  if ("environment" in body) {
    const environment =
      typeof body.environment === "string" ? body.environment.trim() : "";
    if (!environment) return c.json({ error: "environment must be non-empty" }, 400);
    data.environment = environment;
  }
  if ("browser" in body) data.browser = parseBrowser(body.browser);
  if ("intervalMinutes" in body) {
    const intervalMinutes = parseIntervalMinutes(body.intervalMinutes);
    if (!intervalMinutes) {
      return c.json(
        {
          error: `intervalMinutes must be an integer between ${MIN_INTERVAL_MINUTES} and ${MAX_INTERVAL_MINUTES}`,
        },
        400,
      );
    }
    data.intervalMinutes = intervalMinutes;
  }
  if ("nextRunAt" in body) {
    const nextRunAt = parseNextRunAt(body.nextRunAt);
    if (!nextRunAt) return c.json({ error: "nextRunAt must be a valid ISO date string" }, 400);
    data.nextRunAt = nextRunAt;
  }
  if ("webhookUrl" in body) {
    const webhookUrl = parseWebhookUrl(body.webhookUrl);
    if (body.webhookUrl && !webhookUrl) {
      return c.json({ error: "webhookUrl must be a valid http(s) URL" }, 400);
    }
    if (webhookUrl) {
      try {
        await validateOutboundUrl(webhookUrl);
      } catch (error) {
        return c.json(
          { error: error instanceof Error ? error.message : "webhookUrl is not allowed" },
          400,
        );
      }
    }
    data.webhookUrl = webhookUrl;
  }
  if ("locationId" in body) {
    const requestedLocationId = resolveRunnerLocation(workspaceId, typeof body.locationId === "string" ? body.locationId.trim() : "");
    if (!requestedLocationId) {
      data.privateLocationId = null;
    } else {
      const location = await prisma.privateLocation.findFirst({
        where: { id: requestedLocationId, workspaceId, active: true },
        select: { id: true },
      });
      if (!location) return c.json({ error: "Private location not found" }, 404);
      data.privateLocationId = location.id;
    }
  }

  if (Object.keys(data).length === 0) {
    return c.json({ error: "No updatable fields provided" }, 400);
  }

  if (isHosted() && data.active !== false) {
    const locationId = data.privateLocationId ?? schedule.privateLocationId;
    if (!locationId) return c.json({ error: "Select the runner for this schedule before enabling it." }, 409);
    const overrides = safeJson<Record<string, unknown>>(schedule.executionConfig, {});
    const config = safeJson<Record<string, unknown>>(schedule.suite.executionConfig, {});
    const managed = isManagedRunner(workspaceId, locationId);
    if (!("locationId" in body) && overrides.managedRunner !== managed) {
      return c.json({ error: "Confirm the runner for this schedule before enabling it." }, 409);
    }
    assertHostedTarget({ browser: data.browser ?? schedule.browser, webhookUrl: "webhookUrl" in data ? data.webhookUrl : schedule.webhookUrl });
    assertHostedTarget(config);
    assertHostedTarget(overrides);
    const targetUrl = data.targetUrl ?? schedule.targetUrl;
    if (managed && targetUrl) assertManagedUrl(targetUrl);
    data.executionConfig = JSON.stringify({ ...overrides, managedRunner: managed });
  }
  const updated = await prisma.suiteSchedule.update({
    where: { id: scheduleId },
    // Future executions run with the permissions of the last editor.
    data: { ...data, userId: c.get("userId") },
  });
  return c.json(updated);
});

/* ── DELETE /api/suites/:id/schedules/:scheduleId ── */
suiteRoutes.delete("/:id/schedules/:scheduleId", requireAuth, requireWorkspacePermission("schedules:manage"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const scheduleId = c.req.param("scheduleId");

  const schedule = await prisma.suiteSchedule.findFirst({
    where: { id: scheduleId, suiteId: id, workspaceId },
  });
  if (!schedule) return c.json({ error: "Schedule not found" }, 404);

  await prisma.suiteSchedule.delete({ where: { id: scheduleId } });
  return c.body(null, 204);
});

/* ── POST /api/suites/:id/run ── */
suiteRoutes.post("/:id/run", requireAuth, requireWorkspacePermission("runs:execute"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const body = await readJsonObject(c);
  assertHostedTarget(body);
  const requestedEnvId =
    typeof body.environmentId === "string" ? body.environmentId.trim() : "";
  const adHocTargetUrl =
    typeof body.targetUrl === "string" ? body.targetUrl.trim() : "";

  const environment = typeof body.environment === "string" ? body.environment.trim() : "staging";
  const browser = parseBrowser(body.browser);
  const requestedLocationId =
    typeof body.locationId === "string" ? body.locationId.trim() : "";
  let executionMode: "cloud" | "private" = "cloud";
  let privateLocationId: string | null = null;
  if (requestedLocationId) {
    const location = await prisma.privateLocation.findFirst({
      where: { id: requestedLocationId, workspaceId, active: true },
      select: { id: true },
    });
    if (!location) return c.json({ error: "Private location not found" }, 404);
    executionMode = "private";
    privateLocationId = location.id;
  }

  try {
    const commitSha =
      typeof body.commitSha === "string" && /^[0-9a-f]{7,40}$/i.test(body.commitSha.trim())
        ? body.commitSha.trim()
        : null;
    const repoSlug =
      typeof body.repoSlug === "string" && /^[^/\s]+\/[^/\s]+$/.test(body.repoSlug.trim())
        ? body.repoSlug.trim()
        : null;
    const bodyExecutionConfig =
      body.executionConfig && typeof body.executionConfig === "object" && !Array.isArray(body.executionConfig)
        ? body.executionConfig as Record<string, unknown>
        : {};
    const parameters = body.parameters && typeof body.parameters === "object" && !Array.isArray(body.parameters)
      ? body.parameters as Record<string, unknown>
      : undefined;
    const launched = await launchSuiteRuns({
      suiteId: id,
      userId,
      workspaceId,
      targetUrl: adHocTargetUrl || "",
      environment,
      browser,
      triggerSource: "manual",
      executionMode,
      privateLocationId,
      environmentId: requestedEnvId || null,
      executionConfig: { ...bodyExecutionConfig, ...(parameters ? { parameters } : {}) },
      commitSha,
      repoSlug,
    });
    return c.json(launched, 201);
  } catch (err) {
    if (err instanceof SuiteRunLaunchError) {
      return c.json({ error: err.message }, err.status);
    }
    throw err;
  }
});
