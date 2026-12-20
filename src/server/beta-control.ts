import type { Prisma } from "@prisma/client";
import { prisma } from "./db";

export function isBetaOwner(email: string) {
  return !!email && (process.env.TESTIMPRINT_BETA_EMAILS ?? "").split(",")
    .some(candidate => candidate.trim().toLowerCase() === email.toLowerCase());
}

export async function isApprovedBetaOwner(email: string, db: Prisma.TransactionClient = prisma) {
  if (isBetaOwner(email)) return true;
  const decision = await db.hostedBetaDecision.findUnique({ where: { email: email.toLowerCase() } });
  return decision?.status === "approved";
}

export function isPlatformAdmin(userId: string) {
  return !!userId && userId === process.env.TESTIMPRINT_PLATFORM_ADMIN_ID;
}

async function enabled(key: string, db: Prisma.TransactionClient = prisma) {
  return (await db.hostedPilotControl.findUnique({ where: { key } }))?.enabled === true;
}

export const isAiPilotEnabled = (db?: Prisma.TransactionClient) => enabled("ai", db);
export const isAiWorkspaceEnabled = (workspaceId: string, db?: Prisma.TransactionClient) => enabled("ai:" + workspaceId, db);
