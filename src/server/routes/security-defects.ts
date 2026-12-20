import { createHash } from "node:crypto";
import type { LabRecord, Prisma } from "@prisma/client";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { DEFECT_STATES, type SecurityDefect } from "../../lib/security-defects";
import { reportFormatNames, SECURITY_REPORT_FORMATS } from "../../lib/security-formats";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { TEAM_KINDS } from "../team-lab";
import { readJsonWithSchema } from "../validation";

const assignment = z.string().min(1).max(200);
const createInput = z.object({ index: z.number().int().min(0).max(99), assigneeId: assignment }).strict();
const updateInput = z.object({
  version: z.number().int().positive(), assigneeId: assignment, status: z.enum(DEFECT_STATES),
}).strict();
const summary = z.object({
  format: z.enum(SECURITY_REPORT_FORMATS),
  findings: z.array(z.object({
    severity: z.enum(["critical", "high", "moderate", "low", "info"]),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })).max(100),
});
const kind = TEAM_KINDS.defect;
const manage = requireWorkspacePermission("defects:manage");

// Only derive defect identities from the immutable, server-produced summary.
// Legacy numbered aliases can change between reports, so keep those links local.
async function sources(db: Prisma.TransactionClient, workspaceId: string, reportId: string) {
  const report = await db.labRecord.findFirst({
    where: { id: reportId, workspaceId, kind: "security-report" },
    select: { name: true, data: true },
  });
  if (!report) throw new HTTPException(404, { message: "Security report not found." });
  const { findings, format } = summary.parse(JSON.parse(report.data));
  return findings.map(({ severity, fingerprint }, index) => {
    const identity = [workspaceId, format, report.name, fingerprint ?? [reportId, index]];
    const id = "sdef_" + createHash("sha256").update(JSON.stringify(identity)).digest("hex");
    return { id, severity, index, format };
  });
}

function present(record: LabRecord, index: number): SecurityDefect {
  const { id, version } = record;
  const status = z.enum(DEFECT_STATES).parse(record.status);
  const assigneeId = assignment.parse(JSON.parse(record.data).assigneeId);
  return { id, index, version, status, assigneeId };
}

export const securityDefectRoutes = new Hono<AppEnv>();
securityDefectRoutes.use("*", requireAuth, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});
securityDefectRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  return c.json({ error: "Could not load this security defect. Refresh and try again." }, 500);
});

securityDefectRoutes.get("/:reportId", async c => {
  const workspaceId = c.get("workspaceId");
  const items = await sources(prisma, workspaceId, c.req.param("reportId"));
  const rows = await prisma.labRecord.findMany({
    where: { workspaceId, kind, id: { in: items.map(item => item.id) } },
  });
  const byId = new Map(rows.map(row => [row.id, row]));
  const defects = items.flatMap(item => {
    const row = byId.get(item.id);
    return row ? [present(row, item.index)] : [];
  });
  return c.json({ defects });
});

type Change = { assigneeId: string; index: number } & (
  { status?: never; version?: never } | Pick<SecurityDefect, "status" | "version">
);

async function save(workspaceId: string, userId: string, reportId: string, change: Change) {
  const { assigneeId, index } = change;
  return prisma.$transaction(async tx => {
    const source = (await sources(tx, workspaceId, reportId))[index];
    if (!source) throw new HTTPException(404, { message: "Finding not found." });
    const where = { workspaceId, kind, id: source.id };
    const member = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: assigneeId } }, select: { userId: true },
    });
    if (!member) throw new HTTPException(400, { message: "Assign a member of this workspace." });
    const current = await tx.labRecord.findFirst({ where });
    let record: LabRecord;
    if (change.status === undefined) {
      // A repeat import or second editor must never replace an assignment.
      if (current) return { defect: present(current, index), created: false };
      const formatName = reportFormatNames[source.format];
      const name = `Security · ${formatName} · ${source.severity} · ${source.id.slice(5, 13)}`;
      record = await tx.labRecord.create({
        data: {
          ...where, name, status: "open", parentId: reportId, createdById: userId,
          data: JSON.stringify({
            title: name, externalWrite: false, reportId, index, severity: source.severity,
            format: source.format, assigneeId,
          }),
        },
      });
    } else {
      if (!current) throw new HTTPException(404, { message: "Defect not found." });
      const result = await tx.labRecord.updateMany({
        where: { ...where, version: change.version },
        data: {
          status: change.status, version: { increment: 1 },
          data: JSON.stringify({ ...JSON.parse(current.data), assigneeId }),
        },
      });
      if (!result.count) throw new HTTPException(409, { message: "Defect changed. Reopen it to review the latest update." });
      record = await tx.labRecord.findFirstOrThrow({ where });
    }
    await tx.labEvent.create({
      data: {
        workspaceId, recordId: source.id, authorId: userId, kind: current ? "defect_updated" : "defect_created",
        data: JSON.stringify({ status: record.status, assigneeId, reportId, index, version: record.version }),
      },
    });
    return { defect: present(record, index), created: !current };
  });
}

securityDefectRoutes.post("/:reportId", manage, async c => {
  const body = await readJsonWithSchema(c, createInput);
  const result = await save(c.get("workspaceId"), c.get("userId"), c.req.param("reportId"), body);
  return c.json(result.defect, result.created ? 201 : 200);
});

securityDefectRoutes.patch("/:reportId/:index", manage, async c => {
  const { reportId, index } = c.req.param();
  if (!/^(0|[1-9]\d?)$/.test(index)) return c.json({ error: "Invalid finding index." }, 400);
  const body = await readJsonWithSchema(c, updateInput);
  const result = await save(c.get("workspaceId"), c.get("userId"), reportId, { ...body, index: Number(index) });
  return c.json(result.defect);
});
