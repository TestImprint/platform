import { projectFilter, checkedProject, auditProjectUpdate } from "../projects";
import { normalizeExecutionParameters } from "../../lib/product-namespace";
import { HTTPException } from "hono/http-exception";
import type { FlowStep } from "../../lib/runner/types";
import { requireWorkspacePermission } from "../authorization";
import { Hono } from "hono";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { isHosted } from "../deployment";
import { recorderSteps, requireFlowPublisher } from "../hosted-recorder";
import { launchRunWorker } from "../run-launcher";
import { assertHostedTarget, assertManagedSteps, assertManagedUrl, isManagedRunner, resolveRunnerLocation } from "../hosted-runners";
import { checkHostedRunQuota } from "../hosted-quotas";
import {
  writeSnapshot,
  readSnapshot,
  deleteSnapshot,
  MAX_SNAPSHOT_BYTES,
} from "../snapshot-storage";
import { consumeRecordingSession } from "../recording-sessions";
import { eventStreamDurationMs } from "../rrweb";
import { deleteFlowArtifacts } from "../flow-artifacts";
import { flowPreview } from "../flow-preview";
import { getFlowLibrary } from "../flow-library";
import { readJsonObject } from "../validation";
import { getQualityPolicy, safeJson } from "../quality-intelligence";
import { captureFlowRevision, changeDefinition, freezeFlowDefinition, freezeRunEnvironment, readExecutionDefinition } from "../definitions";
import { contextOptions, resolveDeviceProfile } from "../device-profiles";
import { validateMobileStep } from "../../lib/mobile/validation";
import { resolveBrowserCloudTarget } from "../browser-cloud";
import { freezeMobileTarget } from "../device-lab";
import { normalizeAssertion, validatePublishedStep } from "../../lib/runner/assertions";
import { validateApiStep } from "../../lib/runner/api-steps";
import { validateBrowserContextStep,assertBrowserJourneySupport } from "../../lib/browser-cloud/context";
import { validateWebAuthnStep } from "../../lib/browser-cloud/webauthn";
import { validateAdvancedStep } from "../../lib/runner/advanced-types";
import { validateNetworkMocks } from "../../lib/runner/advanced-network";
import { assertRunnerLabTarget } from "../advanced-execution";

export const flowRoutes = new Hono<AppEnv>();

/* ── POST /api/flows - publish a flow from the recorder ── */
flowRoutes.post("/", requireFlowPublisher, requireWorkspacePermission("flows:write"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  let steps = Array.isArray(body.steps) ? body.steps : null;
  const source = typeof body.source === "string" ? body.source : "web";
  const suiteId = typeof body.suiteId === "string" ? body.suiteId : null;
  const recordingSessionId =
    typeof body.recordingSessionId === "string" ? body.recordingSessionId : null;

  if (!name || !steps) {
    return c.json({ error: "name and steps[] are required" }, 400);
  }
  const desktopSuiteId = c.get("desktopSuiteId");
  if (desktopSuiteId) {
    if (body.source !== "web" || suiteId !== desktopSuiteId || body.projectId !== undefined || body.recordingSessionId !== undefined) {
      return c.json({ error: "Publish a web recording to the suite that opened the recorder." }, 403);
    }
    steps = recorderSteps("web", steps);
  } else if (isHosted() && source === "extension") {
    if (c.req.header("X-Recorder-User") !== userId || c.req.header("X-Workspace") !== workspaceId) {
      return c.json({ error: "Your account or workspace changed. Reopen the recorder and confirm the destination." }, 409);
    }
    steps = recorderSteps("extension", steps);
  }
  try { for (const step of steps) { validatePublishedStep(step); validateApiStep(step); validateMobileStep(step); validateAdvancedStep(step); validateBrowserContextStep(step); validateWebAuthnStep(step); } } catch (error) { return c.json({ error: error instanceof Error ? error.message : "Invalid step." }, 400); }

  if (suiteId && !c.get("workspacePermissions").includes("suites:write")) {
    return c.json({ error: "Adding a flow to a suite requires suites:write permission." }, 403);
  }
  const suite = suiteId
    ? await prisma.suite.findFirst({ where: { id: suiteId, workspaceId } })
    : null;

  if (suiteId && !suite) {
    return c.json({ error: "Suite not found" }, 404);
  }

  const projectId = body.projectId === undefined ? suite?.projectId : await checkedProject(c, body.projectId);
  const flow = await prisma.$transaction(async tx => {
    const created = await tx.flow.create({
      data: {
        name, source, projectId, steps: JSON.stringify(steps.map(normalizeAssertion)),
        stepCount: steps.length, userId, workspaceId,
      },
    });
    await captureFlowRevision(tx, workspaceId, created.id, userId);
    if (suite) await tx.suiteFlow.create({ data: { suiteId: suite.id, flowId: created.id } });
    return created;
  });

  // If the recorder captured an rrweb event stream during this session,
  // migrate it to a FlowSnapshot row attached to the new flow. The session
  // is workspace-scoped so a buffer recorded in a different workspace can't
  // be claimed here.
  let snapshotInfo: { byteSize: number; truncated: boolean } | null = null;
  if (typeof recordingSessionId === "string" && recordingSessionId) {
    const session = consumeRecordingSession(recordingSessionId, workspaceId);
    if (session && session.events.length > 0) {
      try {
        const eventsJson = JSON.stringify(session.events);
        const stored = await writeSnapshot(workspaceId, flow.id, eventsJson);
        await prisma.flowSnapshot.create({
          data: {
            flowId: flow.id,
            blobPath: stored.blobPath,
            byteSize: stored.byteSize,
            durationMs: eventStreamDurationMs(session.events),
            viewportWidth: session.viewport.width,
            viewportHeight: session.viewport.height,
            stepCheckpoints: JSON.stringify(session.checkpoints),
          },
        });
        snapshotInfo = { byteSize: stored.byteSize, truncated: session.truncated };
      } catch (err) {
        console.warn("[flows] failed to attach recording snapshot:", err);
        // Non-fatal — the flow is already persisted. The user just doesn't
        // get a Replay tab; they can still run the flow normally.
      }
    }
  }

  return c.json(
    {
      id: flow.id,
      name: flow.name,
      projectId: flow.projectId,
      ...(snapshotInfo
        ? {
            snapshot: {
              byteSize: snapshotInfo.byteSize,
              truncated: snapshotInfo.truncated,
            },
          }
        : {}),
    },
    201,
  );
});

/* ── GET /api/flows - list flows for the current workspace ── */
flowRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const projectId = await projectFilter(c);
  if (c.req.query("view") === "library") {
    c.header("Cache-Control", "no-store");
    return c.json(await getFlowLibrary(workspaceId, projectId));
  }

  const flows = await prisma.flow.findMany({
    where: { workspaceId, projectId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      projectId: true,
      source: true,
      stepCount: true,
      createdAt: true,
    },
  });

  return c.json(flows);
});

flowRoutes.get("/:id/preview", requireAuth, async (c) => {
  c.header("Cache-Control", "no-store");
  const preview = await flowPreview(c.get("workspaceId"), c.req.param("id"), c.req.query("runId"));
  if (!preview) return c.json({ error: "Not found" }, 404);
  return c.json(preview);
});

/* ── GET /api/flows/:id ── */
flowRoutes.get("/:id", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const flow = await prisma.flow.findFirst({
    where: { id, workspaceId },
  });

  if (!flow) return c.json({ error: "Not found" }, 404);

  const healedSteps = await prisma.healSuggestion.findMany({
    where: { flowId: id, status: "approved" },
    select: { stepId: true, originalSelector: true },
  });

  const healedMap: Record<string, string> = {};
  for (const h of healedSteps) {
    healedMap[h.stepId] = h.originalSelector;
  }

  return c.json({ ...flow, healedMap });
});

/* ── GET /api/flows/:id/export/playwright ── */
flowRoutes.get("/:id/export/playwright", requireAuth, requireWorkspacePermission("flows:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const flow = await prisma.flow.findFirst({
    where: { id, workspaceId },
  });

  if (!flow) return c.json({ error: "Not found" }, 404);

  const { exportPlaywrightSpec } = await import("../../lib/export/playwright");
  if (flow.externalTestKey) return c.json({ error: "Imported outcomes do not contain an executable flow." }, 422);
  const frozen = await prisma.$transaction((tx) => freezeFlowDefinition(tx, workspaceId, id, c.get("userId")));
  const definition = readExecutionDefinition(frozen.executionDefinition)!;
  const steps = definition.steps;
  if (definition.networkMocks.length) return c.json({ error: "Use Export automation to review network mock compatibility." }, 422);

  if (steps.some((step: FlowStep) => step.action === "api" || step.action === "mobile")) {
    return c.json({ error: "API request steps require the TestImprint runner. Native mobile steps require a Device Lab runner. Playwright export supports browser steps only." }, 422);
  }
  let scriptContent: string;
  try { scriptContent = exportPlaywrightSpec(flow.name, steps); } catch (error) { return c.json({ error: error instanceof Error ? error.message : "Unsupported export." }, 422); }

  const safeFilename = flow.name.replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
  c.header("Content-Type", "application/typescript");
  c.header("Content-Disposition", `attachment; filename="${safeFilename}.spec.ts"`);
  
  return c.body(scriptContent);
});

/* ── PATCH /api/flows/:id - rename and/or replace steps ── */
flowRoutes.patch("/:id", requireAuth, requireWorkspacePermission("flows:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const body = await readJsonObject(c);

  const data: {
    name?: string;
    steps?: string;
    stepCount?: number;
    setupSteps?: string;
    teardownSteps?: string;
    fragmentIds?: string;
    dependencies?: string;
    networkMocks?: string;
  } = {};

  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 200) {
      return c.json({ error: "Name must be between 1 and 200 characters" }, 400);
    }
    data.name = name;
  }

  if (body.steps !== undefined) {
    if (!Array.isArray(body.steps)) {
      return c.json({ error: "steps must be an array" }, 400);
    }
    for (const [i, s] of body.steps.entries()) {
      if (!s || typeof s !== "object" || typeof s.action !== "string") {
        return c.json({ error: `Invalid step at index ${i}` }, 400);
      }
      try { validatePublishedStep(s); validateApiStep(s); validateMobileStep(s); validateAdvancedStep(s); validateBrowserContextStep(s); validateWebAuthnStep(s); } catch (error) { return c.json({ error: error instanceof Error ? error.message : `Invalid step at index ${i}` }, 400); }
    }
    data.steps = JSON.stringify(body.steps.map(normalizeAssertion));
    data.stepCount = body.steps.length;
  }

  for (const field of ["setupSteps", "teardownSteps"] as const) {
    if (body[field] === undefined) continue;
    if (!Array.isArray(body[field]) || body[field].length > 500) {
      return c.json({ error: `${field} must be an array with at most 500 steps` }, 400);
    }
    if (body[field].some((step) => !step || typeof step !== "object" || typeof step.action !== "string")) {
      return c.json({ error: `${field} contains an invalid step` }, 400);
    }
    data[field] = JSON.stringify(body[field].map(normalizeAssertion));
    try { for (const step of body[field]) { validatePublishedStep(step); validateApiStep(step); validateMobileStep(step); validateAdvancedStep(step); validateBrowserContextStep(step); validateWebAuthnStep(step); } } catch (error) { return c.json({ error: error instanceof Error ? error.message : "Invalid step." }, 400); }
  }

  if (body.fragmentIds !== undefined) {
    const rawFragmentIds = body.fragmentIds;
    const ids = Array.isArray(rawFragmentIds)
      ? rawFragmentIds.filter((value): value is string => typeof value === "string")
      : [];
    if (!Array.isArray(rawFragmentIds) || ids.length !== rawFragmentIds.length || ids.length > 50) {
      return c.json({ error: "fragmentIds must contain at most 50 IDs" }, 400);
    }
    const count = await prisma.flowFragment.count({ where: { id: { in: ids }, workspaceId } });
    if (count !== new Set(ids).size) return c.json({ error: "One or more fragments are invalid" }, 400);
    data.fragmentIds = JSON.stringify([...new Set(ids)]);
  }

  if (body.dependencies !== undefined) {
    const rawDependencies = body.dependencies;
    const ids = Array.isArray(rawDependencies)
      ? rawDependencies.filter((value): value is string => typeof value === "string" && value !== id)
      : [];
    if (!Array.isArray(rawDependencies) || ids.length !== rawDependencies.length || ids.length > 20) {
      return c.json({ error: "dependencies must contain at most 20 other flow IDs" }, 400);
    }
    const count = await prisma.flow.count({ where: { id: { in: ids }, workspaceId } });
    if (count !== new Set(ids).size) return c.json({ error: "One or more dependencies are invalid" }, 400);
    data.dependencies = JSON.stringify([...new Set(ids)]);
  }

  if (body.networkMocks !== undefined) {
    if (!Array.isArray(body.networkMocks) || body.networkMocks.length > 100) {
      return c.json({ error: "networkMocks must be an array with at most 100 rules" }, 400);
    }
    for (const mock of body.networkMocks) {
      if (!mock || typeof mock !== "object" || typeof mock.url !== "string" || !mock.url.trim()) {
        return c.json({ error: "Each network mock needs a URL pattern" }, 400);
      }
      if (mock.status !== undefined && (!Number.isInteger(mock.status) || mock.status < 100 || mock.status > 599)) {
        return c.json({ error: "Network mock status must be between 100 and 599" }, 400);
      }
    }
    data.networkMocks = JSON.stringify(body.networkMocks);
    try { validateNetworkMocks(body.networkMocks); } catch (error) { return c.json({ error: error instanceof Error ? error.message : "Invalid network mocks." }, 400); }
  }

  if (Object.keys(data).length === 0 && body.projectId === undefined) {
    return c.json({ error: "No updatable fields provided" }, 400);
  }

  // Verify ownership before updating - Prisma's update doesn't accept compound where without unique
  const existing = await prisma.flow.findFirst({ where: { id, workspaceId }, select: { id: true, projectId: true } });
  if (!existing) return c.json({ error: "Not found" }, 404);

  const projectId = await checkedProject(c, body.projectId);
  const write = async (tx: import("@prisma/client").Prisma.TransactionClient) => {
    const updated = await tx.flow.update({ where: { id, workspaceId }, data: { ...data, projectId } });
    await auditProjectUpdate(tx, c, "flow", existing, projectId);
    return updated;
  };
  const updated = Object.keys(data).length
    ? await changeDefinition(workspaceId, "flow", id, c.get("userId"), write)
    : await prisma.$transaction(write);
  return c.json({ id: updated.id, projectId: updated.projectId, name: updated.name, stepCount: updated.stepCount });
});

/* ── DELETE /api/flows/:id ── */
flowRoutes.delete("/:id", requireAuth, requireWorkspacePermission("flows:write", "flows:delete"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const existing = await prisma.flow.findFirst({
    where: { id, workspaceId },
    select: {
      id: true,
      snapshot: { select: { blobPath: true } },
      runs: { select: { id: true } },
    },
  });
  if (!existing) return c.json({ error: "Not found" }, 404);

  await prisma.$transaction(async (tx) => {
    if (await tx.runDataLease.count({ where: { workspaceId, status: { not: "released" }, run: { flowId: id } } })) throw new HTTPException(409, { message: "Complete managed test-data cleanup before deleting this flow and its run history." });
    await tx.flow.delete({ where: { id } });
  });
  await deleteFlowArtifacts(workspaceId, existing);
  return c.body(null, 204);
});

/* ── POST /api/flows/:id/run ── */
flowRoutes.post("/:id/run", requireAuth, requireWorkspacePermission("runs:execute"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const flow = await prisma.flow.findFirst({ where: { id, workspaceId } });
  if (!flow) return c.json({ error: "Flow not found" }, 404);

  if (flow.externalTestKey) return c.json({ error: "This flow represents an external test report. Run it in its framework and upload the results in Settings → Reporters." }, 422);

  const body = await readJsonObject(c);
  assertHostedTarget(body);
  const browserCloudTargetId=typeof body.browserCloudTargetId==="string"?body.browserCloudTargetId.trim():"";
  const mobileDeviceId = typeof body.mobileDeviceId === "string" ? body.mobileDeviceId.trim() : "";
  const mobileMode = body.mobileMode === "native" || flow.source === "mobile" && body.mobileMode !== "web" ? "native" : "web";
  const requestedBrowser = typeof body.browser === "string" ? body.browser.trim() : "chromium";
  const browser = ["chromium", "firefox", "webkit"].includes(requestedBrowser)
    ? requestedBrowser
    : "chromium";
  const requestedEnvId =
    typeof body.environmentId === "string" ? body.environmentId.trim() : "";
  const adHocTargetUrl =
    typeof body.targetUrl === "string" ? body.targetUrl.trim() : "";

  let environmentId: string | null = null;
  let targetUrl = "";
  let environmentLabel = typeof body.environment === "string" ? body.environment.trim() : "";

  if (requestedEnvId) {
    const env = await prisma.environment.findFirst({
      where: { id: requestedEnvId, workspaceId },
      select: { id: true, name: true, baseUrl: true },
    });
    if (!env) return c.json({ error: "Environment not found" }, 404);
    environmentId = env.id;
    targetUrl = env.baseUrl;
    if (!environmentLabel) environmentLabel = env.name;
  } else if (adHocTargetUrl) {
    targetUrl = adHocTargetUrl;
    if (!environmentLabel) environmentLabel = "ad-hoc";
  } else if (mobileDeviceId && mobileMode === "native") {
    targetUrl = `native://${typeof body.appBuildId === "string" ? body.appBuildId : "application"}`;
    environmentLabel ||= "device";
  } else {
    return c.json({ error: "Either environmentId or targetUrl is required" }, 400);
  }

  const requestedLocationId = resolveRunnerLocation(workspaceId, typeof body.locationId === "string" ? body.locationId.trim() : "");

  if(browserCloudTargetId&&(mobileDeviceId||requestedLocationId))return c.json({error:"Choose either a desktop cloud target, a Device Lab target or a private runner."},400);
  let executionMode: "cloud" | "private" = "cloud";
  let privateLocationId: string | null = null;
  if (requestedLocationId && !mobileDeviceId) {
    const location = await prisma.privateLocation.findFirst({
      where: { id: requestedLocationId, workspaceId, active: true },
      select: { id: true, status: true, name: true, capabilities: true, maxConcurrency: true, currentJobs: true },
    });
    if (!location) {
      return c.json({ error: "Private location not found" }, 404);
    }
    // Refuse to enqueue against an offline connector — nothing will ever
    // claim the run, so it would just sit pending until the watchdog reaps it.
    if (location.status !== "online") {
      return c.json(
        { error: `Private connector "${location.name}" is offline. Bring the connector online and retry.` },
        409,
      );
    }
    const capabilities = safeJson<string[]>(location.capabilities, []);
    if (
      capabilities.length > 0 &&
      !capabilities.includes(browser) &&
      !capabilities.includes(`browser:${browser}`)
    ) {
      return c.json({ error: `Private connector "${location.name}" does not support ${browser}.` }, 409);
    }
    if (location.currentJobs >= location.maxConcurrency) {
      return c.json({ error: `Private connector "${location.name}" is at capacity.` }, 409);
    }
    executionMode = "private";
    privateLocationId = location.id;
  }

  // Optional CI metadata — when present, makes a GitHub Check Run land
  // on the right commit. Validated loosely; the integration delivery
  // layer will skip cleanly if either field is missing or malformed.
  const commitSha =
    typeof body.commitSha === "string" && /^[0-9a-f]{7,40}$/i.test(body.commitSha.trim())
      ? body.commitSha.trim()
      : null;
  const repoSlug =
    typeof body.repoSlug === "string" && /^[^/\s]+\/[^/\s]+$/.test(body.repoSlug.trim())
      ? body.repoSlug.trim()
      : null;

  const parameters = { ...normalizeExecutionParameters(body.parameters) };
  const managed = isManagedRunner(workspaceId, privateLocationId);
  if (managed) assertManagedUrl(targetUrl);
  if (parameters.__testimprint && typeof parameters.__testimprint === "object" && !Array.isArray(parameters.__testimprint)) parameters.__testimprint = Object.fromEntries(Object.entries(parameters.__testimprint).filter(([key]) => key !== "impactSelection"));
  const policy = await getQualityPolicy(workspaceId);
  const requestedMaxAttempts = Number(body.maxAttempts);
  const maxAttempts = Number.isInteger(requestedMaxAttempts)
    ? Math.min(Math.max(requestedMaxAttempts, 1), 10)
    : Math.min(policy.retryLimit + 1, 10);
  const profile = await resolveDeviceProfile(prisma, workspaceId, !mobileDeviceId && typeof body.deviceProfileId === "string" ? body.deviceProfileId : null);
  if (!mobileDeviceId && browser === "firefox" && contextOptions(profile.deviceConfig).isMobile) return c.json({ error: "Mobile emulation is not supported by the installed Firefox runner. Choose Chromium or WebKit." }, 400);
  const run = await prisma.$transaction(async (tx) => {
    if (managed) await checkHostedRunQuota(workspaceId, 1, tx);
    const definition = await freezeFlowDefinition(tx, workspaceId, id, userId);
    assertRunnerLabTarget(readExecutionDefinition(definition.executionDefinition)!, { executionMode, mobile: Boolean(mobileDeviceId), source: flow.source });
    const steps = readExecutionDefinition(definition.executionDefinition)!.steps;
    if (managed) assertManagedSteps(steps);
    if (!mobileDeviceId && steps.some((step) => step.action === "mobile")) throw new HTTPException(400, { message: "Choose a Device Lab target for mobile steps." });
    if (mobileDeviceId && mobileMode === "native" && steps.some((step) => !["mobile", "api"].includes(step.action))) throw new HTTPException(400, { message: "Native tests use mobile and API steps. Browser flows can run in mobile web mode." });
    const cloud=browserCloudTargetId?await resolveBrowserCloudTarget(tx,workspaceId,{targetId:browserCloudTargetId,browser,deviceConfig:profile.deviceConfig}):null;
    try{assertBrowserJourneySupport(steps,{browser:cloud?.browser||browser,executionMode,mobile:Boolean(mobileDeviceId)});}catch(error){throw new HTTPException(400,{message:error instanceof Error?error.message:'Unsupported browser context target.'});}
    const mobile = mobileDeviceId ? await freezeMobileTarget(tx, workspaceId, { deviceId: mobileDeviceId, mode: mobileMode, appBuildId: typeof body.appBuildId === "string" ? body.appBuildId : undefined, options: body.mobileOptions as Parameters<typeof freezeMobileTarget>[2]["options"] }, userId) : null;
    return tx.run.create({ data: {
      ...definition,
      environmentSnapshot: await freezeRunEnvironment(tx, workspaceId, environmentId, targetUrl),
      ...profile,
      flowId: id, userId, workspaceId, environmentId, targetUrl,
      environment: environmentLabel || "staging", browser, status: "pending", triggerSource: "manual",
      executionMode, privateLocationId, commitSha, repoSlug,
      parameters: JSON.stringify(parameters), maxAttempts: managed ? 1 : maxAttempts,
      ...(mobile ? { ...mobile, deviceProfileId: null, browser: JSON.parse(mobile.mobileTarget).platform === "ios" ? "webkit" : "chromium" } : {}),
      ...(cloud||{}),
    } });
  }, { timeout: 15_000 });

  if (run.executionMode === "cloud") launchRunWorker(run.id);

  return c.json({ id: run.id, status: run.status }, 201);
});


/* ── POST /api/flows/:id/selector-probe — live "matches N elements" check ── */
flowRoutes.post("/:id/selector-probe", requireAuth, requireWorkspacePermission("flows:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const body = await readJsonObject(c);
  const selector = typeof body.selector === "string" ? body.selector.trim() : "";
  const overrideUrl = typeof body.url === "string" ? body.url.trim() : "";

  if (!selector) {
    return c.json({ error: "selector is required" }, 400);
  }
  if (selector.length > 1000) {
    return c.json({ error: "selector too long" }, 400);
  }

  const flow = await prisma.flow.findFirst({
    where: { id, workspaceId },
    select: { steps: true },
  });
  if (!flow) return c.json({ error: "Flow not found" }, 404);

  // Resolve the URL to probe against. Caller-supplied URL wins (so the
  // editor can probe staging rather than the recorded prod URL); otherwise
  // fall back to the flow's first navigate step.
  let probeUrl = overrideUrl;
  if (!probeUrl) {
    try {
      const steps = JSON.parse(flow.steps) as Array<{ action?: string; value?: string; url?: string }>;
      const nav = steps.find((s) => s.action === "navigate" && (s.value || s.url));
      probeUrl = nav?.value || nav?.url || "";
    } catch {
      /* fall through */
    }
  }
  if (!probeUrl) {
    return c.json({ error: "No URL to probe — provide `url` in the body or add a navigate step." }, 400);
  }
  try {
    new URL(probeUrl);
  } catch {
    return c.json({ error: `Invalid probe URL: ${probeUrl}` }, 400);
  }

  // Lazy-load Playwright. The probe is opt-in (one button click); the
  // happy path of the API server shouldn't pull in chromium on boot.
  const { chromium } = await import("playwright");

  const PROBE_TIMEOUT_MS = 8_000;
  const overall = setTimeout(() => {
    /* The browser.close() in `finally` will tear down anything still
       in flight. We don't have a clean way to abort an awaited
       page.goto, so we rely on the navigation timeout below. */
  }, PROBE_TIMEOUT_MS);
  clearTimeout(overall);

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(probeUrl, { waitUntil: "domcontentloaded", timeout: PROBE_TIMEOUT_MS });

    // Run the locator inside the page so an invalid selector throws here
    // (caught below) rather than after we've already committed resources.
    const locator = page.locator(selector);
    const count = await locator.count();

    // Sample up to 3 matches so the editor can show a "what did you select"
    // preview without exploding payload size.
    const sampleCount = Math.min(count, 3);
    const sample: Array<{ tag: string; text: string; attrs: Record<string, string> }> = [];
    for (let i = 0; i < sampleCount; i++) {
      const handle = locator.nth(i);
      const data = await handle.evaluate((el: Element) => {
        const tag = el.tagName.toLowerCase();
        const text = (el.textContent ?? "").trim().slice(0, 80);
        const attrs: Record<string, string> = {};
        for (const a of ["id", "class", "data-testid", "aria-label", "name", "type", "role"]) {
          const v = el.getAttribute(a);
          if (v) attrs[a] = v.slice(0, 80);
        }
        return { tag, text, attrs };
      });
      sample.push(data);
    }

    return c.json({ count, sample, probedUrl: probeUrl });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Distinguish bad selector from page-load errors so the UI can surface
    // a useful hint. Playwright surfaces selector parse errors as either
    // "SyntaxError" / "is not a valid selector" or the more verbose
    // "Unexpected token … while parsing css selector".
    const isSelectorError =
      /SyntaxError|is not a valid selector|while parsing css selector/i.test(message);
    return c.json(
      { error: isSelectorError ? "Invalid selector syntax" : message },
      isSelectorError ? 400 : 502,
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
});

/* ── POST /api/flows/:id/selector-suggest — AI-suggested better selectors ── */
flowRoutes.post("/:id/selector-suggest", requireAuth, requireWorkspacePermission("flows:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const body = await readJsonObject(c);

  // Required: original selector + the step's intent context. Optional: a
  // probe URL override that takes precedence over the recorded URL.
  const selector = typeof body.selector === "string" ? body.selector.trim() : "";
  const action = typeof body.action === "string" ? body.action.trim() : "";
  const intentText = typeof body.text_content === "string" ? body.text_content : null;
  const intentValue = typeof body.value === "string" ? body.value : null;
  const intentTagName = typeof body.tag_name === "string" ? body.tag_name : null;
  const overrideUrl = typeof body.url === "string" ? body.url.trim() : "";

  if (!selector) return c.json({ error: "selector is required" }, 400);
  if (!action) return c.json({ error: "action is required" }, 400);
  if (selector.length > 1000) return c.json({ error: "selector too long" }, 400);

  const flow = await prisma.flow.findFirst({
    where: { id, workspaceId },
    select: { steps: true },
  });
  if (!flow) return c.json({ error: "Flow not found" }, 404);

  // Resolve the URL to probe against — same logic as the probe endpoint.
  let probeUrl = overrideUrl;
  if (!probeUrl) {
    try {
      const steps = JSON.parse(flow.steps) as Array<{ action?: string; value?: string; url?: string }>;
      const nav = steps.find((s) => s.action === "navigate" && (s.value || s.url));
      probeUrl = nav?.value || nav?.url || "";
    } catch {
      /* fall through */
    }
  }
  if (!probeUrl) {
    return c.json({ error: "No URL to probe — provide `url` in the body or add a navigate step." }, 400);
  }
  try {
    new URL(probeUrl);
  } catch {
    return c.json({ error: `Invalid probe URL: ${probeUrl}` }, 400);
  }

  const { chromium } = await import("playwright");
  const NAV_TIMEOUT_MS = 8_000;

  let browser;
  let domFragment = "";
  let probeMatchCount = 0;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(probeUrl, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });

    // Try to extract a DOM fragment relevant to the user's intent. We want
    // enough context for the model to find the right element without
    // sending a 500KB <body>. Strategy: collect outerHTML of any element
    // that (a) currently matches the user's selector, plus (b) anything
    // matching the recorder's tag_name + intent text. Cap the result.
    //
    // The script is sent as a string instead of a callback so tsx/esbuild's
    // `__name` helper injection doesn't corrupt the in-page evaluation
    // (same workaround used by snapshotPageInner in flow-agent.ts). All
    // runtime values are JSON.stringify'd into the literal so they survive
    // the boundary safely.
    const fragmentScript = `(() => {
      const ARGS = ${JSON.stringify({
        originalSelector: selector,
        tag: intentTagName ?? "",
        text: intentText ?? "",
      })};
      const fragments = [];
      const seen = new Set();
      const MAX_PER_ELEMENT = 1500;
      const MAX_TOTAL = 14000;
      const pushElement = (el) => {
        if (!el || seen.has(el) || fragments.join("\\n\\n").length >= MAX_TOTAL) return;
        seen.add(el);
        let html = el.outerHTML;
        if (html.length > MAX_PER_ELEMENT) {
          html = html.slice(0, MAX_PER_ELEMENT) + "…(truncated)";
        }
        fragments.push(html);
      };
      try {
        const matches = document.querySelectorAll(ARGS.originalSelector);
        for (let i = 0; i < Math.min(matches.length, 4); i++) {
          const el = matches[i];
          pushElement(el.parentElement || el);
        }
      } catch (_) {}
      if (ARGS.tag) {
        const candidates = document.querySelectorAll(ARGS.tag);
        let matched = 0;
        const needle = ARGS.text ? ARGS.text.slice(0, 30).toLowerCase() : "";
        for (let i = 0; i < candidates.length && matched < 8; i++) {
          const el = candidates[i];
          const elText = (el.innerText || "").trim();
          if (needle && !elText.toLowerCase().includes(needle)) continue;
          pushElement(el);
          matched++;
        }
      }
      if (fragments.length === 0) {
        fragments.push(document.body.innerHTML.slice(0, MAX_TOTAL));
      }
      return fragments.join("\\n\\n").slice(0, MAX_TOTAL);
    })()`;
    domFragment = (await page.evaluate(fragmentScript)) as string;

    // Re-probe the count so the model knows whether it's solving "0 matches"
    // or "ambiguous". Caller could also pass this in, but probing here
    // avoids a roundtrip and keeps the inputs consistent.
    try {
      probeMatchCount = await page.locator(selector).count();
    } catch {
      probeMatchCount = 0;
    }
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "Failed to load page" },
      502,
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
  }

  const { suggestSelectors } = await import("../ai/selector-suggest");
  try {
    const result = await suggestSelectors({
      originalSelector: selector,
      action,
      intentText,
      intentValue,
      intentTagName,
      probeMatchCount,
      domFragment,
      pageUrl: probeUrl,
    }, c.get("workspaceId"));

    // Defensive filter: even with strong prompt guidance, the model
    // sometimes proposes Playwright-only pseudo-classes (`:has-text(...)`,
    // `:contains(...)`) or `>>>` combinators that aren't valid CSS. Drop
    // those — they'd just fail when the runner uses them. Other CSS-syntax
    // issues will surface cleanly when the user clicks "Test" on the
    // accepted candidate, so we don't need to fully parse here.
    const finalCandidates = result.candidates.filter(
      (c) => !/:(?:has-text|contains)\b|>>>?/.test(c.selector),
    );

    return c.json({
      ...result,
      candidates: finalCandidates,
      probedUrl: probeUrl,
      probeMatchCount,
    });
  } catch (err) {
    console.error("[selector-suggest] AI call failed:", err);
    return c.json(
      { error: err instanceof Error ? err.message : "AI suggestion failed" },
      500,
    );
  }
});

/* ── POST /api/flows/:id/coach ── AI test-quality coach for a flow ── */
flowRoutes.post("/:id/coach", requireAuth, requireWorkspacePermission("flows:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const flow = await prisma.flow.findFirst({
    where: { id, workspaceId },
    select: { id: true, name: true, source: true, stepCount: true, steps: true },
  });
  if (!flow) return c.json({ error: "Flow not found" }, 404);

  // Pull last 10 runs with their step results + triage + visual diff data.
  // 10 runs is enough signal for the model to spot patterns without
  // ballooning the prompt; the workspace can have hundreds of runs and
  // we want a bounded query.
  const runs = await prisma.run.findMany({
    where: { flowId: flow.id, workspaceId },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      status: true,
      duration: true,
      finishedAt: true,
      stepResults: {
        select: {
          stepIndex: true,
          status: true,
          duration: true,
          diffPercent: true,
        },
      },
      analysis: { select: { category: true } },
    },
  });

  // Parse the recorded steps once.
  type RecordedStep = {
    action?: string;
    selector?: string;
    value?: string;
    text_content?: string;
    assertion_type?: string;
  };
  let parsedSteps: RecordedStep[] = [];
  try {
    parsedSteps = JSON.parse(flow.steps);
  } catch {
    return c.json({ error: "Flow has malformed step data" }, 400);
  }

  // Aggregate per-step stats across recent runs:
  //   meanDurationMs — average duration on PASSED step results
  //   failureCount   — count of failed/error step results
  //   maxDiffPercent — max diffPercent on passing step results
  type StepAgg = {
    durationsMs: number[];
    failures: number;
    maxDiff: number;
  };
  const perStep = new Map<number, StepAgg>();
  for (const run of runs) {
    for (const sr of run.stepResults) {
      const acc = perStep.get(sr.stepIndex) ?? {
        durationsMs: [],
        failures: 0,
        maxDiff: 0,
      };
      if (sr.status === "passed" || sr.status === "healed") {
        if (typeof sr.duration === "number" && sr.duration > 0) {
          acc.durationsMs.push(sr.duration);
        }
        if (typeof sr.diffPercent === "number" && sr.diffPercent > acc.maxDiff) {
          acc.maxDiff = sr.diffPercent;
        }
      } else if (sr.status === "failed" || sr.status === "error") {
        acc.failures += 1;
      }
      perStep.set(sr.stepIndex, acc);
    }
  }

  const stepsForModel = parsedSteps.map((step, index) => {
    const agg = perStep.get(index);
    const meanDurationMs =
      agg && agg.durationsMs.length > 0
        ? Math.round(
            agg.durationsMs.reduce((a, b) => a + b, 0) / agg.durationsMs.length,
          )
        : null;
    return {
      index,
      action: step.action ?? "unknown",
      selector: step.selector,
      value: step.value,
      text_content: step.text_content,
      assertion_type: step.assertion_type,
      meanDurationMs,
      failureCount: agg?.failures ?? 0,
      maxDiffPercent: agg && agg.maxDiff > 0 ? agg.maxDiff : null,
    };
  });

  const passed = runs.filter((r) => r.status === "passed").length;
  const failed = runs.filter((r) => r.status === "failed" || r.status === "error").length;
  const durations = runs
    .map((r) => r.duration)
    .filter((d): d is number => typeof d === "number" && d > 0);
  const meanDurationMs =
    durations.length > 0
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : null;
  // Flake indicator: % of steps that have *some* failures but aren't
  // failing every run. Proxy for "this flow is intermittent."
  const flakySteps = [...perStep.values()].filter(
    (a) => a.failures > 0 && a.failures < runs.length,
  ).length;
  const flakeIndicator =
    perStep.size > 0 ? Math.round((flakySteps / perStep.size) * 100) : null;

  const recentRuns = runs.map((r) => {
    const failedStep = r.stepResults.find(
      (s) => s.status === "failed" || s.status === "error",
    );
    return {
      status: r.status,
      durationMs: r.duration,
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      failedStepIndex: failedStep?.stepIndex ?? null,
      triageCategory: r.analysis?.category ?? null,
    };
  });

  const { coachFlow } = await import("../ai/flow-coach");
  try {
    const result = await coachFlow({
      flow: {
        id: flow.id,
        name: flow.name,
        source: flow.source,
        stepCount: flow.stepCount,
      },
      stats: {
        runs: runs.length,
        passed,
        failed,
        meanDurationMs,
        flakeIndicator,
      },
      steps: stepsForModel,
      recentRuns,
    }, c.get("workspaceId"));

    // Server-side guardrail: drop insights whose stepIndex points
    // beyond the flow. Cheap defense against hallucination — we know
    // exactly how many steps the flow has.
    const filteredInsights = result.insights.filter(
      (ins) =>
        ins.stepIndex === null ||
        (ins.stepIndex >= 0 && ins.stepIndex < parsedSteps.length),
    );
    return c.json({ ...result, insights: filteredInsights, runsAnalyzed: runs.length });
  } catch (err) {
    console.error("[flows.coach] failed:", err);
    return c.json(
      { error: err instanceof Error ? err.message : "Coach failed" },
      500,
    );
  }
});

/* ── POST /api/flows/:id/snapshot — persist an rrweb event stream ── */
flowRoutes.post("/:id/snapshot", requireAuth, requireWorkspacePermission("flows:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const flow = await prisma.flow.findFirst({
    where: { id, workspaceId },
    select: { id: true, snapshot: { select: { id: true, blobPath: true } } },
  });
  if (!flow) return c.json({ error: "Flow not found" }, 404);

  // Hard cap on the request body — the storage helper double-checks once
  // gzipped, but rejecting at the network boundary is much cheaper.
  const lengthHeader = c.req.header("content-length");
  if (lengthHeader && parseInt(lengthHeader, 10) > MAX_SNAPSHOT_BYTES) {
    return c.json({ error: "Snapshot exceeds size limit" }, 413);
  }

  const body = await readJsonObject<
    | {
        events?: unknown;
        durationMs?: number;
        viewportWidth?: number;
        viewportHeight?: number;
        stepCheckpoints?: Array<{ stepId: string; stepIndex: number; eventOffset: number }>;
      }
    >(c);
  if (!body || !Array.isArray(body.events) || body.events.length === 0) {
    return c.json({ error: "events[] is required and must be non-empty" }, 400);
  }
  const durationMs = Number.isFinite(body.durationMs) ? Number(body.durationMs) : 0;
  const viewportWidth = Number.isFinite(body.viewportWidth) ? Number(body.viewportWidth) : 1280;
  const viewportHeight = Number.isFinite(body.viewportHeight) ? Number(body.viewportHeight) : 720;
  const stepCheckpoints = Array.isArray(body.stepCheckpoints) ? body.stepCheckpoints : [];

  const rawJson = JSON.stringify(body.events);
  let stored;
  try {
    stored = await writeSnapshot(workspaceId, flow.id, rawJson);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "Failed to write snapshot" },
      400,
    );
  }

  const snapshot = await prisma.flowSnapshot.upsert({
    where: { flowId: flow.id },
    create: {
      flowId: flow.id,
      blobPath: stored.blobPath,
      byteSize: stored.byteSize,
      durationMs,
      viewportWidth,
      viewportHeight,
      stepCheckpoints: JSON.stringify(stepCheckpoints),
    },
    update: {
      blobPath: stored.blobPath,
      byteSize: stored.byteSize,
      durationMs,
      viewportWidth,
      viewportHeight,
      stepCheckpoints: JSON.stringify(stepCheckpoints),
      recordedAt: new Date(),
    },
  });

  return c.json(
    {
      id: snapshot.id,
      byteSize: snapshot.byteSize,
      compressedSize: stored.compressedSize,
      durationMs: snapshot.durationMs,
    },
    201,
  );
});

/* ── GET /api/flows/:id/snapshot — fetch the rrweb event stream + checkpoints ── */
flowRoutes.get("/:id/snapshot", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const flow = await prisma.flow.findFirst({
    where: { id, workspaceId },
    select: { snapshot: true },
  });
  if (!flow?.snapshot) return c.json({ error: "No snapshot for this flow" }, 404);

  const json = await readSnapshot(flow.snapshot.blobPath).catch((err) => {
    console.error("[snapshot] read failed:", err);
    return null;
  });
  if (!json) return c.json({ error: "Snapshot blob is missing or corrupt" }, 500);

  let events: unknown = [];
  try { events = JSON.parse(json); } catch {}
  let stepCheckpoints: unknown = [];
  try { stepCheckpoints = JSON.parse(flow.snapshot.stepCheckpoints); } catch {}

  return c.json({
    id: flow.snapshot.id,
    events,
    stepCheckpoints,
    durationMs: flow.snapshot.durationMs,
    viewport: {
      width: flow.snapshot.viewportWidth,
      height: flow.snapshot.viewportHeight,
    },
    recordedAt: flow.snapshot.recordedAt,
  });
});

/* ── DELETE /api/flows/:id/snapshot ── */
flowRoutes.delete("/:id/snapshot", requireAuth, requireWorkspacePermission("flows:write"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const flow = await prisma.flow.findFirst({
    where: { id, workspaceId },
    select: { snapshot: true },
  });
  if (!flow?.snapshot) return c.body(null, 204);

  await prisma.flowSnapshot.delete({ where: { flowId: id } });
  await deleteSnapshot(flow.snapshot.blobPath).catch(() => {});
  return c.body(null, 204);
});
