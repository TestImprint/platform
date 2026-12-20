import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonObject } from "../validation";
import {
  approveComponentBaseline, cancelServiceJob, cleanupPreviewEnvironment, closeServiceInbox, compareServiceContracts,
  createComponentProject, createLoadTest, createPreviewEnvironment, createServiceContract, createServiceInbox,
  deliverLocalServiceMessage, discoverComponentStories, generateInboxTotp, provisionPreviewEnvironment,
  receiveServiceMessage, rotateServiceInbox, runComponentStories, runLoadTest, serviceArtifact, serviceEvents,
  serviceJob, serviceMessages, servicesOverview, verifyServiceContract, waitForInboxMessage,
} from "../testing-services";

export const testingServicesRoutes = new Hono<AppEnv>();
export const testingServicesReceiverRoutes = new Hono<AppEnv>();
const configure = requireWorkspacePermission("quality:manage"), operate = requireWorkspacePermission("runs:execute"), write = requireWorkspacePermission("flows:write");
function errors(error: Error) { if (error instanceof HTTPException) return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } }); if (error instanceof z.ZodError) return Response.json({ error: error.issues[0]?.message || "Invalid service configuration." }, { status: 400 }); console.error("[testing-services] Request failed:", error.name); return Response.json({ error: "Service operation could not complete. Check the configuration and saved result." }, { status: 500 }); }
testingServicesRoutes.onError(errors); testingServicesReceiverRoutes.onError(errors);
testingServicesRoutes.use("*", requireAuth);
testingServicesRoutes.get("/", async (c) => c.json(await servicesOverview(c.get("workspaceId"))));
testingServicesRoutes.get("/jobs/:id", async (c) => c.json(await serviceJob(c.get("workspaceId"), c.req.param("id"))));
testingServicesRoutes.post("/jobs/:id/cancel", operate, async (c) => c.json(await cancelServiceJob(c.get("workspaceId"), c.req.param("id"))));
testingServicesRoutes.post("/jobs/:id/approve-baseline", configure, async (c) => { const body = z.object({ storyId: z.string().min(1), expectedBaselineVersion: z.number().int().nonnegative() }).strict().parse(await readJsonObject(c)); return c.json(await approveComponentBaseline(c.get("workspaceId"), c.get("userId"), c.req.param("id"), body.storyId, body.expectedBaselineVersion)); });
testingServicesRoutes.get("/jobs/:id/artifacts/:artifactId", async (c) => new Response(new Uint8Array(await serviceArtifact(c.get("workspaceId"), c.req.param("id"), c.req.param("artifactId"))), { headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=60", "X-Content-Type-Options": "nosniff" } }));
testingServicesRoutes.get("/records/:id/events", async (c) => c.json({ events: await serviceEvents(c.get("workspaceId"), c.req.param("id")) }));

testingServicesRoutes.post("/inboxes", configure, async (c) => { c.header("Cache-Control", "no-store"); return c.json(await createServiceInbox(c.get("workspaceId"), c.get("userId"), await readJsonObject(c)), 201); });
testingServicesRoutes.post("/inboxes/:id/rotate", configure, async (c) => { c.header("Cache-Control", "no-store"); return c.json(await rotateServiceInbox(c.get("workspaceId"), c.req.param("id"))); });
testingServicesRoutes.post("/inboxes/:id/close", configure, async (c) => c.json(await closeServiceInbox(c.get("workspaceId"), c.req.param("id"))));
testingServicesRoutes.get("/inboxes/:id/messages", async (c) => c.json({ messages: await serviceMessages(c.get("workspaceId"), c.req.param("id")) }));
testingServicesRoutes.post("/inboxes/:id/messages", operate, async (c) => c.json(await deliverLocalServiceMessage(c.get("workspaceId"), c.req.param("id"), await readJsonObject(c)), 201));
testingServicesRoutes.post("/inboxes/:id/wait", operate, async (c) => { c.header("Cache-Control", "no-store"); const result = await waitForInboxMessage(c.get("workspaceId"), c.req.param("id"), await readJsonObject(c), c.req.raw.signal); const { secretValues: _secrets, ...response } = result; return c.json(response); });
testingServicesRoutes.post("/inboxes/:id/totp", operate, async (c) => { c.header("Cache-Control", "no-store"); const body = z.object({ runId: z.string().optional() }).strict().parse(await readJsonObject(c)); const result = await generateInboxTotp(c.get("workspaceId"), c.req.param("id"), body); return c.json({ value: result.value, expiresAt: result.expiresAt }); });
testingServicesReceiverRoutes.post("/:id", async (c) => { c.header("Cache-Control", "no-store"); return c.json(await receiveServiceMessage(c.req.param("id"), c.req.header("X-TestImprint-Timestamp") || "", c.req.header("X-TestImprint-Delivery") || "", (c.req.header("X-TestImprint-Signature") || "").replace(/^sha256=/i, ""), await c.req.text())); });

testingServicesRoutes.post("/previews", configure, async (c) => c.json(await createPreviewEnvironment(c.get("workspaceId"), c.get("userId"), await readJsonObject(c)), 201));
testingServicesRoutes.post("/previews/:id/provision", configure, async (c) => c.json(await provisionPreviewEnvironment(c.get("workspaceId"), c.get("userId"), c.req.param("id")), 202));
testingServicesRoutes.post("/previews/:id/cleanup", configure, async (c) => c.json(await cleanupPreviewEnvironment(c.get("workspaceId"), c.req.param("id"), true)));
testingServicesRoutes.post("/contracts", write, async (c) => c.json(await createServiceContract(c.get("workspaceId"), c.get("userId"), await readJsonObject(c)), 201));
testingServicesRoutes.post("/contracts/:id/compare", async (c) => { const body = z.object({ baselineId: z.string().min(1) }).strict().parse(await readJsonObject(c)); return c.json(await compareServiceContracts(c.get("workspaceId"), c.req.param("id"), body.baselineId)); });
testingServicesRoutes.post("/contracts/:id/verify", operate, async (c) => c.json(await verifyServiceContract(c.get("workspaceId"), c.get("userId"), c.req.param("id"), await readJsonObject(c)), 202));
testingServicesRoutes.post("/loads", configure, async (c) => c.json(await createLoadTest(c.get("workspaceId"), c.get("userId"), await readJsonObject(c)), 201));
testingServicesRoutes.post("/loads/:id/run", operate, async (c) => c.json(await runLoadTest(c.get("workspaceId"), c.get("userId"), c.req.param("id")), 202));
testingServicesRoutes.post("/components", configure, async (c) => c.json(await createComponentProject(c.get("workspaceId"), c.get("userId"), await readJsonObject(c)), 201));
testingServicesRoutes.post("/components/:id/discover", operate, async (c) => c.json(await discoverComponentStories(c.get("workspaceId"), c.req.param("id"))));
testingServicesRoutes.post("/components/:id/run", operate, async (c) => { const body = z.object({ storyIds: z.array(z.string()).min(1).max(10) }).strict().parse(await readJsonObject(c)); return c.json(await runComponentStories(c.get("workspaceId"), c.get("userId"), c.req.param("id"), body.storyIds), 202); });
