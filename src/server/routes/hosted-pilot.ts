import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { Resend } from "resend";
import { z } from "zod";
import { verifyInteractiveSession } from "../auth";
import { isAiPilotEnabled, isAiWorkspaceEnabled, isBetaOwner, isPlatformAdmin } from "../beta-control";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import { getHostedAIStatus, setAiOptIn } from "../hosted-ai";
import { limitHostedAuth } from "../hosted-auth";
import { type AppEnv, requireAuth, requireUserSession } from "../middleware";
import { readJsonWithSchema } from "../validation";
import { googleConfigured } from "./google-auth";

export const hostedPilotRoutes = new Hono<AppEnv>();
const workspaceId = z.string().min(1).max(128);
const address = z.string().max(254).email();
const pageSize = 50;
const page = z.coerce.number().int().min(0).max(100000);
type Application = { email: string; createdAt: string };

// The marketing service owns its queue. This process gets a read-only volume
// and never writes decisions into a database accessible to the public site.
// Import only on the hosted runtime (Node 22.13+). Appliances also run Node 20.
async function applications(offset: number, email?: string): Promise<Application[] | null> {
  const filename = process.env.TESTIMPRINT_REQUESTS_DB;
  if (!filename) return null;
  const moduleName = "node:sqlite";
  try {
    const { DatabaseSync } = await import(moduleName);
    const db = new DatabaseSync(filename, { readOnly: true });
    try {
      const fields = "SELECT email, created_at AS createdAt FROM beta_requests";
      const rows: Application[] = email
        ? db.prepare(fields + " WHERE email = ?").all(email)
        : db.prepare(fields + " ORDER BY created_at DESC, email LIMIT ? OFFSET ?").all(pageSize + 1, offset);
      return rows.filter(row => address.safeParse(row.email).success);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

hostedPilotRoutes.use("*", async (c, next) => {
  if (!isHosted()) return c.notFound();
  if (!["GET", "HEAD"].includes(c.req.method) && (!c.req.header("Origin") ||
      c.req.header("Origin") !== process.env.PUBLIC_APP_URL)) {
    return c.json({ error: "Use the configured TestImprint origin." }, 403);
  }
  await next();
}, requireAuth, requireUserSession);

hostedPilotRoutes.get("/pilot", async c => {
  const id = c.get("workspaceId");
  const { configured, enabled, optedIn, used, limit, globalSpent, globalLimit } = await getHostedAIStatus(id);
  return c.json({
    workspaceId: id, available: configured && enabled, optedIn, used, limit,
    paused: globalSpent >= globalLimit || used >= limit,
  });
});

hostedPilotRoutes.put("/pilot", async c => {
  const input = await readJsonWithSchema(c, z.strictObject({ workspaceId, enabled: z.boolean() }));
  if (input.workspaceId !== c.get("workspaceId")) return c.json({ error: "Workspace changed." }, 409);
  await setAiOptIn(input.workspaceId, input.enabled, c.get("userId"));
  return c.json({ ok: true });
});

hostedPilotRoutes.use("/administration/*", async (c, next) => {
  const session = await verifyInteractiveSession(c);
  if (!session || session.sso || session.userId !== c.get("userId") || !isPlatformAdmin(session.userId)) {
    return c.json({ error: "Platform administrator access required." }, 403);
  }
  await next();
});

hostedPilotRoutes.get("/administration", async c => {
  const current = page.safeParse(c.req.query("page") ?? 0);
  if (!current.success) return c.json({ error: "Invalid page." }, 400);
  const rows = await applications(current.data * pageSize);
  const requests = rows?.slice(0, pageSize) ?? [];
  const emails = requests.map(row => row.email);
  const [decisions, users, workspaces, pilot, enabled] = await Promise.all([
    prisma.hostedBetaDecision.findMany({ where: { email: { in: emails } } }),
    prisma.user.findMany({ where: { email: { in: emails } }, select: { email: true } }),
    prisma.workspace.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    getHostedAIStatus(c.get("workspaceId")), isAiPilotEnabled(),
  ]);
  return c.json({
    queueConnected: rows !== null, hasMore: !!rows && rows.length > pageSize,
    requests: requests.map(row => {
      const decision = decisions.find(d => d.email === row.email);
      const status = users.some(u => u.email === row.email) ? "registered"
        : isBetaOwner(row.email) ? "preapproved" : decision?.status ?? "pending";
      return { ...row, status, notified: !!decision?.notifiedAt };
    }),
    google: googleConfigured(),
    ai: {
      configured: pilot.configured, enabled, reserved: pilot.globalSpent, budget: pilot.globalLimit, limit: pilot.limit,
      workspaces: await Promise.all(workspaces.map(async ws => {
        const { used, optedIn } = await getHostedAIStatus(ws.id);
        return { ...ws, enabled: await isAiWorkspaceEnabled(ws.id), used, optedIn };
      })),
    },
  });
});

hostedPilotRoutes.put("/administration/ai", async c => {
  const input = await readJsonWithSchema(c, z.strictObject({ workspaceId: workspaceId.optional(), enabled: z.boolean() }));
  if (input.workspaceId && !await prisma.workspace.findUnique({
    where: { id: input.workspaceId }, select: { id: true },
  })) return c.json({ error: "Workspace not found." }, 404);
  const key = input.workspaceId ? "ai:" + input.workspaceId : "ai";
  const data = { enabled: input.enabled, updatedBy: c.get("userId") };
  await prisma.hostedPilotControl.upsert({ where: { key }, create: { key, ...data }, update: data });
  return c.json({ ok: true });
});

const conflict = () => new HTTPException(409, { message: "Request already handled. Refresh the list." });

hostedPilotRoutes.post("/administration/requests", async c => {
  const { email, action } = await readJsonWithSchema(c, z.strictObject({
    email: address, action: z.enum(["approve", "decline", "retry", "revoke", "reopen"]),
  }));
  limitHostedAuth(c, "beta", email);
  const rows = await applications(0, email);
  if (!rows) return c.json({ error: "Request list unavailable." }, 503);
  if (rows.length !== 1 || isBetaOwner(email)) return c.json({ error: "No matching request." }, 404);
  const send = action === "approve" || action === "retry";
  const now = new Date();
  const update = {
    status: action === "reopen" ? "pending" : send ? "approved" : "declined",
    decidedBy: c.get("userId"), decidedAt: now, notifiedAt: null, attemptedAt: send ? now : null,
  };
  // Match the previous state before dispatching. A duplicate submission or
  // browser retry must never generate two approval emails.
  await prisma.$transaction(async tx => {
    if (await tx.user.findUnique({ where: { email }, select: { id: true } })) throw conflict();
    if (action === "approve" || action === "decline") {
      await tx.hostedBetaDecision.upsert({
        where: { email }, create: { email, status: "pending", decidedBy: update.decidedBy }, update: {},
      });
    }
    const prior = action === "reopen" ? "declined" : action === "revoke" || action === "retry" ? "approved" : "pending";
    const changed = await tx.hostedBetaDecision.updateMany({
      where: { email, status: prior, ...(action === "retry" ? {
        notifiedAt: null, OR: [{ attemptedAt: null }, { attemptedAt: { lt: new Date(Date.now() - 60_000) } }],
      } : {}) }, data: update,
    });
    if (!changed.count) throw conflict();
    if (action === "revoke") await tx.hostedAuthChallenge.deleteMany({ where: { email, purpose: "signup" } });
  });
  if (send) {
    try {
      const from = process.env.EMAIL_FROM, key = process.env.RESEND_API_KEY;
      if (!from || !key) throw new Error();
      const result = await new Resend(key).emails.send({
        from, to: email, subject: "Your TestImprint private beta access is ready",
        text: "Welcome to the TestImprint private beta! Create your workspace with this email address at " +
          process.env.PUBLIC_APP_URL + "/signup\n\nThe beta is free. If you did not request access, ignore this email.",
      });
      if (result.error) throw new Error();
      await prisma.hostedBetaDecision.updateMany({
        where: { email, status: "approved", attemptedAt: now }, data: { notifiedAt: new Date() },
      });
    } catch {
      return c.json({ error: "Approved, but email delivery was not confirmed. Wait a minute before retrying." }, 502);
    }
  }
  return c.json({ ok: true });
});
