import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { memberAccess } from "./authorization";
import { prisma } from "./db";
import { getDesktopPublisher, type DesktopHandoff } from "./desktop-auth";
import { isHosted } from "./deployment";
import { requireAuth, type AppEnv } from "./middleware";

// Never fall back to another membership for an out-of-browser credential.
// Recheck access both when redeeming the code and when publishing a flow.
export async function desktopAccess(grant: DesktopHandoff) {
  const { userId, workspaceId, scope } = grant;
  if (!scope?.suiteId) return null;
  const membership = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: {
      role: true, permissionOverrides: true,
      user: { select: { emailVerified: true, sessionVersion: true } },
    },
  });
  if (!membership?.user.emailVerified || membership.user.sessionVersion !== scope.sessionVersion) return null;
  const access = memberAccess(membership);
  if (!access.permissions.includes("flows:write") || !access.permissions.includes("suites:write")) return null;
  return access;
}

// This middleware is installed only on POST /api/flows. No other handler
// accepts a qvr_ credential, including session renewal and workspace switching.
export const requireFlowPublisher: MiddlewareHandler<AppEnv> = async (c, next) => {
  const authorization = c.req.header("Authorization");
  if (!isHosted() || !authorization?.startsWith("Bearer qvr_")) return requireAuth(c, next);
  const grant = await getDesktopPublisher(authorization.slice(7));
  if (!grant?.scope) return c.json({ error: "Reconnect the recorder from your suite." }, 401);
  const access = await desktopAccess(grant);
  if (!access) return c.json({ error: "Recorder access has expired or was revoked." }, 403);
  c.set("desktopSuiteId", grant.scope.suiteId);
  c.set("userId", grant.userId);
  c.set("workspaceId", grant.workspaceId);
  c.set("workspaceRole", access.role);
  c.set("workspacePermissions", ["flows:write", "suites:write"]);
  c.set("isApiKey", false);
  c.set("apiKeyScopes", []);
  await next();
};

// Persist only replay fields. In particular, thumbnails can include the visible
// contents of a form, and captured values must be read again during replay.
const recorderStep = z.object({
  id: z.string().min(1), source: z.enum(["web", "extension"]),
  action: z.enum(["navigate", "click", "dblclick", "right_click", "input", "select",
    "keypress", "assert", "capture", "wait"]),
  selector: z.string(), tag_name: z.string(), timestamp: z.number(), url: z.string(),
  value: z.string().nullish(), text_content: z.string().nullish(),
  role: z.string().nullish(), accessible_name: z.string().nullish(),
  assertion_type: z.string().nullish(), capture_name: z.string().nullish(),
  sensitive: z.boolean().optional(),
});

export function recorderSteps(source: "web" | "extension", steps: unknown[]) {
  if (!steps.length) throw new HTTPException(400, { message: "Record a browser action first." });
  return steps.map(raw => {
    const parsed = recorderStep.safeParse(raw);
    if (!parsed.success || parsed.data.source !== source) {
      throw new HTTPException(400, { message: "Cloud recorder uploads support browser steps only. Save other recordings locally." });
    }
    const step = parsed.data;
    if (step.action === "navigate") {
      const target = step.value || step.url;
      if (!URL.canParse(target) || !["https:", "http:"].includes(new URL(target).protocol)) {
        throw new HTTPException(400, { message: "Use an HTTP or HTTPS page for browser navigation." });
      }
    }
    if (step.sensitive || step.action === "capture") {
      delete step.value;
      delete step.text_content;
    }
    return step;
  });
}
