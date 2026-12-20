import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function withAssertionFixture(run) {
  const directory = await mkdtemp(join(tmpdir(), "testimprint-assertions-"));
  const database = join(directory, "fixture.db");
  Object.assign(process.env, {
    DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(),
    SCREENSHOT_DIR: join(directory, "evidence"), ARTIFACT_STORAGE_PROVIDER: "local", HEALTH_TICK_DISABLED: "1", AI_API_KEY: "",
    NODE_ENV: "test", RUN_QUEUE_WORKER_DISABLED: "1", CHECKPOINT_DISABLE: "1", REDIS_URL: "", RESEND_API_KEY: "",
  });

  let prisma;
  try {
    await writeFile(database, "");
    const migrate = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { encoding: "utf8" });
    assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
    ({ prisma } = await import("../../src/server/db.ts"));
    const { app } = await import("../../src/server/app.ts");
    const { createSessionToken } = await import("../../src/server/auth.ts");
    const owner = await prisma.user.create({ data: { email: "owner@example.test", workspace: "Shop", password: "" } });
    const workspace = await prisma.workspace.create({ data: { name: "Shop", slug: "shop", ownerId: owner.id } });
    const actor = { workspaceId: workspace.id, userId: owner.id };
    await prisma.workspaceMember.create({ data: { ...actor, role: "owner" } });
    const token = await createSessionToken(owner.id, workspace.id);

    async function request(path, data, status, method = "POST") {
      const res = await app.request("/api/" + path, {
        method, headers: { Cookie: "session=" + token, "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const body = await res.text();
      assert.equal(res.status, status, path + " " + body.slice(0, 200));
      return JSON.parse(body);
    }

    const legacy = { id: "ai_1", action: "assertion", selector: "body", source: "ai",
      assertion_type: "contains_text", text_content: "secret order confirmation" };
    await run({ prisma, workspace, actor, request, database, legacy });
  } finally {
    await prisma?.$disconnect();
    await rm(directory, { recursive: true, force: true });
  }
}
