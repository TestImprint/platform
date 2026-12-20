import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonObject } from "../validation";
import { createLabRecord, listLabRecords, serializeLabRecord, getLabRecord, updateLabRecord } from "../lab-records";
import { generatePermissionMatrix, RUNNER_FIXTURE_KIND, validateRunnerFixture, type PermissionMatrixInput } from "../runner-lab";
import { importHarMocks } from "../../lib/runner/advanced-network";
import { prisma } from "../db";
import { captureFlowRevision } from "../definitions";

export const runnerLabRoutes = new Hono<AppEnv>();
runnerLabRoutes.use("*", requireAuth);
runnerLabRoutes.get("/capabilities", (c) => c.json({ executionMode: "cloud", branches: true, boundedLoops: { maxIterations: 50, maxDepth: 8 }, isolatedActors: { maxActors: 4, maxTimeoutMs: 120000 }, fixtureMaxBytes: 5 * 1024 * 1024, downloadMaxBytes: 10 * 1024 * 1024, downloadFormats: ["checksum", "text", "json", "csv", "pdf", "png", "zip"], networkSequences: true, harEmbeddedOnly: true, inboxSteps: true, privateAdvanced: false, nativeAdvanced: false }));
runnerLabRoutes.get("/fixtures", async (c) => { const records = await listLabRecords(c.get("workspaceId"), RUNNER_FIXTURE_KIND, { status: "active" }); return c.json(records.map((record) => { const serialized = serializeLabRecord(record); const { dataBase64: _bytes, ...data } = serialized.data; return { ...serialized, data }; })); });
runnerLabRoutes.post("/fixtures", requireWorkspacePermission("flows:write"), async (c) => { const data = validateRunnerFixture(await readJsonObject(c)); return c.json(serializeLabRecord(await createLabRecord({ workspaceId: c.get("workspaceId"), createdById: c.get("userId"), kind: RUNNER_FIXTURE_KIND, name: data.name, status: "active", data })), 201); });
runnerLabRoutes.delete("/fixtures/:id", requireWorkspacePermission("flows:write"), async (c) => { const body = await readJsonObject(c); const record = await getLabRecord(c.get("workspaceId"), RUNNER_FIXTURE_KIND, c.req.param("id")); return c.json(serializeLabRecord(await updateLabRecord(record.workspaceId, record.kind, record.id, Number(body.version), { status: "archived" }))); });
runnerLabRoutes.post("/har-import", requireWorkspacePermission("flows:write"), async (c) => {
  const body = await readJsonObject(c); let networkMocks;
  try { networkMocks = importHarMocks(body.har); } catch (error) { throw new HTTPException(400, { message: error instanceof Error ? error.message : "Invalid HAR." }); }
  const workspaceId = c.get("workspaceId"); const actorId = c.get("userId");
  if (body.flowId !== undefined) {
    if (typeof body.flowId !== "string" || !Number.isInteger(body.version)) throw new HTTPException(400, { message: "Flow ID and current definition version are required." });
    await prisma.$transaction(async (tx) => {
      const flow = await tx.flow.findFirst({ where: { id: body.flowId as string, workspaceId } }); if (!flow) throw new HTTPException(404, { message: "Flow not found." });
      const revision = await captureFlowRevision(tx, workspaceId, flow.id, actorId); if (revision.version !== body.version) throw new HTTPException(409, { message: "Flow changed. Refresh before importing mocks." });
      await tx.flow.update({ where: { id: flow.id }, data: { networkMocks: JSON.stringify(networkMocks) } });
      await captureFlowRevision(tx, workspaceId, flow.id, actorId);
    });
  }
  return c.json({ networkMocks, warnings: ["HAR credentials and sensitive headers are excluded; sensitive URL parameters and external body references are rejected.", "Replay sequences assert the recorded request count; edit counts when the flow intentionally differs."] });
});
runnerLabRoutes.post("/permission-matrix", requireWorkspacePermission("flows:write"), async (c) => {
  const body = await readJsonObject(c); const generated = generatePermissionMatrix(body as PermissionMatrixInput);
  const workspaceId = c.get("workspaceId"); const actorId = c.get("userId");
  if (body.saveFlow === false) return c.json(generated);
  const flow = await prisma.$transaction(async (tx) => {
    const created = await tx.flow.create({ data: { workspaceId, userId: actorId, name: (body.name as string).trim(), source: "api", steps: JSON.stringify(generated.steps), stepCount: generated.steps.length } }); await captureFlowRevision(tx, workspaceId, created.id, actorId); return created;
  });
  await createLabRecord({ workspaceId, createdById: actorId, kind: "runner.permission-matrix", name: flow.name, data: { flowId: flow.id, coverage: generated.coverage } });
  return c.json({ ...generated, flowId: flow.id }, 201);
});
