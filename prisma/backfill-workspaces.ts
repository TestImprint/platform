/**
 * Backfill existing data into the new workspace model.
 *
 * For each existing user:
 *   1. Create a personal Workspace (name = User.workspace, slug derived).
 *   2. Add the user as the workspace owner via WorkspaceMember.
 *   3. Update every owned row (Flow, Run, Suite, etc.) to point at the new workspace.
 *
 * Safe to run multiple times - checks existing memberships before creating.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

function slugify(input: string, fallback: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || fallback;
}

async function uniqueSlug(desired: string): Promise<string> {
  let slug = desired;
  let n = 1;
  while (true) {
    const existing = await prisma.workspace.findUnique({ where: { slug } });
    if (!existing) return slug;
    n += 1;
    slug = `${desired}-${n}`;
  }
}

async function main() {
  const users = await prisma.user.findMany({
    select: { id: true, workspace: true, email: true },
    orderBy: { createdAt: "asc" },
  });

  console.log(`Backfilling ${users.length} user(s)…`);

  for (const user of users) {
    // Idempotent: if the user already owns a workspace, reuse it
    let ws = await prisma.workspace.findFirst({
      where: { ownerId: user.id },
    });

    if (!ws) {
      const desiredSlug = slugify(user.workspace || user.email.split("@")[0], `ws-${user.id.slice(0, 8)}`);
      const slug = await uniqueSlug(desiredSlug);
      ws = await prisma.workspace.create({
        data: {
          name: user.workspace || user.email.split("@")[0],
          slug,
          ownerId: user.id,
        },
      });
      console.log(`  · Created workspace ${ws.slug} for ${user.email}`);
    } else {
      console.log(`  · Reusing workspace ${ws.slug} for ${user.email}`);
    }

    // Membership row (owner)
    await prisma.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId: ws.id, userId: user.id } },
      create: { workspaceId: ws.id, userId: user.id, role: "owner" },
      update: { role: "owner" },
    });

    // Backfill every owned table - only update rows that aren't already pointing
    // at the right workspace (in case the script is re-run after manual edits)
    const wid = ws.id;
    const updates = await Promise.all([
      prisma.flow.updateMany({
        where: { userId: user.id, workspaceId: null },
        data: { workspaceId: wid },
      }),
      prisma.run.updateMany({
        where: { userId: user.id, workspaceId: null },
        data: { workspaceId: wid },
      }),
      prisma.suite.updateMany({
        where: { userId: user.id, workspaceId: null },
        data: { workspaceId: wid },
      }),
      prisma.suiteSchedule.updateMany({
        where: { userId: user.id, workspaceId: null },
        data: { workspaceId: wid },
      }),
      prisma.privateLocation.updateMany({
        where: { userId: user.id, workspaceId: null },
        data: { workspaceId: wid },
      }),
      prisma.healSuggestion.updateMany({
        where: { userId: user.id, workspaceId: null },
        data: { workspaceId: wid },
      }),
      prisma.testCase.updateMany({
        where: { userId: user.id, workspaceId: null },
        data: { workspaceId: wid },
      }),
      prisma.testCaseResult.updateMany({
        where: { userId: user.id, workspaceId: null },
        data: { workspaceId: wid },
      }),
      prisma.apiKey.updateMany({
        where: { userId: user.id, workspaceId: null },
        data: { workspaceId: wid },
      }),
      prisma.integration.updateMany({
        where: { userId: user.id, workspaceId: null },
        data: { workspaceId: wid },
      }),
    ]);

    const total = updates.reduce((sum, r) => sum + r.count, 0);
    console.log(`    backfilled ${total} resource rows`);
  }

  // Sanity check - fail loudly if anything is still null
  const orphans = await Promise.all([
    prisma.flow.count({ where: { workspaceId: null } }),
    prisma.run.count({ where: { workspaceId: null } }),
    prisma.suite.count({ where: { workspaceId: null } }),
    prisma.suiteSchedule.count({ where: { workspaceId: null } }),
    prisma.privateLocation.count({ where: { workspaceId: null } }),
    prisma.healSuggestion.count({ where: { workspaceId: null } }),
    prisma.testCase.count({ where: { workspaceId: null } }),
    prisma.testCaseResult.count({ where: { workspaceId: null } }),
    prisma.apiKey.count({ where: { workspaceId: null } }),
    prisma.integration.count({ where: { workspaceId: null } }),
  ]);
  const orphanTotal = orphans.reduce((a, b) => a + b, 0);
  if (orphanTotal > 0) {
    console.error(
      `\n⚠ ${orphanTotal} rows still have workspaceId=null. Tables (in order: flow/run/suite/schedule/location/heal/testCase/testCaseResult/apiKey/integration):`,
      orphans,
    );
    process.exit(2);
  }

  console.log("\n✓ Backfill complete. All rows are now workspace-scoped.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
