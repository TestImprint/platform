import type { Prisma } from "@prisma/client";
import type { AccessRule } from "../../lib/team-studio";

export const mappingKind = "studio.directory";
export function directoryGroups(input: unknown) {
  const values = Array.isArray(input) ? input : [input];
  if (
    values.length > 500 ||
    values.some((value) => typeof value !== "string" || value.length > 256)
  )
    return [];
  return values as string[];
}

// Only the callback for an established, verified identity may call this.
export async function applyDirectoryRules(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  connectionId: string,
  userId: string,
  groups: string[],
) {
  const config = await tx.labRecord.findFirst({
    where: { workspaceId, kind: mappingKind, parentId: connectionId },
  });
  if (!config) return;
  const rules: AccessRule[] = JSON.parse(config.data);
  if (!rules.length) return;
  const member = await tx.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId, userId } },
  });
  if (member.role === "owner") return;
  const roles = rules
    .filter((r) => groups.includes(r.group))
    .map((r) => r.role);
  const role =
    (["viewer", "editor", "admin"] as const).find((r) => roles.includes(r)) ??
    "viewer";
  if (role === member.role && member.permissionOverrides === "{}") return;
  await tx.workspaceOwnershipTransfer.deleteMany({
    where: { workspaceId, recipientId: userId },
  });
  await tx.workspaceMember.update({
    where: { id: member.id },
    data: { role, permissionOverrides: "{}" },
  });
  await tx.auditEvent.create({
    data: {
      workspaceId,
      actorId: userId,
      action: "directory.role.applied",
      targetType: "member",
      targetId: member.id,
      metadata: JSON.stringify({ connectionId, role }),
    },
  });
}
