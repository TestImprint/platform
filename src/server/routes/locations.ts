import { Hono } from "hono";
import { prisma } from "../db";
import { generateOpaqueToken, hashOpaqueToken } from "../connector-auth";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonObject } from "../validation";
import { isManagedRunner } from "../hosted-runners";

export const locationRoutes = new Hono<AppEnv>();
const manage = requireWorkspacePermission("locations:manage");

/* ── GET /api/locations ── */
locationRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const locations = await prisma.privateLocation.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      active: true,
      connectorName: true,
      status: true,
      lastSeenAt: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { runs: true, suiteSchedules: true } },
    },
  });
  return c.json(locations);
});

/* ── POST /api/locations ── */
locationRoutes.post("/", requireAuth, manage, async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) {
    return c.json({ error: "name must be between 1 and 120 characters" }, 400);
  }

  const enrollmentToken = generateOpaqueToken("qvloc_enroll_");
  const location = await prisma.privateLocation.create({
    data: {
      userId,
      workspaceId,
      name,
      enrollmentTokenHash: hashOpaqueToken(enrollmentToken),
      status: "offline",
    },
  });

  return c.json(
    {
      location: {
        id: location.id,
        name: location.name,
        active: location.active,
        status: location.status,
        connectorName: location.connectorName,
        lastSeenAt: location.lastSeenAt,
        createdAt: location.createdAt,
        updatedAt: location.updatedAt,
      },
      enrollmentToken,
    },
    201,
  );
});

/* ── PATCH /api/locations/:id ── */
locationRoutes.patch("/:id", requireAuth, manage, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const body = await readJsonObject(c);
  if (isManagedRunner(workspaceId, id)) return c.json({ error: "Only the operator can change a managed runner." }, 403);

  const existing = await prisma.privateLocation.findFirst({
    where: { id, workspaceId },
    select: { id: true },
  });
  if (!existing) return c.json({ error: "Not found" }, 404);

  const data: { name?: string; active?: boolean } = {};
  if ("name" in body) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 120) {
      return c.json({ error: "name must be between 1 and 120 characters" }, 400);
    }
    data.name = name;
  }
  if ("active" in body) data.active = body.active === true;
  if (Object.keys(data).length === 0) {
    return c.json({ error: "No updatable fields provided" }, 400);
  }

  const updated = await prisma.privateLocation.update({
    where: { id },
    data,
    select: {
      id: true,
      name: true,
      active: true,
      connectorName: true,
      status: true,
      lastSeenAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return c.json(updated);
});

/* ── POST /api/locations/:id/rotate-enrollment-token ── */
locationRoutes.post("/:id/rotate-enrollment-token", requireAuth, manage, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  if (isManagedRunner(workspaceId, id)) return c.json({ error: "Only the operator can enroll a managed runner." }, 403);

  const existing = await prisma.privateLocation.findFirst({
    where: { id, workspaceId },
    select: { id: true },
  });
  if (!existing) return c.json({ error: "Not found" }, 404);

  const enrollmentToken = generateOpaqueToken("qvloc_enroll_");
  await prisma.privateLocation.update({
    where: { id },
    data: {
      enrollmentTokenHash: hashOpaqueToken(enrollmentToken),
    },
  });

  return c.json({ enrollmentToken });
});
