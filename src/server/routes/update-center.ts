import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { requireAuth, requireUserSession, type AppEnv } from "../middleware";
import { readJsonWithSchema } from "../validation";
import { readUpdateFile, updateTag as tag, updateDigest as digest } from "../update-files";
import { systemUpdateRoutes } from "./system-updates";

const action = z.enum(["apply", "rollback"]);
const release = z.strictObject({ build: tag, sha256: digest, action, compatible: z.boolean() });
const catalog = z.strictObject({
  current: tag, previous: tag.nullable(), updatedAt: z.iso.datetime(),
  available: z.array(release).max(20),
  history: z.array(z.strictObject({
    at: z.iso.datetime(), build: tag, sha256: digest, action: z.enum(["stage", "apply", "rollback"]),
    status: z.enum(["staged", "started", "installed", "failed", "restored"]),
  })).max(50),
});
const request = z.strictObject({
  workspaceId: z.string().min(1).max(128), current: tag, build: tag, sha256: digest, action, confirm: z.literal(true),
});
const kind = "appliance-update-request";
const current = () => tag.safeParse(process.env.TESTIMPRINT_BUILD).data ?? null;

async function snapshot() {
  const build = current();
  const previous = tag.safeParse(process.env.TESTIMPRINT_PREVIOUS_BUILD).data ?? null;
  const empty = { current: build, previous, available: [], history: [], updatedAt: null };
  const file = process.env.TESTIMPRINT_UPDATE_CATALOG || "/data/database/testimprint-updates.json";
  try {
    const result = catalog.parse(await readUpdateFile(file, 65536));
    if (!build || result.current !== build) return { ...empty, state: "stale" };
    return { ...result, previous: result.previous ?? previous, state: "available" };
  } catch (error) {
    return { ...empty, state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "empty" : "invalid" };
  }
}

export const updateCenterRoutes = new Hono<AppEnv>();
updateCenterRoutes.use("*", requireAuth, requireUserSession, requireWorkspacePermission("operations:manage"), async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});
updateCenterRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  return c.json({ error: "The update center is unavailable." }, 503);
});
updateCenterRoutes.route("/system", systemUpdateRoutes);
updateCenterRoutes.get("/", async c => {
  const workspaceId = c.get("workspaceId");
  const receipts = await prisma.labRecord.findMany({
    where: { workspaceId, kind }, take: 25, orderBy: { createdAt: "desc" },
    select: { id: true, createdAt: true, data: true },
  });
  return c.json({
    ...await snapshot(), workspaceId, owner: c.get("workspaceRole") === "owner",
    requests: receipts.map(({ id, createdAt, data }) => ({ id, createdAt, ...request.parse(JSON.parse(data)) })),
  });
});
updateCenterRoutes.post("/requests", async c => {
  if (c.get("workspaceRole") !== "owner") return c.json({ error: "Only the workspace owner can request maintenance." }, 403);
  const input = await readJsonWithSchema(c, request);
  const workspaceId = c.get("workspaceId"), actorId = c.get("userId");
  const state = await snapshot();
  const match = state.available.find(v => v.action === input.action && v.build === input.build && v.sha256 === input.sha256);
  if (workspaceId !== input.workspaceId || input.current !== state.current || input.build === state.current || !match ||
    (input.action === "rollback" && (!match.compatible || input.build !== state.previous))) {
    return c.json({ error: "Workspace or release changed. Refresh before requesting maintenance." }, 409);
  }
  const record = await prisma.$transaction(async tx => {
    const row = await tx.labRecord.create({ data: {
      workspaceId, createdById: actorId, name: input.action + " " + input.build, kind, status: "requested", data: JSON.stringify(input),
    } });
    await tx.auditEvent.create({ data: {
      workspaceId, actorId, action: "appliance.request", targetType: kind, targetId: row.id,
      metadata: JSON.stringify({ action: input.action, build: input.build, sha256: input.sha256 }),
    } });
    return row;
  });
  c.set("auditRecorded", true);
  return c.json({ id: record.id }, 201);
});
