import type { PrismaClient } from "@prisma/client";
import { createRuntimePrismaClient } from "./platform-runner-env";

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

export const prisma = globalForPrisma.prisma || createRuntimePrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

// Report imports can hold an interactive transaction for much longer than a
// request. Give them their own queue without adding connections to every worker.
let importClient: PrismaClient | undefined;
export function reportWriter(): PrismaClient {
  return importClient ??= createRuntimePrismaClient({ singleConnection: true });
}

export async function disconnectDatabase() {
  await Promise.allSettled([prisma.$disconnect(), importClient?.$disconnect()]);
}
