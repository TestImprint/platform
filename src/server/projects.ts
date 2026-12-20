import { Prisma } from "@prisma/client";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { prisma } from "./db";
import type { AppEnv } from "./middleware";

export type ProjectId = string | null | undefined;

export async function checkedProject(
  c: Context<AppEnv>, value: unknown, db: Prisma.TransactionClient = prisma,
): Promise<ProjectId> {
  if (value === null || value === undefined) return value;
  if (typeof value !== "string" || !value.trim()) {
    throw new HTTPException(400, { message: "Choose a project or No project." });
  }
  const project = await db.project.findFirst({
    where: { id: value, workspaceId: c.get("workspaceId") }, select: { id: true },
  });
  if (!project) throw new HTTPException(404, { message: "Project not found." });
  return project.id;
}

// Absence means workspace-wide. Null means explicitly unassigned.
export function projectFilter(c: Context<AppEnv>) {
  const id = c.req.query("projectId");
  return checkedProject(c, id === "none" ? null : id);
}

export function projectRuns(projectId: ProjectId): Prisma.RunWhereInput {
  if (projectId === undefined) return {};
  if (projectId === null) return { flow: { projectId }, OR: [{ suiteId: null }, { suite: { projectId } }] };
  return { OR: [{ flow: { projectId } }, { suite: { projectId } }] };
}

// These fragments use r (Run) and f (Flow) in all three aggregate queries.
export function runProjectSql(projectId: ProjectId) {
  if (projectId === undefined) return Prisma.sql`1=1`;
  const suiteProject = Prisma.sql`(SELECT s.projectId FROM "Suite" s WHERE s.id = r.suiteId AND s.workspaceId = r.workspaceId)`;
  return projectId === null
    ? Prisma.sql`(f.projectId IS NULL AND ${suiteProject} IS NULL)`
    : Prisma.sql`(f.projectId = ${projectId} OR ${suiteProject} = ${projectId})`;
}

export type AssignedItem = { id: string; projectId: string | null };
export function auditProjectChange(c: Context<AppEnv>, targetType: string, item: AssignedItem, projectId: ProjectId) {
  return {
    workspaceId: c.get("workspaceId"), actorId: c.get("userId"), action: "project.move",
    targetType, targetId: item.id, metadata: JSON.stringify({ fromProjectId: item.projectId, toProjectId: projectId }),
  };
}

export async function auditProjectUpdate(
  db: Prisma.TransactionClient, c: Context<AppEnv>, kind: string, item: AssignedItem, projectId: ProjectId,
) {
  if (projectId !== undefined && projectId !== item.projectId) {
    await db.auditEvent.create({ data: auditProjectChange(c, kind, item, projectId) });
  }
}
