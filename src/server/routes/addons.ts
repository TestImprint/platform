import type { Prisma } from "@prisma/client";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { addonManifestSchema, MAX_ADDON_BYTES, type InstalledAddon } from "../../lib/addons";
import { installedAddon } from "../addons";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";

export const addonRoutes = new Hono<AppEnv>();
const manage = requireWorkspacePermission("addons:manage");
const MAX_ADDONS = 20;
// SQLite permits one writer. Starting several interactive transactions at
// once can exhaust the appliance's worker pool while the first holds the lock.
// Queue only the database work. The unique index still guards other processes.
let pendingWrite = Promise.resolve();
function writeAddon<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const result = pendingWrite.then(() => prisma.$transaction(operation));
  // Return errors to the caller without poisoning the queue.
  pendingWrite = result.then(() => undefined, () => undefined);
  return result;
}
const patchSchema = z.union([
  z.strictObject({ enabled: z.boolean() }),
  z.strictObject({ rollback: z.literal(true) }),
]);

addonRoutes.use("*", requireAuth, async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

addonRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if ("code" in error && error.code === "P2002") {
    return c.json({ error: "Another add-on with this capability is enabled. Disable it first." }, 409);
  }
  throw error;
});

async function readBody<T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<T> {
  const raw = await c.req.text();
  if (Buffer.byteLength(raw) > MAX_ADDON_BYTES) {
    throw new HTTPException(413, { message: "The maximum add-on size is 16 KiB." });
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new HTTPException(400, { message: "Request body must contain valid JSON." });
  }
  // Validate the original object so unexpected fields cannot be stripped first.
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new HTTPException(400, { message: parsed.error.issues[0]?.message ?? "Invalid add-on." });
  }
  return parsed.data;
}

async function audit(
  tx: Prisma.TransactionClient,
  c: Context<AppEnv>,
  action: "install" | "update" | "enable" | "disable" | "rollback" | "remove",
  addon: InstalledAddon,
) {
  await tx.auditEvent.create({
    data: {
      workspaceId: c.get("workspaceId"),
      actorId: c.get("userId"),
      action: "addon." + action,
      targetType: "addon",
      targetId: addon.manifest.id,
      metadata: JSON.stringify({
        capability: addon.manifest.capabilities[0],
        version: addon.manifest.version, previousVersion: addon.previousVersion, enabled: addon.enabled,
      }),
      ipAddress: c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip"),
      userAgent: c.req.header("user-agent"),
    },
  });
}

addonRoutes.get("/", async c => {
  const rows = await prisma.workspaceAddon.findMany({
    where: { workspaceId: c.get("workspaceId") },
    orderBy: { id: "asc" },
  });
  return c.json({ addons: rows.map(installedAddon) });
});

addonRoutes.post("/", manage, async c => {
  const manifest = await readBody(c, addonManifestSchema);
  const workspaceId = c.get("workspaceId");
  const { id } = manifest;
  const where = { workspaceId_id: { workspaceId, id } };
  const content = JSON.stringify(manifest);
  const result = await writeAddon(async tx => {
    const current = await tx.workspaceAddon.findUnique({ where });
    if (current?.manifest === content) {
      throw new HTTPException(409, { message: "This exact add-on is already installed." });
    }
    if (!current && await tx.workspaceAddon.count({ where: { workspaceId } }) >= MAX_ADDONS) {
      throw new HTTPException(409, { message: "A workspace can have up to 20 installed add-ons." });
    }
    const row = current
      ? await tx.workspaceAddon.update({
        where, data: { manifest: content, previousManifest: current.manifest, enabled: false },
      })
      : await tx.workspaceAddon.create({ data: { workspaceId, id, manifest: content } });
    const addon = installedAddon(row);
    await audit(tx, c, current ? "update" : "install", addon);
    return { addon, created: !current };
  });
  return c.json(result.addon, result.created ? 201 : 200);
});

addonRoutes.patch("/:id", manage, async c => {
  const change = await readBody(c, patchSchema);
  const workspaceId = c.get("workspaceId");
  const where = { workspaceId_id: { workspaceId, id: c.req.param("id") } };
  const addon = await writeAddon(async tx => {
    const current = await tx.workspaceAddon.findUnique({ where });
    if (!current) throw new HTTPException(404, { message: "Add-on not found." });
    if ("rollback" in change) {
      if (!current.previousManifest || !installedAddon(current).previousVersion) {
        throw new HTTPException(409, { message: "No previous revision is available." });
      }
      const reverted = installedAddon(await tx.workspaceAddon.update({
        where, data: { manifest: current.previousManifest, previousManifest: current.manifest, enabled: false },
      }));
      await audit(tx, c, "rollback", reverted);
      return reverted;
    }
    if (current.enabled === change.enabled) return installedAddon(current);
    // The database's partial unique index arbitrates simultaneous enables.
    const updated = installedAddon(await tx.workspaceAddon.update({ where, data: change }));
    await audit(tx, c, change.enabled ? "enable" : "disable", updated);
    return updated;
  });
  return c.json(addon);
});

addonRoutes.delete("/:id", manage, async c => {
  const where = { workspaceId_id: { workspaceId: c.get("workspaceId"), id: c.req.param("id") } };
  await writeAddon(async tx => {
    const current = await tx.workspaceAddon.findUnique({ where });
    if (!current) throw new HTTPException(404, { message: "Add-on not found." });
    await tx.workspaceAddon.delete({ where });
    await audit(tx, c, "remove", installedAddon(current));
  });
  return c.json({ ok: true });
});
