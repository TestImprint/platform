import { HTTPException } from "hono/http-exception";
import type { Prisma } from "@prisma/client";
import { isHosted } from "./deployment";
import {
  acceptInvitation, checkPasswordPolicy, findAccountByEmail, pendingInvitation,
} from "./workspace-invitations";

async function uniqueWorkspaceSlug(tx: Prisma.TransactionClient, desired: string): Promise<string> {
  let slug = desired;
  let n = 1;
  while (await tx.workspace.findUnique({ where: { slug } })) {
    n += 1;
    slug = `${desired}-${n}`;
  }
  return slug;
}

function slugify(input: string, fallback: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || fallback;
}

// Caller has verified the identity and checked admission in this same transaction.
export async function provisionUser(
  tx: Prisma.TransactionClient, email: string, personalName: string, hashed: string, invite?: string,
) {
  const hosted = isHosted();
  const localPart = email.split("@")[0];
  const invitation = invite ? await pendingInvitation(tx, invite, email) : null;
  if (invitation) await checkPasswordPolicy(tx, email, invitation.workspaceId);
  if (await findAccountByEmail(tx, email)) {
    throw new HTTPException(400, { message: "An account with this email already exists." });
  }
  const workspace = invitation?.workspace.name ?? personalName;
  const user = await tx.user.create({
    data: {
      email, password: hashed, workspace, name: invitation ? localPart : workspace,
      emailVerified: hosted ? new Date() : undefined,
    },
  });
  if (invitation) {
    await acceptInvitation(tx, invitation.token, user.id);
    return { user, workspaceId: invitation.workspaceId };
  }

  const slug = await uniqueWorkspaceSlug(tx, slugify(workspace, `ws-${user.id.slice(0, 8)}`));
  const ws = await tx.workspace.create({ data: { name: workspace, slug, ownerId: user.id } });
  await tx.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "owner" } });
  return { user, workspaceId: ws.id };
}
