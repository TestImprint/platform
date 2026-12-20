import type { LabRecord } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import { prisma } from "./db";

function encode(data: unknown, limit = 12 * 1024 * 1024): string {
  const value = JSON.stringify(data);
  if (!value || Buffer.byteLength(value) > limit) throw new HTTPException(400, { message: "Lab data exceeds the supported size." });
  return value;
}

export function serializeLabRecord<T = Record<string, unknown>>(record: LabRecord) {
  return { ...record, data: JSON.parse(record.data) as T };
}

export async function createLabRecord(input: {
  workspaceId: string; kind: string; name: string; data: unknown; status?: string;
  createdById?: string | null; parentId?: string | null; expiresAt?: Date | null;
}) {
  if (!input.kind || input.kind.length > 80 || !input.name.trim() || input.name.length > 200) throw new HTTPException(400, { message: "A valid lab kind and name are required." });
  if (input.parentId && !await prisma.labRecord.findFirst({ where: { id: input.parentId, workspaceId: input.workspaceId } })) throw new HTTPException(404, { message: "Lab parent not found." });
  return prisma.labRecord.create({ data: { ...input, name: input.name.trim(), data: encode(input.data) } });
}

export async function getLabRecord(workspaceId: string, kind: string, id: string) {
  const record = await prisma.labRecord.findFirst({ where: { id, workspaceId, kind } });
  if (!record) throw new HTTPException(404, { message: "Lab record not found." });
  return record;
}

export function listLabRecords(workspaceId: string, kind: string, options: { take?: number; parentId?: string; status?: string } = {}) {
  return prisma.labRecord.findMany({ where: { workspaceId, kind, ...(options.parentId ? { parentId: options.parentId } : {}), ...(options.status ? { status: options.status } : {}) }, orderBy: { createdAt: "desc" }, take: Math.max(1, Math.min(200, options.take || 100)) });
}

export async function updateLabRecord(workspaceId: string, kind: string, id: string, version: number, patch: { name?: string; data?: unknown; status?: string; expiresAt?: Date | null }) {
  if (!Number.isSafeInteger(version) || version < 1) throw new HTTPException(400, { message: "The current record version is required." });
  if (patch.name !== undefined && (!patch.name.trim() || patch.name.length > 200)) throw new HTTPException(400, { message: "A valid name is required." });
  return prisma.$transaction(async (tx) => {
    const { data, ...fields } = patch;
    const changed = await tx.labRecord.updateMany({ where: { id, workspaceId, kind, version }, data: { ...fields, ...(data === undefined ? {} : { data: encode(data) }), version: { increment: 1 } } });
    if (!changed.count) {
      if (!await tx.labRecord.findFirst({ where: { id, workspaceId, kind } })) throw new HTTPException(404, { message: "Lab record not found." });
      throw new HTTPException(409, { message: "This record changed. Refresh it before trying again." });
    }
    return tx.labRecord.findFirstOrThrow({ where: { id, workspaceId, kind } });
  });
}

export async function appendLabEvent(input: { workspaceId: string; recordId: string; kind: string; data: unknown; authorId?: string | null }) {
  const data = encode(input.data, 256 * 1024);
  return prisma.$transaction(async (tx) => {
    if (!await tx.labRecord.findFirst({ where: { id: input.recordId, workspaceId: input.workspaceId } })) throw new HTTPException(404, { message: "Lab record not found." });
    return tx.labEvent.create({ data: { ...input, data } });
  });
}
