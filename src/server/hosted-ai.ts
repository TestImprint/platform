import type { Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { redact } from "../lib/ai-mask";
import { hostedSpecKey, hostedSpecModel, workspaceConfig } from "./ai/config";
import { suggestCases } from "./ai/studio";
import { memberAccess } from "./authorization";
import { isAiPilotEnabled, isAiWorkspaceEnabled } from "./beta-control";
import { prisma } from "./db";
import { isHosted } from "./deployment";

const consentKind = "hosted-ai.spec-consent.v1";
const workspaceLimit = 25;
const globalLimitCents = 2_000;
// gpt-5.4-mini-2026-03-17 standard pricing per million tokens is $0.75 in,
// $4.50 out. Even 32k input tokens + 4,096 output tokens cost $0.042432.
// Reserve $0.05 up front including framing overhead. Keep each reservation
// after timeouts, malformed replies, crashes and workspace deletion. No retries.
// Re-evaluate this bound when changing model, pricing or provider limits.
const reservationCents = 5;

const consentKey = (workspaceId: string) => ({ id: consentKind + ":" + workspaceId, workspaceId, kind: consentKind });
const unavailable = () => new HTTPException(403, { message: "AI test drafts are disabled for this workspace." });

async function operatorEnabled(workspaceId: string, db: Prisma.TransactionClient = prisma) {
  return isHosted() && await isAiPilotEnabled(db) && await isAiWorkspaceEnabled(workspaceId, db);
}

async function hasConsent(tx: Prisma.TransactionClient, workspaceId: string) {
  const record = await tx.labRecord.findFirst({
    where: { ...consentKey(workspaceId), status: "enabled" },
    select: { createdById: true, workspace: { select: { ownerId: true } } },
  });
  return !!record && record.createdById === record.workspace.ownerId;
}

export async function isAiOptedIn(workspaceId: string) {
  return isHosted() && hasConsent(prisma, workspaceId);
}

export async function setAiOptIn(workspaceId: string, enabled: boolean, userId: string): Promise<void> {
  if (!isHosted()) throw unavailable();
  await prisma.$transaction(async tx => {
    if (enabled && (!hostedSpecKey() || !await operatorEnabled(workspaceId, tx))) throw unavailable();
    const owned = await tx.workspace.findFirst({ where: { id: workspaceId, ownerId: userId }, select: { id: true } });
    if (!owned) throw new HTTPException(403, { message: "Only the workspace owner can change AI consent." });
    const key = consentKey(workspaceId);
    const state = { status: enabled ? "enabled" : "disabled", createdById: userId };
    await tx.labRecord.upsert({
      where: key, create: { ...key, ...state, name: "AI test draft consent" },
      update: { ...state, version: { increment: 1 } },
    });
    await tx.auditEvent.create({ data: {
      workspaceId, actorId: userId, action: enabled ? "ai.opt-in" : "ai.opt-out",
      targetType: "ai", targetId: consentKind, metadata: JSON.stringify({ provider: "openai", model: hostedSpecModel }),
    } });
  });
}

async function monthlyUsage(tx: Prisma.TransactionClient, workspaceId: string, now: Date) {
  const year = now.getUTCFullYear(), month = now.getUTCMonth();
  const createdAt = { gte: new Date(Date.UTC(year, month, 1)), lt: new Date(Date.UTC(year, month + 1, 1)) };
  const used = await tx.hostedAiUsage.count({ where: { workspaceId, createdAt } });
  const total = await tx.hostedAiUsage.count({ where: { createdAt } });
  return { used, reservedCents: total * reservationCents };
}

export async function getHostedAIStatus(workspaceId: string) {
  const [enabled, optedIn, usage] = await Promise.all([
    operatorEnabled(workspaceId), isAiOptedIn(workspaceId), monthlyUsage(prisma, workspaceId, new Date()),
  ]);
  return {
    configured: !!hostedSpecKey(), enabled, optedIn, used: usage.used, limit: workspaceLimit,
    globalSpent: usage.reservedCents / 100, globalLimit: globalLimitCents / 100,
  };
}

const hostedSpecRequest = z.strictObject({
  workspaceId: z.string().min(1).max(128),
  provider: z.literal("openai"),
  model: z.literal(hostedSpecModel),
  task: z.literal("spec"),
  specification: z.string().min(1).max(16_000),
  consent: z.literal(true),
});

async function reserve(workspaceId: string, userId: string) {
  await prisma.$transaction(async tx => {
    // Acquire SQLite's write lock first. A rejected request rolls back the
    // insert. Never hold the lock across the remote request.
    const now = new Date();
    await tx.hostedAiUsage.create({ data: { workspaceId, userId, createdAt: now } });
    const member = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { role: true, permissionOverrides: true },
    });
    if (!member || !memberAccess(member).permissions.includes("cases:write")
      || !await operatorEnabled(workspaceId, tx) || !await hasConsent(tx, workspaceId)) {
      throw unavailable();
    }
    const usage = await monthlyUsage(tx, workspaceId, now);
    if (usage.used > workspaceLimit || usage.reservedCents > globalLimitCents) {
      throw new HTTPException(429, { message: "The monthly AI allowance has been reached. It resets on the first day of the month at 00:00 UTC." });
    }
    const createdAt = { gt: new Date(now.getTime() - 60_000) };
    if (await tx.hostedAiUsage.count({ where: { userId, createdAt } }) > 3 ||
        await tx.hostedAiUsage.count({ where: { workspaceId, createdAt } }) > 6) {
      throw new HTTPException(429, { message: "Too many AI requests. Wait one minute and try again." });
    }
  });
}

export async function hostedSpecPreview(workspaceId: string, userId: string, body: unknown) {
  const parsed = hostedSpecRequest.safeParse(body);
  if (!parsed.success) throw new HTTPException(400, { message: "Review and approve a valid test draft request." });
  const input = parsed.data;
  if (input.workspaceId !== workspaceId) throw new HTTPException(409, { message: "Workspace changed. Reopen the assistant." });
  const key = hostedSpecKey();
  if (!key) throw unavailable();
  const text = redact(input.specification, key);
  if (!text || text !== input.specification) {
    throw new HTTPException(422, { message: "Review the masked requirements before sending." });
  }
  if (Buffer.byteLength(JSON.stringify({ specification: text })) > 16_000) {
    throw new HTTPException(413, { message: "Shorten your requirements to 16 KB or less." });
  }
  await reserve(workspaceId, userId);
  // Deliberately omit workspaceId. The appliance meter is customer-controlled
  // and is separate from the fixed, transactional pilot ledger.
  return suggestCases(workspaceConfig("openai", key, hostedSpecModel), text);
}
