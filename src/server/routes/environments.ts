import { Hono } from "hono";
import type { Context } from "hono";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { readJsonObject } from "../validation";
import { encryptSecret, decryptSecret } from "../secret-crypto";

export const environmentRoutes = new Hono<AppEnv>();
const manage = requireWorkspacePermission("environments:manage");

function canReveal(c: Context<AppEnv>) {
  const scopes = c.get("apiKeyScopes");
  return c.get("workspaceRole") === "owner" && (scopes.includes("*") || scopes.includes("admin"));
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KEY_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

function publicVariable(v: {
  id: string;
  key: string;
  isSecret: boolean;
  value: string;
  createdAt: Date;
  updatedAt: Date;
}): {
  id: string;
  key: string;
  isSecret: boolean;
  value: string | null;
  preview: string | null;
  createdAt: Date;
  updatedAt: Date;
} {
  return {
    id: v.id,
    key: v.key,
    isSecret: v.isSecret,
    value: v.isSecret ? null : v.value,
    preview: v.isSecret ? "••••••••" : null,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
}

function publicEnv(env: {
  id: string;
  name: string;
  label: string;
  baseUrl: string;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
  _count?: { variables: number };
}) {
  return {
    id: env.id,
    name: env.name,
    label: env.label,
    baseUrl: env.baseUrl,
    isDefault: env.isDefault,
    variableCount: env._count?.variables ?? 0,
    createdAt: env.createdAt,
    updatedAt: env.updatedAt,
  };
}

async function loadOwnedEnvironment(
  c: Context<AppEnv>,
  id: string,
): Promise<{ id: string; workspaceId: string } | null> {
  const workspaceId = c.get("workspaceId");
  return prisma.environment.findFirst({
    where: { id, workspaceId },
    select: { id: true, workspaceId: true },
  });
}

function validateBaseUrl(input: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof input !== "string" || !input.trim()) {
    return { ok: false, error: "baseUrl is required" };
  }
  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    return { ok: false, error: "baseUrl must be a full URL (https://example.com)" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "baseUrl must use http or https" };
  }
  // Strip trailing slash and any path/search/hash - we only keep the origin
  return { ok: true, url: parsed.origin };
}

/* ── GET /api/environments ── */
environmentRoutes.get("/", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const envs = await prisma.environment.findMany({
    where: { workspaceId },
    include: { _count: { select: { variables: true } } },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  });
  return c.json(envs.map(publicEnv));
});

/* ── POST /api/environments ── */
environmentRoutes.post("/", requireAuth, manage, async (c) => {
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);

  const name = typeof body.name === "string" ? body.name.trim().toLowerCase() : "";
  const label = typeof body.label === "string" ? body.label.trim() : "";

  if (!NAME_RE.test(name)) {
    return c.json(
      { error: "name must be lowercase letters/numbers/dashes (max 40 chars), starting with a letter or number" },
      400,
    );
  }
  if (!label || label.length > 60) {
    return c.json({ error: "label is required (max 60 characters)" }, 400);
  }

  const baseUrlCheck = validateBaseUrl(body.baseUrl);
  if (!baseUrlCheck.ok) return c.json({ error: baseUrlCheck.error }, 400);

  const isDefault = body.isDefault === true;

  const duplicate = await prisma.environment.findUnique({
    where: { workspaceId_name: { workspaceId, name } },
    select: { id: true },
  });
  if (duplicate) return c.json({ error: "An environment with that name already exists" }, 400);

  const env = await prisma.$transaction(async (tx) => {
    if (isDefault) {
      await tx.environment.updateMany({ where: { workspaceId }, data: { isDefault: false } });
    }
    return tx.environment.create({
      data: { workspaceId, name, label, baseUrl: baseUrlCheck.url, isDefault },
      include: { _count: { select: { variables: true } } },
    });
  });

  return c.json(publicEnv(env), 201);
});

/* ── PATCH /api/environments/:id ── */
environmentRoutes.patch("/:id", requireAuth, manage, async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");

  const existing = await loadOwnedEnvironment(c, id);
  if (!existing) return c.json({ error: "Environment not found" }, 404);

  const body = await readJsonObject(c);
  const data: { label?: string; baseUrl?: string; isDefault?: boolean } = {};

  if (body.label !== undefined) {
    if (typeof body.label !== "string" || !body.label.trim() || body.label.length > 60) {
      return c.json({ error: "label is required (max 60 characters)" }, 400);
    }
    data.label = body.label.trim();
  }

  if (body.baseUrl !== undefined) {
    const check = validateBaseUrl(body.baseUrl);
    if (!check.ok) return c.json({ error: check.error }, 400);
    data.baseUrl = check.url;
  }

  if (body.isDefault !== undefined) data.isDefault = body.isDefault === true;

  if (Object.keys(data).length === 0) {
    return c.json({ error: "No updatable fields provided" }, 400);
  }

  const env = await prisma.$transaction(async (tx) => {
    if (data.isDefault) {
      await tx.environment.updateMany({
        where: { workspaceId, NOT: { id } },
        data: { isDefault: false },
      });
    }
    return tx.environment.update({
      where: { id },
      data,
      include: { _count: { select: { variables: true } } },
    });
  });

  return c.json(publicEnv(env));
});

/* ── DELETE /api/environments/:id ── */
environmentRoutes.delete("/:id", requireAuth, manage, async (c) => {
  const id = c.req.param("id");
  const existing = await loadOwnedEnvironment(c, id);
  if (!existing) return c.json({ error: "Environment not found" }, 404);

  await prisma.environment.delete({ where: { id } });
  return c.body(null, 204);
});

/* ── GET /api/environments/:id/variables ── */
environmentRoutes.get("/:id/variables", requireAuth, async (c) => {
  const id = c.req.param("id");
  const existing = await loadOwnedEnvironment(c, id);
  if (!existing) return c.json({ error: "Environment not found" }, 404);

  const variables = await prisma.environmentVariable.findMany({
    where: { environmentId: id },
    orderBy: { key: "asc" },
  });

  return c.json(variables.map(publicVariable));
});

/* ── POST /api/environments/:id/variables ── */
environmentRoutes.post("/:id/variables", requireAuth, manage, async (c) => {
  const id = c.req.param("id");
  const existing = await loadOwnedEnvironment(c, id);
  if (!existing) return c.json({ error: "Environment not found" }, 404);

  const body = await readJsonObject(c);
  const key = typeof body.key === "string" ? body.key.trim() : "";
  const value = typeof body.value === "string" ? body.value : "";
  const isSecret = body.isSecret === true;

  if (!KEY_RE.test(key)) {
    return c.json(
      { error: "key must be UPPER_SNAKE_CASE (letters, digits, underscores; starts with a letter)" },
      400,
    );
  }
  if (value.length === 0) return c.json({ error: "value is required" }, 400);
  if (value.length > 4000) return c.json({ error: "value is too long (max 4000 chars)" }, 400);

  const stored = isSecret ? encryptSecret(value) : value;

  const created = await prisma.environmentVariable
    .create({ data: { environmentId: id, key, value: stored, isSecret } })
    .catch((err: unknown) => {
      // P2002 - unique constraint on (environmentId, key)
      const e = err as { code?: string };
      if (e?.code === "P2002") return null;
      throw err;
    });

  if (!created) return c.json({ error: "A variable with that key already exists" }, 400);

  return c.json(publicVariable(created), 201);
});

/* ── PATCH /api/environments/:id/variables/:varId ── */
environmentRoutes.patch("/:id/variables/:varId", requireAuth, manage, async (c) => {
  const id = c.req.param("id");
  const varId = c.req.param("varId");

  const existing = await loadOwnedEnvironment(c, id);
  if (!existing) return c.json({ error: "Environment not found" }, 404);

  const variable = await prisma.environmentVariable.findFirst({
    where: { id: varId, environmentId: id },
  });
  if (!variable) return c.json({ error: "Variable not found" }, 404);

  const body = await readJsonObject(c);
  const data: { value?: string; isSecret?: boolean } = {};

  // Toggling isSecret may flip how the (potentially unchanged) value is stored
  let nextIsSecret = variable.isSecret;
  if (body.isSecret !== undefined) {
    nextIsSecret = body.isSecret === true;
    data.isSecret = nextIsSecret;
  }

  if (body.value !== undefined) {
    if (typeof body.value !== "string" || body.value.length === 0) {
      return c.json({ error: "value is required" }, 400);
    }
    if (body.value.length > 4000) {
      return c.json({ error: "value is too long (max 4000 chars)" }, 400);
    }
    data.value = nextIsSecret ? encryptSecret(body.value) : body.value;
  } else if (data.isSecret !== undefined && data.isSecret !== variable.isSecret) {
    // Removing the mask without replacing the value discloses the saved secret.
    if (variable.isSecret && !canReveal(c)) {
      return c.json({ error: "Only the workspace owner can reveal secret values" }, 403);
    }
    // Re-encode existing value under the new secrecy mode
    const plain = variable.isSecret ? decryptSecret(variable.value) : variable.value;
    data.value = nextIsSecret ? encryptSecret(plain) : plain;
  }

  if (Object.keys(data).length === 0) {
    return c.json({ error: "No updatable fields provided" }, 400);
  }

  const updated = await prisma.environmentVariable.update({ where: { id: varId }, data });
  return c.json(publicVariable(updated));
});

/* ── DELETE /api/environments/:id/variables/:varId ── */
environmentRoutes.delete("/:id/variables/:varId", requireAuth, manage, async (c) => {
  const id = c.req.param("id");
  const varId = c.req.param("varId");

  const existing = await loadOwnedEnvironment(c, id);
  if (!existing) return c.json({ error: "Environment not found" }, 404);

  const variable = await prisma.environmentVariable.findFirst({
    where: { id: varId, environmentId: id },
  });
  if (!variable) return c.json({ error: "Variable not found" }, 404);

  await prisma.environmentVariable.delete({ where: { id: varId } });
  return c.body(null, 204);
});

/* ── POST /api/environments/:id/variables/:varId/reveal - owner only ── */
environmentRoutes.post("/:id/variables/:varId/reveal", requireAuth, async (c) => {
  if (!canReveal(c)) {
    return c.json({ error: "Only the workspace owner can reveal secret values" }, 403);
  }

  const id = c.req.param("id");
  const varId = c.req.param("varId");

  const existing = await loadOwnedEnvironment(c, id);
  if (!existing) return c.json({ error: "Environment not found" }, 404);

  const variable = await prisma.environmentVariable.findFirst({
    where: { id: varId, environmentId: id },
  });
  if (!variable) return c.json({ error: "Variable not found" }, 404);

  const plain = variable.isSecret ? decryptSecret(variable.value) : variable.value;
  return c.json({ key: variable.key, value: plain });
});
