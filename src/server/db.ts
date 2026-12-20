import type { PrismaClient } from "@prisma/client";
import { createRuntimePrismaClient } from "./platform-runner-env";

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

export const prisma = globalForPrisma.prisma || createRuntimePrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
