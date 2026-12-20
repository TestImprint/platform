import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { prisma } from "../db";
import { requireAuth, requireConnector, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonWithSchema } from "../validation";
import { captureFlowRevision, changeDefinition, readExecutionDefinition } from "../definitions";
import { getQualityVerdict } from "../quality-verdict";
import { sameRunTarget } from "../failure-inbox";
import { observationAttachmentSchema, parseEventChunk, persistRunObservation, publicObservationMetadata, readRunObservation, readStepSnapshot } from "../run-observations";
import { compareSnapshots, evidenceTimeMetadata, type ExecutionEvent, type StepSnapshot } from "../../lib/snapshots";
import type { FlowStep } from "../../lib/runner/types";
import { CLAIM_LEASE_MS } from "../run-queue";
import { boundedConnectorLease } from "../hosted-quotas";
import { loadEnvironmentContext } from "../../lib/runner/environment-context";
import { decodeManagedValue, refreshRunDataLease } from "../managed-data";

export const runInspectorRoutes = new Hono<AppEnv>();
runInspectorRoutes.use("*", requireAuth);
async function ownedRun(id: string, workspaceId: string) {
  const run = await prisma.run.findFirst({ where: { id, workspaceId } });
  if (!run) throw new HTTPException(404, { message: "Run not found." });
  return run;
}
async function snapshotArtifact(runId: string, workspaceId: string, id: string) {
  const artifact = await prisma.artifact.findFirst({ where: { id, runId, workspaceId, category: "dom-snapshot" } });
  if (!artifact) throw new HTTPException(404, { message: "Snapshot not found." });
  return artifact;
}

runInspectorRoutes.get("/:id/inspector", async (c) => {
  const run = await ownedRun(c.req.param("id"), c.get("workspaceId"));
  const artifacts = await prisma.artifact.findMany({ where: { runId: run.id, workspaceId: run.workspaceId }, orderBy: { createdAt: "asc" }, take: 1200 });
  const events: ExecutionEvent[] = [], warnings: string[] = [];
  for (const artifact of artifacts.filter((item) => item.category === "execution-events")) {
    try { events.push(...parseEventChunk(await readRunObservation(artifact)).events); } catch { warnings.push("A timeline chunk has expired or is unavailable."); }
    if (events.length >= 6000) break;
  }
  const unique = new Map(events.map((event) => [event.id, event]));
  const definition = readExecutionDefinition(run.executionDefinition);
  c.header("Cache-Control", "private, no-store");
  return c.json({
    provenance: { runId: run.id, attempt: run.attempt, definitionRevisionId: run.definitionRevisionId, definitionHash: definition?.flow.definitionHash, flowId: run.flowId, revision: definition?.flow.revision, browser: run.browser, deviceProfileKey: run.deviceProfileKey, environment: run.environment, environmentId: run.environmentId, appBuildId: run.appBuildId },
    snapshots: artifacts.filter((item) => item.category === "dom-snapshot").map(publicObservationMetadata),
    events: [...unique.values()].sort((a, b) => a.elapsedMs - b.elapsedMs || a.id.localeCompare(b.id)).slice(0, 6000),
    artifacts: artifacts.filter((item) => !["dom-snapshot", "execution-events"].includes(item.category)).map((item) => ({ id: item.id, category: item.category, mimeType: item.mimeType, byteSize: item.byteSize, createdAt: item.createdAt, ...evidenceTimeMetadata(publicObservationMetadata(item)), downloadUrl: `/api/runs/${run.id}/artifacts/${item.id}/download` })),
    warnings: [...new Set(warnings)],
  });
});

runInspectorRoutes.get("/:id/inspector/snapshots/:snapshotId", async (c) => {
  await ownedRun(c.req.param("id"), c.get("workspaceId"));
  const artifact = await snapshotArtifact(c.req.param("id"), c.get("workspaceId"), c.req.param("snapshotId"));
  c.header("Cache-Control", "private, no-store");
  return c.json({ snapshot: await readStepSnapshot(artifact), provenance: publicObservationMetadata(artifact) });
});

runInspectorRoutes.get("/:id/inspector/snapshots/:snapshotId/compare", async (c) => {
  const run = await ownedRun(c.req.param("id"), c.get("workspaceId"));
  const artifact = await snapshotArtifact(run.id, run.workspaceId, c.req.param("snapshotId"));
  const current = await readStepSnapshot(artifact);
  const mode = c.req.query("against") === "passing" ? "passing" : "before";
  let baseline: StepSnapshot | undefined, baselineArtifactId: string | undefined, baselineRunId: string | undefined;
  if (mode === "before") {
    const candidates = await prisma.artifact.findMany({ where: { runId: run.id, workspaceId: run.workspaceId, category: "dom-snapshot" }, orderBy: { createdAt: "desc" } });
    for (const candidate of candidates) {
      const meta = publicObservationMetadata(candidate);
      if (meta.stepId !== current.stepId || meta.phase !== "before" || meta.attempt !== run.attempt || candidate.id === artifact.id) continue;
      try { baseline = await readStepSnapshot(candidate); baselineArtifactId = candidate.id; baselineRunId = run.id; break; } catch { /* Try a retained candidate. */ }
    }
  } else {
    const candidates = await prisma.run.findMany({ where: { workspaceId: run.workspaceId, flowId: run.flowId, browser: run.browser, deviceProfileKey: run.deviceProfileKey, environmentId: run.environmentId, environment: run.environment, id: { not: run.id }, createdAt: { lt: run.createdAt }, qualityFinalizedAt: { not: null }, status: "passed", quarantined: false }, orderBy: { createdAt: "desc" }, take: 20 });
    for (const candidate of candidates) {
      if (!sameRunTarget(run, candidate)) continue;
      const verdict = await getQualityVerdict(run.workspaceId, candidate.id);
      if (verdict?.status !== "passed" || verdict.quarantined || verdict.effectiveRunId !== candidate.id) continue;
      const snapshots = await prisma.artifact.findMany({ where: { runId: candidate.id, workspaceId: run.workspaceId, category: "dom-snapshot" }, orderBy: { createdAt: "desc" } });
      for (const snapshot of snapshots) {
        const meta = publicObservationMetadata(snapshot);
        if (meta.stepId !== current.stepId || meta.phase !== current.phase || meta.kind !== current.kind) continue;
        try { baseline = await readStepSnapshot(snapshot); baselineArtifactId = snapshot.id; baselineRunId = candidate.id; break; } catch { /* Retention may remove an older object. */ }
      }
      if (baseline) break;
    }
  }
  c.header("Cache-Control", "private, no-store");
  if (!baseline) return c.json({ available: false, mode, reason: mode === "passing" ? "No retained passing capture matches this step, environment and browser/device cohort." : "No before capture is retained for this step." });
  return c.json({ available: true, mode, baselineRunId, baselineArtifactId, baselineCapturedAt: baseline.capturedAt, delta: compareSnapshots(baseline, current) });
});

runInspectorRoutes.post("/:id/inspector/assertions", requireWorkspacePermission("flows:write"), async (c) => {
  const body = await readJsonWithSchema(c, z.object({ snapshotId: z.string(), nodeId: z.string(), assertion: z.enum(["exists", "visible", "text_equals", "value_equals"]).default("exists"), apply: z.boolean().default(false) }).strict());
  const run = await ownedRun(c.req.param("id"), c.get("workspaceId"));
  const artifact = await snapshotArtifact(run.id, run.workspaceId, body.snapshotId);
  const snapshot = await readStepSnapshot(artifact);
  const node = snapshot.nodes.find((item) => item.id === body.nodeId);
  if (!node?.selector || node.selector.includes("[REDACTED]")) throw new HTTPException(400, { message: "Choose an element with a retained selector." });
  const expected = body.assertion === "value_equals" ? node.attrs.value || "" : node.text || "";
  if (["value_equals", "text_equals"].includes(body.assertion) && (!expected || expected.includes("[REDACTED]"))) throw new HTTPException(400, { message: "Masked or empty captured values cannot become value assertions." });
  const step: FlowStep = { id: `snapshot-assert-${randomUUID()}`, action: "assert", selector: node.selector, assertion_type: body.assertion, value: ["value_equals", "text_equals"].includes(body.assertion) ? expected : "", tag_name: node.tag, source: "snapshot", timestamp: Date.now(), url: snapshot.url };
  if (snapshot.kind === "native") {
    step.action = "mobile"; step.selector = ""; delete step.assertion_type;
    step.mobile = { command: "assert", selector: { using: node.attrs["resource-id"] ? "id" : "accessibility id", value: node.selector }, assertion: { kind: body.assertion === "exists" ? "exists" : body.assertion === "visible" ? "visible" : body.assertion === "value_equals" ? "value" : "text", operator: "equals", expected: step.value } };
  }
  if (!body.apply) return c.json({ step, source: { runId: run.id, snapshotId: artifact.id, definitionRevisionId: run.definitionRevisionId }, requiresReview: true });
  await changeDefinition(run.workspaceId, "flow", run.flowId, c.get("userId"), async (tx) => {
    const current = await captureFlowRevision(tx, run.workspaceId, run.flowId, c.get("userId"));
    if (current.id !== run.definitionRevisionId) throw new HTTPException(409, { message: "The flow changed since this capture. Review the assertion draft against the latest flow before adding it." });
    const flow = await tx.flow.findFirstOrThrow({ where: { id: run.flowId, workspaceId: run.workspaceId } });
    const steps = JSON.parse(flow.steps) as FlowStep[];
    if (steps.some((item) => item.id?.startsWith("snapshot-assert-") && item.selector === step.selector && item.action === step.action && item.assertion_type === step.assertion_type && item.value === step.value && JSON.stringify(item.mobile) === JSON.stringify(step.mobile))) throw new HTTPException(409, { message: "This captured assertion is already in the flow." });
    const anchor = steps.findIndex((item) => item.id === snapshot.stepId);
    if (anchor < 0) throw new HTTPException(409, { message: "This capture belongs to a setup step, dependency or fragment. Review the draft in that definition's editor." });
    steps.splice(anchor + (snapshot.phase === "after" ? 1 : 0), 0, step);
    await tx.flow.update({ where: { id: flow.id }, data: { steps: JSON.stringify(steps), stepCount: steps.length } });
  });
  return c.json({ applied: true, flowId: run.flowId, step }, 201);
});

export const runObservationConnectorRoutes = new Hono<AppEnv>();
runObservationConnectorRoutes.use("*", requireConnector);
const claim = z.string().min(16).max(200);
runObservationConnectorRoutes.post("/:runId/heartbeat", async (c) => {
  const body = await readJsonWithSchema(c, z.object({ claimToken: claim }).strict());
  const ok = await prisma.$transaction(async (tx) => {
    const workerLeaseExpiresAt = await boundedConnectorLease(tx, c.get("connectorWorkspaceId"), c.req.param("runId"), new Date(Date.now() + CLAIM_LEASE_MS));
    const changed = await tx.run.updateMany({ where: { id: c.req.param("runId"), privateLocationId: c.get("connectorLocationId"), workspaceId: c.get("connectorWorkspaceId"), mobileTarget: null, status: "running", workerClaimToken: body.claimToken, workerLeaseExpiresAt: { gt: new Date() }, qualityFinalizedAt: null }, data: { workerHeartbeatAt: new Date(), workerLeaseExpiresAt } });
    if (!changed.count) return false;
    const data = await tx.runDataLease.findUnique({ where: { runId: c.req.param("runId") } });
    return !data || data.status !== "active" || await refreshRunDataLease(tx, data.runId, data.token);
  });
  if (!ok) throw new HTTPException(409, { message: "Private execution lease was lost." });
  return c.json({ ok: true });
});
runObservationConnectorRoutes.post("/:runId/evidence", async (c) => {
  const body = await readJsonWithSchema(c, z.object({ claimToken: claim, evidence: observationAttachmentSchema }).strict());
  const runId = c.req.param("runId"), workspaceId = c.get("connectorWorkspaceId"), locationId = c.get("connectorLocationId");
  const run = await prisma.run.findFirst({ where: { id: runId, workspaceId, privateLocationId: locationId, executionMode: "private", mobileTarget: null, status: "running", workerClaimToken: body.claimToken, workerLeaseExpiresAt: { gt: new Date() } } });
  if (!run) throw new HTTPException(409, { message: "Private execution lease was lost." });
  const environment = await loadEnvironmentContext(prisma, run.environmentId, run.environmentSnapshot);
  const managed = await prisma.runDataLease.findUnique({ where: { runId } });
  if (managed) environment.secretValues.push(...decodeManagedValue<{ secretValues: string[] }>(managed.encryptedContext).secretValues);
  const artifact = await persistRunObservation(runId, workspaceId, body.claimToken, body.evidence, environment.secretValues, (action) => prisma.$transaction(async (tx) => {
    const workerLeaseExpiresAt = await boundedConnectorLease(tx, workspaceId, runId, new Date(Date.now() + CLAIM_LEASE_MS));
    const owned = await tx.run.updateMany({ where: { id: runId, workspaceId, privateLocationId: locationId, status: "running", workerClaimToken: body.claimToken, workerLeaseExpiresAt: { gt: new Date() }, qualityFinalizedAt: null }, data: { workerHeartbeatAt: new Date(), workerLeaseExpiresAt } });
    if (!owned.count) throw new HTTPException(409, { message: "Private execution lease was lost." });
    return action(tx);
  }));
  return c.json({ artifactId: artifact.id }, 201);
});
