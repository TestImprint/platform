import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { prisma } from "./db";
import type { AppEnv } from "./middleware";

type AuditInput = {
  workspaceId: string;
  actorId?: string | null;
  actorEmail?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
};

export async function writeAuditEvent(input: AuditInput): Promise<void> {
  await prisma.auditEvent.create({
    data: {
      workspaceId: input.workspaceId,
      actorId: input.actorId ?? null,
      actorEmail: input.actorEmail ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      metadata: JSON.stringify(input.metadata ?? {}),
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
    },
  });
}

export function redactRequestSecrets(message: string) {
  return message
    .replace(/([?&](?:claimToken|token|invite|inviteToken|returnTo|code|state|RelayState|SAMLResponse|email)=)[^&\s]*/gi, "$1[redacted]")
    .replace(/(\/(?:companion|invite|invitations)\/)[^/\s?]+/gi, "$1[redacted]");
}

function inferTarget(path: string): { targetType: string; targetId: string | null } {
  const segments = path.split("/").filter(Boolean);
  const apiIndex = segments.indexOf("api");
  const targetType = segments[apiIndex + 1] ?? "api";
  const candidate = segments[apiIndex + 2];
  const targetId = candidate && !["dashboard", "analytics", "overview"].includes(candidate)
    ? candidate
    : null;
  return { targetType, targetId };
}

export function auditRequestInfo(c: Context<AppEnv>) {
  return {
    ipAddress: c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip") ?? null,
    userAgent: c.req.header("user-agent") ?? null,
  };
}

/** Records successful authenticated mutations unless the route already recorded its own event. */
export const auditMutations = createMiddleware<AppEnv>(async (c, next) => {
  await next();

  if (c.get("auditRecorded")) return;
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) return;
  if (c.res.status < 200 || c.res.status >= 400) return;

  const workspaceId = c.get("workspaceId");
  const actorId = c.get("userId");
  if (!workspaceId || !actorId) return;

  const path = redactRequestSecrets(c.req.path);
  const { targetType, targetId } = inferTarget(path);
  void writeAuditEvent({
    workspaceId,
    actorId,
    action: `${c.req.method.toLowerCase()}.${targetType}`,
    targetType,
    targetId,
    metadata: { path, status: c.res.status },
    ...auditRequestInfo(c),
  }).catch((error) => {
    console.warn("[audit] Failed to persist event:", error instanceof Error ? error.message : error);
  });
});
