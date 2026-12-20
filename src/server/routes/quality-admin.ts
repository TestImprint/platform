import type { SsoConnection } from "@prisma/client";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { verifyInteractiveSession } from "../auth";
import { requireWorkspacePermission } from "../authorization";
import { generateOpaqueToken, hashOpaqueToken } from "../connector-auth";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import { requireAuth, type AppEnv } from "../middleware";
import { safeJson } from "../quality-intelligence";
import { encryptSecret } from "../secret-crypto";
import { hostedSsoProvider } from "../sso-hosted";
import { readJsonWithSchema } from "../validation";

export const qualityAdminRoutes = new Hono<AppEnv>();

qualityAdminRoutes.get(
  "/admin/audit",
  requireAuth,
  requireWorkspacePermission("workspace:manage"),
  async (c) => {
    const workspaceId = c.get("workspaceId");
    const cursor = c.req.query("cursor");
    const action = c.req.query("action");
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 100);
    const events = await prisma.auditEvent.findMany({
      where: { workspaceId, ...(action ? { action } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const hasMore = events.length > limit;
    const items = (hasMore ? events.slice(0, limit) : events).map((event) => ({
      ...event,
      metadata: safeJson(event.metadata, {}),
    }));
    return c.json({ items, nextCursor: hasMore ? items.at(-1)?.id ?? null : null });
  },
);

const notificationSchema = z.object({
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  eventNames: z.array(z.string().min(1)).max(20).default([]),
  statuses: z.array(z.string().min(1)).max(10).default([]),
  environments: z.array(z.string().min(1)).max(50).default([]),
  branches: z.array(z.string().min(1)).max(50).default([]),
  integrationIds: z.array(z.string().min(1)).max(20).default([]),
  minimumSeverity: z.enum(["low", "normal", "high", "critical"]).default("normal"),
});

function notificationShape(policy: {
  id: string;
  name: string;
  enabled: boolean;
  eventNames: string;
  statuses: string;
  environments: string;
  branches: string;
  integrationIds: string;
  minimumSeverity: string;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    ...policy,
    eventNames: safeJson(policy.eventNames, []),
    statuses: safeJson(policy.statuses, []),
    environments: safeJson(policy.environments, []),
    branches: safeJson(policy.branches, []),
    integrationIds: safeJson(policy.integrationIds, []),
  };
}

qualityAdminRoutes.get("/notifications", requireAuth, async (c) => {
  const policies = await prisma.notificationPolicy.findMany({
    where: { workspaceId: c.get("workspaceId") },
    orderBy: { updatedAt: "desc" },
  });
  return c.json(policies.map(notificationShape));
});

qualityAdminRoutes.post(
  "/notifications",
  requireAuth,
  requireWorkspacePermission("integrations:manage"),
  async (c) => {
    const workspaceId = c.get("workspaceId");
    const body = await readJsonWithSchema(c, notificationSchema);
    const ownedIntegrations = await prisma.integration.count({
      where: { workspaceId, id: { in: body.integrationIds } },
    });
    if (ownedIntegrations !== body.integrationIds.length) {
      return c.json({ error: "One or more integrations are invalid." }, 400);
    }
    const policy = await prisma.notificationPolicy.create({
      data: {
        workspaceId,
        ...body,
        eventNames: JSON.stringify(body.eventNames),
        statuses: JSON.stringify(body.statuses),
        environments: JSON.stringify(body.environments),
        branches: JSON.stringify(body.branches),
        integrationIds: JSON.stringify(body.integrationIds),
      },
    });
    return c.json(notificationShape(policy), 201);
  },
);

qualityAdminRoutes.patch(
  "/notifications/:id",
  requireAuth,
  requireWorkspacePermission("integrations:manage"),
  async (c) => {
    const id = c.req.param("id");
    const workspaceId = c.get("workspaceId");
    const existing = await prisma.notificationPolicy.findFirst({ where: { id, workspaceId } });
    if (!existing) return c.json({ error: "Notification policy not found." }, 404);
    const body = await readJsonWithSchema(c, notificationSchema.partial());
    const policy = await prisma.notificationPolicy.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.minimumSeverity !== undefined
          ? { minimumSeverity: body.minimumSeverity }
          : {}),
        ...(body.eventNames ? { eventNames: JSON.stringify(body.eventNames) } : {}),
        ...(body.statuses ? { statuses: JSON.stringify(body.statuses) } : {}),
        ...(body.environments ? { environments: JSON.stringify(body.environments) } : {}),
        ...(body.branches ? { branches: JSON.stringify(body.branches) } : {}),
        ...(body.integrationIds ? { integrationIds: JSON.stringify(body.integrationIds) } : {}),
      },
    });
    return c.json(notificationShape(policy));
  },
);

qualityAdminRoutes.delete(
  "/notifications/:id",
  requireAuth,
  requireWorkspacePermission("integrations:manage"),
  async (c) => {
    const id = c.req.param("id");
    const existing = await prisma.notificationPolicy.findFirst({
      where: { id, workspaceId: c.get("workspaceId") },
    });
    if (!existing) return c.json({ error: "Notification policy not found." }, 404);
    await prisma.notificationPolicy.delete({ where: { id } });
    return c.body(null, 204);
  },
);

const ssoAdmin = new Hono<AppEnv>();
ssoAdmin.use("*", requireAuth, async (c, next) => {
  const scopes = c.get("apiKeyScopes");
  if (c.get("workspaceRole") !== "owner" || (isHosted() && c.get("isApiKey")) ||
      (!scopes.includes("*") && !scopes.includes("admin"))) {
    return c.json({ error: "Only the workspace owner can manage single sign-on." }, 403);
  }
  if (isHosted()) {
    const session = !c.req.header("Authorization") && await verifyInteractiveSession(c);
    if (!session || session.sso || session.userId !== c.get("userId") || session.workspaceId !== c.get("workspaceId")) {
      return c.json({ error: "Sign in without workspace SSO to manage providers." }, 403);
    }
  }
  c.header("Cache-Control", "no-store");
  await next();
});

const httpsUrl = z.string().trim().max(4096).refine((value) => {
  if (!/^https:\/\/[^/\\?#\s]/i.test(value) || /[\s\\#]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}, "Use an HTTPS URL without credentials or a fragment.");

const emailDomain = z.string().trim().toLowerCase().max(253).regex(
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
  "Enter a domain such as example.com.",
);

const ssoFields = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["oidc", "saml"]),
  domains: z.array(emailDomain).min(1, "Enter at least one email domain.").max(50),
  issuerUrl: httpsUrl.refine((value) => !value.includes("?"), "Issuer URLs cannot contain a query.").nullish(),
  clientId: z.string().trim().min(1).max(1024).nullish(),
  clientSecret: z.string().max(4096).refine((value) => value.trim().length >= 8,
    "The client secret must contain at least eight characters.").nullish(),
  metadataUrl: httpsUrl.nullish(),
  entryPoint: httpsUrl.nullish(),
  certificate: z.string().trim().min(20).max(65536).nullish(),
});

const ssoRequest = ssoFields.partial().extend({
  enabled: z.boolean().optional(),
  enforce: z.literal(false, { error: "New SSO enforcement is unavailable." }).optional(),
}).strict().refine((body) => Object.keys(body).length > 0, "Provide a connection setting.");

function ssoConfig(input: z.infer<typeof ssoRequest>, existing?: SsoConnection) {
  // Validate the complete result of a PATCH. The request schema rejects all
  // server-managed fields, including lastTestedAt and encrypted credentials.
  const parsed = ssoFields.safeParse({
    ...existing,
    domains: existing && safeJson(existing.domains, []),
    ...input,
  });
  if (!parsed.success) {
    throw new HTTPException(400, { message: parsed.error.issues[0].message });
  }
  const { clientSecret, domains, ...fields } = parsed.data;
  if (isHosted() && (!hostedSsoProvider(fields) || fields.metadataUrl || fields.certificate || fields.entryPoint)) {
    throw new HTTPException(400, { message: "Use Google Workspace or a single Microsoft Entra tenant." });
  }
  if (isHosted() && existing && (fields.issuerUrl !== existing.issuerUrl || fields.clientId !== existing.clientId) && !clientSecret) {
    throw new HTTPException(400, { message: "Enter the client secret for the new application." });
  }
  if (existing && existing.kind !== fields.kind) {
    throw new HTTPException(400, { message: "Create a new connection to change the provider type." });
  }
  const clientSecretEncrypted = clientSecret === undefined
    ? existing?.clientSecretEncrypted ?? null
    : clientSecret ? encryptSecret(clientSecret) : null;
  if (fields.kind === "oidc" && (!fields.issuerUrl || !fields.clientId || !clientSecretEncrypted)) {
    throw new HTTPException(400, { message: "OIDC requires an issuer URL, client ID and client secret." });
  }
  if (fields.kind === "saml" && !fields.metadataUrl && (!fields.entryPoint || !fields.certificate)) {
    throw new HTTPException(400, { message: "SAML requires IdP metadata or both an entry point and signing certificate." });
  }
  return { ...fields, domains: JSON.stringify([...new Set(domains)]), clientSecretEncrypted };
}

function ssoShape(connection: SsoConnection) {
  const { clientSecretEncrypted, certificate, scimTokenHash, ...fields } = connection;
  const base = new URL("/api/auth/sso/" + encodeURIComponent(connection.id) + "/",
    process.env.PUBLIC_APP_URL || "http://localhost:3001");
  return {
    ...fields,
    domains: safeJson<string[]>(connection.domains, []),
    clientSecretConfigured: !!clientSecretEncrypted,
    certificate: certificate ? "configured" : null,
    scimEnabled: !!scimTokenHash,
    startUrl: new URL("start", base).href,
    callbackUrl: new URL("callback", base).href,
    spMetadataUrl: connection.kind === "saml" ? new URL("metadata", base).href : null,
  };
}

ssoAdmin.get("/", async (c) => {
  const connections = await prisma.ssoConnection.findMany({
    where: { workspaceId: c.get("workspaceId") },
    orderBy: { updatedAt: "desc" },
  });
  return c.json(connections.filter(connection => !isHosted() || hostedSsoProvider(connection)).map(ssoShape));
});

const testRequired = "Test this connection successfully as the workspace owner before enabling it.";

ssoAdmin.post("/", async (c) => {
  const body = await readJsonWithSchema(c, ssoRequest);
  if (body.enabled) return c.json({ error: testRequired }, 400);
  const connection = await prisma.ssoConnection.create({
    data: { workspaceId: c.get("workspaceId"), ...ssoConfig(body), enabled: false, enforce: false },
  });
  return c.json(ssoShape(connection), 201);
});

const providerFields = ["issuerUrl", "clientId", "metadataUrl", "entryPoint", "certificate"] as const;
const accountLinks = (id: string) => ({ type: "sso", provider: "sso:" + id });

ssoAdmin.patch("/:id", async (c) => {
  const where = { id: c.req.param("id"), workspaceId: c.get("workspaceId") };
  const { enabled, enforce, ...fields } = await readJsonWithSchema(c, ssoRequest);
  const connection = await prisma.$transaction(async (tx) => {
    const existing = await tx.ssoConnection.findFirst({ where });
    if (!existing) return null;

    // An owner must be able to turn off legacy SSO even with incomplete settings.
    if (!enabled && !Object.keys(fields).length) {
      return tx.ssoConnection.update({ where, data: { enabled, enforce: false } });
    }
    const config = ssoConfig(fields, existing);
    const providerChanged = providerFields.some((key) => config[key] !== existing[key]);
    const needsTest = providerChanged || config.domains !== existing.domains ||
      config.clientSecretEncrypted !== existing.clientSecretEncrypted;
    if (enabled && (needsTest || !existing.lastTestedAt)) {
      throw new HTTPException(400, { message: testRequired });
    }
    if (providerChanged) {
      await tx.account.deleteMany({ where: accountLinks(existing.id) });
    }
    return tx.ssoConnection.update({
      where,
      data: {
        ...config,
        enabled: needsTest ? false : enabled,
        enforce: needsTest || !existing.enabled || enabled === false ? false : enforce,
        ...(needsTest ? { lastTestedAt: null } : {}),
      },
    });
  });
  if (!connection) return c.json({ error: "SSO connection not found." }, 404);
  return c.json(ssoShape(connection));
});

ssoAdmin.delete("/:id", async (c) => {
  const where = { id: c.req.param("id"), workspaceId: c.get("workspaceId") };
  const deleted = await prisma.$transaction(async (tx) => {
    const { count } = await tx.ssoConnection.deleteMany({ where });
    if (count) await tx.account.deleteMany({ where: accountLinks(where.id) });
    return count;
  });
  if (!deleted) return c.json({ error: "SSO connection not found." }, 404);
  return c.body(null, 204);
});

ssoAdmin.post("/:id/scim-token", async (c) => {
  const token = generateOpaqueToken("qvscim_");
  const { count } = await prisma.ssoConnection.updateMany({
    where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") },
    data: { scimTokenHash: hashOpaqueToken(token) },
  });
  if (!count) return c.json({ error: "SSO connection not found." }, 404);
  return c.json({ token });
});

qualityAdminRoutes.route("/admin/sso", ssoAdmin);

const agentSchema = z.object({
  capabilities: z.array(z.string().trim().min(1)).max(100).optional(),
  version: z.string().trim().max(60).nullable().optional(),
  maxConcurrency: z.number().int().min(1).max(100).optional(),
});

qualityAdminRoutes.patch(
  "/admin/agents/:id",
  requireAuth,
  requireWorkspacePermission("locations:manage"),
  async (c) => {
    const id = c.req.param("id");
    const workspaceId = c.get("workspaceId");
    const body = await readJsonWithSchema(c, agentSchema);
    const existing = await prisma.privateLocation.findFirst({ where: { id, workspaceId } });
    if (!existing) return c.json({ error: "Runner agent not found." }, 404);
    const agent = await prisma.privateLocation.update({
      where: { id },
      omit: { enrollmentTokenHash: true, connectorTokenHash: true },
      data: {
        ...(body.version !== undefined ? { version: body.version } : {}),
        ...(body.maxConcurrency !== undefined
          ? { maxConcurrency: body.maxConcurrency }
          : {}),
        ...(body.capabilities ? { capabilities: JSON.stringify(body.capabilities) } : {}),
      },
    });
    return c.json({ ...agent, capabilities: safeJson(agent.capabilities, []) });
  },
);
