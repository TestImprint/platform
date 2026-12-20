// This child process only talks to the in-memory app and a temporary SQLite database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { cycle } from "../../scripts/qualification-cycle.mjs";
import { fingerprint } from "../../scripts/qualification-identity.mjs";

const root = process.argv[2];
const database = join(root, "cycle.db");
await writeFile(database, "", { flag: "wx" });
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, NODE_ENV: "test", AUTH_SECRET: randomUUID(),
  ENVIRONMENT_SECRET_KEY: randomUUID(), RUN_QUEUE_WORKER_DISABLED: "1",
  TESTIMPRINT_EMAIL: "operator@example.invalid", TESTIMPRINT_PASSWORD: randomUUID(),
});
execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { stdio: "pipe" });
const { prisma } = await import("../../src/server/db.ts");
const { app } = await import("../../src/server/app.ts");
globalThis.fetch = async (url, init) => {
  assert.equal(new URL(url).origin, "http://localhost:5173");
  return app.request(url, init);
};

try {
  const operator = await prisma.user.create({ data: {
    email: process.env.TESTIMPRINT_EMAIL, password: await bcrypt.hash(process.env.TESTIMPRINT_PASSWORD, 4), workspace: "Tests",
  } });
  const team = await prisma.workspace.create({ data: { name: "Tests", ownerId: operator.id, slug: "test-team" } });
  await prisma.workspaceMember.create({ data: { userId: operator.id, workspaceId: team.id, role: "owner" } });
  process.env.TESTIMPRINT_WORKSPACE_ID = team.id;
  process.chdir(root);
  process.argv[2] = "log";

  const first = cycle(await fingerprint());
  await import("../../scripts/track-release.mjs?first");
  await import("../../scripts/track-release.mjs?repeat");
  assert.equal(await prisma.release.count(), 1);
  assert.equal(await prisma.testPlan.count(), 5);
  assert.equal(await prisma.testPlanCase.count(), 18);
  const tracker = JSON.parse(await readFile(first.tracker, "utf8"));
  const releaseId = tracker.url.split("/").at(-1);

  // Model plans frozen before the synthetic benchmark.
  await prisma.testPlanCase.updateMany({ data: { createdAt: new Date("2024-12-01T00:00:00Z") } });
  await import("../../scripts/record-qualification.mjs?first");
  await import("../../scripts/record-qualification.mjs?repeat");
  const history = await prisma.testPlanCaseResult.findMany();
  assert.equal(history.length, 1);
  assert.equal(JSON.parse(history[0].stepResults).length, 2);

  await writeFile("src/components/next.tsx", "changed");
  const second = cycle(await fingerprint());
  await import("../../scripts/track-release.mjs?second");
  assert.notEqual(first.tracker, second.tracker);
  assert.equal(await prisma.release.count(), 2);
  assert.equal(await prisma.requirement.count(), 36);
  assert.equal(await prisma.testCase.count(), 36);
  assert.equal(await prisma.testPlanCase.count({ where: { status: "untested" } }), 35);
  const other = JSON.parse(await readFile(second.tracker, "utf8"));
  assert.notEqual(other.projectId, tracker.projectId);
  await unlink("src/components/next.tsx");
  await prisma.release.update({ where: { id: releaseId }, data: { description: second.description } });
  await assert.rejects(import("../../scripts/track-release.mjs?wrong"), /different candidate/);
  await assert.rejects(import("../../scripts/record-qualification.mjs?wrong"), /different candidate/);
  assert.equal(await prisma.testPlanCaseResult.count(), 1);
} finally {
  await prisma.$disconnect();
}
