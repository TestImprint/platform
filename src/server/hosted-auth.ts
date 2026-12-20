import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { Resend } from "resend";
import { z } from "zod";
import { getAuthSecret } from "./config";
import { isApprovedBetaOwner } from "./beta-control";
import { prisma } from "./db";
import { isHosted } from "./deployment";
import { readJsonObject } from "./validation";
import { invitationToken, pendingInvitation } from "./workspace-invitations";

type Purpose = "signup" | "reset";
const address = z.string().max(254).email();
const tenMinutes = 10 * 60_000;
const maxAttempts = 5;
const buckets = new Map<string, { count: number; expires: number }>();

// Process-local limits supplement the persistent attempt counter on each code.
// All windows have the same length, so expired entries are at the front.
function withinLimit(key: string, limit: number) {
  const now = Date.now();
  for (const [name, entry] of buckets) {
    if (entry.expires > now) break;
    buckets.delete(name);
  }
  const entry = buckets.get(key);
  if (entry) return ++entry.count <= limit;
  if (buckets.size >= 20_000) return false;
  buckets.set(key, { count: 1, expires: now + tenMinutes });
  return true;
}

function peer(c: Context) {
  // Only opt in when Cloudflare is the sole route to the origin.
  const forwarded = c.req.header("CF-Connecting-IP");
  if (process.env.TESTIMPRINT_TRUST_CLOUDFLARE_IP === "1" && forwarded && isIP(forwarded)) return forwarded;
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    // In-process app.request() has no Node socket. Share one bucket.
    return "unknown";
  }
}

export function limitHostedAuth(c: Context, action: Purpose | "signin" | "signup-mail" | "reset-mail" | "google" | "sso" | "beta" | "recorder", email = "") {
  c.header("Cache-Control", "no-store");
  const mail = action.endsWith("-mail");
  if (!withinLimit(action + ":ip:" + peer(c), mail ? 30 : 60) ||
      (action !== "google" && action !== "sso" && action !== "recorder" && !withinLimit(action + ":email:" + email.slice(0, 254).toLowerCase(), mail ? 3 : 10))) {
    throw new HTTPException(429, { message: "Too many requests. Try again in 10 minutes." });
  }
}

export function hostedPasswordError(password: string) {
  if (Buffer.byteLength(password) > 72 || Array.from(password).length < 12) {
    return "Use at least 12 characters and at most 72 UTF-8 bytes for your password.";
  }
}

export const invalidCode = "Invalid or expired code. Request a new code and try again.";

// Bind codes to the exact invitation or account version. A database copy
// alone cannot be used to check guesses against the short numeric code.
function digest(id: string, purpose: Purpose, email: string, binding: string, code: string) {
  return createHmac("sha256", getAuthSecret())
    .update(JSON.stringify(["hosted-auth", id, purpose, email, binding, code])).digest();
}

async function sendCode(email: string, purpose: Purpose, code: string) {
  const key = process.env.RESEND_API_KEY, from = process.env.EMAIL_FROM;
  if (!key || !from) throw new Error("Hosted email is unavailable.");
  const action = purpose === "signup" ? "verify your email" : "reset your password";
  const result = await new Resend(key).emails.send({
    from, to: email,
    subject: purpose === "signup" ? "Verify your TestImprint email" : "Reset your TestImprint password",
    text: `Use ${code} to ${action} in TestImprint. It expires in 10 minutes.\n\nIf you didn't request this code, ignore this email. Never share the code.`,
  });
  if (result.error) throw new Error("Hosted email was declined.");
}

async function canResetPassword(db: Prisma.TransactionClient, user: { id: string; password: string }) {
  if (user.password) return true;
  return !!await db.account.findFirst({
    where: { userId: user.id, type: "oidc", provider: "google" }, select: { id: true },
  });
}

async function issueCode(email: string, purpose: Purpose, body: Record<string, unknown>) {
  if (!address.safeParse(email).success) return;
  const user = await prisma.user.findUnique({ where: { email } });
  let binding = "";
  if (purpose === "signup") {
    if (user) return;
    if (Object.hasOwn(body, "inviteToken")) {
      binding = invitationToken(body.inviteToken);
      await pendingInvitation(prisma, binding, email);
    } else if (!await isApprovedBetaOwner(email)) return;
  } else {
    // SSO-only and unverified accounts must not acquire a local login this way.
    if (!user?.emailVerified || !await canResetPassword(prisma, user)) return;
    binding = user.id + ":" + user.sessionVersion;
  }
  const code = String(randomInt(100_000_000)).padStart(8, "0");
  const id = randomUUID();
  await prisma.$transaction(async (tx) => {
    await tx.hostedAuthChallenge.deleteMany({
      where: { OR: [{ expiresAt: { lte: new Date() } }, { email, purpose }] },
    });
    await tx.hostedAuthChallenge.create({
      data: {
        id, email, purpose, digest: digest(id, purpose, email, binding, code).toString("hex"),
        expiresAt: new Date(Date.now() + tenMinutes),
      },
    });
  });
  // Mail provider latency and errors must not disclose eligibility.
  void sendCode(email, purpose, code).catch(async () => {
    console.error("[hosted-auth] Code delivery failed.");
    await prisma.hostedAuthChallenge.deleteMany({ where: { id } });
  }).catch(() => console.error("[hosted-auth] Failed to invalidate an undelivered code."));
}

export async function requestHostedCode(c: Context, purpose: Purpose) {
  if (!isHosted()) return c.notFound();
  const body = await readJsonObject(c);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  limitHostedAuth(c, `${purpose}-mail`, email);
  // Keep the same response and minimum delay for unknown and approved mailboxes.
  await Promise.all([
    new Promise((resolve) => setTimeout(resolve, 150)),
    issueCode(email, purpose, body).catch((error) => {
      if (!(error instanceof HTTPException)) console.error("[hosted-auth] Could not issue a code.");
    }),
  ]);
  return c.json({ ok: true });
}

// Called in the mutation's transaction. On an incorrect code the caller must
// return normally, so the attempt counter commits even on failed verification.
export async function consumeHostedCode(
  tx: Prisma.TransactionClient, purpose: Purpose, email: string, binding: string, code: unknown,
) {
  const row = await tx.hostedAuthChallenge.findFirst({
    where: { purpose, email, expiresAt: { gt: new Date() }, attempts: { lt: maxAttempts } },
  });
  if (!row) return false;
  const active = { id: row.id, expiresAt: { gt: new Date() }, attempts: { lt: maxAttempts } };
  if (typeof code !== "string" || !/^\d{8}$/.test(code) ||
      !timingSafeEqual(Buffer.from(row.digest, "hex"), digest(row.id, purpose, email, binding, code))) {
    await tx.hostedAuthChallenge.updateMany({ where: active, data: { attempts: { increment: 1 } } });
    return false;
  }
  const claimed = await tx.hostedAuthChallenge.deleteMany({ where: active });
  return claimed.count === 1;
}

export async function resetHostedPassword(c: Context) {
  if (!isHosted()) return c.notFound();
  const body = await readJsonObject(c);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  limitHostedAuth(c, "reset", email);
  const error = hostedPasswordError(password);
  if (error) return c.json({ error }, 400);
  const hashed = await bcrypt.hash(password, 10);
  const changed = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { email } });
    if (!user?.emailVerified || !await canResetPassword(tx, user)) return false;
    const binding = user.id + ":" + user.sessionVersion;
    if (!await consumeHostedCode(tx, "reset", email, binding, body.code)) return false;
    await tx.user.update({
      where: { id: user.id, sessionVersion: user.sessionVersion },
      data: { password: hashed, sessionVersion: { increment: 1 } },
    });
    return true;
  });
  return changed ? c.json({ ok: true }) : c.json({ error: invalidCode }, 400);
}
