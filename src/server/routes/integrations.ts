import { Hono } from "hono";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { EVENT_NAMES, deliver, generateSecret } from "../events/emitter";
import { validateOutboundUrl } from "../outbound-http";
import { readJsonObject } from "../validation";
import { requireWorkspacePermission } from "../authorization";
import { decodeGitHubConnection, githubInstallationToken, githubRequest } from "../github-app";

export const integrationRoutes = new Hono<AppEnv>();

const VALID_TYPES = new Set(["generic", "slack", "discord", "pagerduty", "email", "github"]);

// RFC-5322-ish - strict enough to reject obvious garbage, lenient on edge cases.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// GitHub repo "owner/name" - path-safe segments separated by a single slash.
const GITHUB_REPO_RE = /^[^/\s]+\/[^/\s]+$/;
const VALID_EVENTS = new Set<string>(EVENT_NAMES);
const WEBHOOK_TYPES = new Set(["generic", "slack", "discord"]);

async function validateWebhookTarget(type: string, url: string): Promise<string | null> {
  if (!WEBHOOK_TYPES.has(type)) return null;
  try {
    await validateOutboundUrl(url);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Webhook URL is not allowed";
  }
}

function publicShape(integration: {
  id: string;
  name: string;
  type: string;
  url: string;
  events: string;
  enabled: boolean;
  defaultRepo: string | null;
  lastDeliveryAt: Date | null;
  lastDeliveryStatus: string | null;
  createdAt: Date;
}) {
  let events: string[] = [];
  try {
    events = JSON.parse(integration.events);
  } catch {
    events = [];
  }
  // For github integrations, the `url` field stores the PAT — never echo
  // it back to the client. Surface a stable preview suffix instead.
  const isGithub = integration.type === "github";
  return {
    id: integration.id,
    name: integration.name,
    type: integration.type,
    url: isGithub ? maskToken(integration.url) : integration.url,
    events,
    enabled: integration.enabled,
    defaultRepo: integration.defaultRepo,
    lastDeliveryAt: integration.lastDeliveryAt,
    lastDeliveryStatus: integration.lastDeliveryStatus,
    createdAt: integration.createdAt,
  };
}

function maskToken(token: string): string {
  if (token.length <= 8) return "••••";
  return `${token.slice(0, 4)}••••${token.slice(-4)}`;
}

function validateInput(body: {
  name?: unknown;
  type?: unknown;
  url?: unknown;
  events?: unknown;
  defaultRepo?: unknown;
}): {
  name?: string;
  type?: string;
  url?: string;
  events?: string[];
  defaultRepo?: string | null;
  error?: string;
} {
  const out: {
    name?: string;
    type?: string;
    url?: string;
    events?: string[];
    defaultRepo?: string | null;
  } = {};

  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return { error: "name must be a non-empty string" };
    }
    if (body.name.length > 120) return { error: "name must be 120 characters or fewer" };
    out.name = body.name.trim();
  }

  if (body.type !== undefined) {
    if (typeof body.type !== "string" || !VALID_TYPES.has(body.type)) {
      return { error: `type must be one of: ${[...VALID_TYPES].join(", ")}` };
    }
    out.type = body.type;
  }

  if (body.url !== undefined) {
    if (typeof body.url !== "string" || !body.url.trim()) {
      return { error: "url is required" };
    }
    out.url = body.url.trim();
  }

  if (body.events !== undefined) {
    if (!Array.isArray(body.events)) {
      return { error: "events must be an array" };
    }
    const events = body.events.filter((e): e is string => typeof e === "string");
    const invalid = events.filter((e) => !VALID_EVENTS.has(e));
    if (invalid.length > 0) {
      return { error: `unknown events: ${invalid.join(", ")}` };
    }
    if (events.length === 0) {
      return { error: "subscribe to at least one event" };
    }
    out.events = events;
  }

  if (body.defaultRepo !== undefined) {
    if (body.defaultRepo === null || body.defaultRepo === "") {
      out.defaultRepo = null;
    } else if (typeof body.defaultRepo !== "string" || !GITHUB_REPO_RE.test(body.defaultRepo.trim())) {
      return { error: 'defaultRepo must be in "owner/name" form' };
    } else {
      out.defaultRepo = body.defaultRepo.trim();
    }
  }

  return out;
}

/* ── GET /api/integrations ── */
integrationRoutes.get("/", requireAuth, requireWorkspacePermission("integrations:manage"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const integrations = await prisma.integration.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
  });
  return c.json(integrations.map(publicShape));
});

/* ── POST /api/integrations - returns the secret once ── */
integrationRoutes.post("/", requireAuth, requireWorkspacePermission("integrations:manage"), async (c) => {
  const userId = c.get("userId");
  const workspaceId = c.get("workspaceId");
  const body = await readJsonObject(c);
  const v = validateInput(body);
  if (v.error) return c.json({ error: v.error }, 400);
  if (!v.name || !v.type || !v.url || !v.events) {
    return c.json({ error: "name, type, url, and events are required" }, 400);
  }

  // Email integrations expect an address, not a webhook URL
  if (v.type === "email" && !EMAIL_RE.test(v.url)) {
    return c.json({ error: "Enter a valid email address." }, 400);
  }

  // GitHub integrations need at least a repo so we have somewhere to post
  // the Check Run when the launching workflow doesn't pass commitSha/repoSlug.
  if (v.type === "github" && !v.defaultRepo) {
    return c.json({ error: "GitHub integrations require defaultRepo (\"owner/name\")." }, 400);
  }
  const targetError = await validateWebhookTarget(v.type, v.url);
  if (targetError) return c.json({ error: targetError }, 400);

  const secret = generateSecret();
  const integration = await prisma.integration.create({
    data: {
      userId,
      workspaceId,
      name: v.name,
      type: v.type,
      url: v.url,
      events: JSON.stringify(v.events),
      secret,
      defaultRepo: v.defaultRepo ?? null,
    },
  });

  return c.json({ ...publicShape(integration), secret }, 201);
});

/* ── PATCH /api/integrations/:id ── */
integrationRoutes.patch("/:id", requireAuth, requireWorkspacePermission("integrations:manage"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const body = await readJsonObject(c);

  const existing = await prisma.integration.findFirst({ where: { id, workspaceId } });
  if (!existing) return c.json({ error: "Integration not found" }, 404);

  if (existing.type === "github-app" && ["type", "url", "events", "defaultRepo"].some((key) => body[key] !== undefined)) {
    return c.json({ error: "Manage GitHub App repositories and suites through its mapping settings." }, 400);
  }

  const v = validateInput(body);
  if (v.error) return c.json({ error: v.error }, 400);

  // For email-typed integrations, validate any incoming url change as an address.
  // Effective type = new type if provided, else existing type.
  const effectiveType = v.type ?? existing.type;
  if (effectiveType === "email" && v.url !== undefined && !EMAIL_RE.test(v.url)) {
    return c.json({ error: "Enter a valid email address." }, 400);
  }
  const effectiveUrl = v.url ?? existing.url;
  if (v.type !== undefined || v.url !== undefined) {
    const targetError = await validateWebhookTarget(effectiveType, effectiveUrl);
    if (targetError) return c.json({ error: targetError }, 400);
  }

  const data: {
    name?: string;
    type?: string;
    url?: string;
    events?: string;
    enabled?: boolean;
    defaultRepo?: string | null;
  } = {};
  if (v.name !== undefined) data.name = v.name;
  if (v.type !== undefined) data.type = v.type;
  if (v.url !== undefined) data.url = v.url;
  if (v.events !== undefined) data.events = JSON.stringify(v.events);
  if (typeof body.enabled === "boolean") data.enabled = body.enabled;
  if (v.defaultRepo !== undefined) data.defaultRepo = v.defaultRepo;

  const updated = await prisma.integration.update({ where: { id }, data });
  return c.json(publicShape(updated));
});

/* ── DELETE /api/integrations/:id ── */
integrationRoutes.delete("/:id", requireAuth, requireWorkspacePermission("integrations:manage"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const existing = await prisma.integration.findFirst({ where: { id, workspaceId } });
  if (!existing) return c.json({ error: "Integration not found" }, 404);
  await prisma.integration.delete({ where: { id } });
  return c.body(null, 204);
});

/* ── POST /api/integrations/:id/test - send a synthetic ping ── */
integrationRoutes.post("/:id/test", requireAuth, requireWorkspacePermission("integrations:manage"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const integration = await prisma.integration.findFirst({ where: { id, workspaceId } });
  if (!integration) return c.json({ error: "Integration not found" }, 404);
  if (integration.type === "github-app") {
    const config = decodeGitHubConnection(integration.config);
    if (!config.installationId) return c.json({ error: "Complete GitHub App authorization first." }, 400);
    const token = await githubInstallationToken(config.installationId);
    await githubRequest("/installation/repositories?per_page=1", token);
    return c.json({ ok: true, statusCode: 200, error: null, durationMs: 0 });
  }

  // Send a synthetic run.completed payload so receivers see realistic data.
  // For GitHub integrations we synthesize a `ci` block too — without it the
  // formatter would skip the delivery and the user wouldn't actually see a
  // Check Run on their commit.
  const ci =
    integration.type === "github" && integration.defaultRepo
      ? {
          // 40-char placeholder SHA. The integration owner will see this
          // attached as a Check Run on whatever commit currently has this
          // SHA — typically none, in which case GitHub returns 422.
          commitSha: "0000000000000000000000000000000000000000",
          repoSlug: integration.defaultRepo,
        }
      : null;

  const result = await deliver(integration, {
    event: "run.completed",
    data: {
      run: {
        id: "run_test_synthetic",
        status: "passed",
        targetUrl: "https://example.com",
        environment: "test",
        browser: "chromium",
        duration: 4321,
        createdAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
      },
      flow: { id: "flow_test", name: "Synthetic test ping", source: "test" },
      suite: null,
      failedStep: null,
      ci,
    },
  });

  return c.json(result);
});

/* ── GET /api/integrations/:id/deliveries ── */
integrationRoutes.get("/:id/deliveries", requireAuth, requireWorkspacePermission("integrations:manage"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const id = c.req.param("id");
  const limit = Math.min(parseInt(c.req.query("limit") || "20"), 100);

  const integration = await prisma.integration.findFirst({ where: { id, workspaceId } });
  if (!integration) return c.json({ error: "Integration not found" }, 404);

  const deliveries = await prisma.integrationDelivery.findMany({
    where: { integrationId: id },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  return c.json(deliveries);
});

/* ── GET /api/integrations/events - catalog of available events ── */
integrationRoutes.get("/events", requireAuth, (c) => {
  return c.json({ events: EVENT_NAMES });
});
