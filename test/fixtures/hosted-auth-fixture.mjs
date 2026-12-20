import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Each test runs in a dedicated process. Set a disposable database before any
// import that initializes Prisma, and capture mail at the HTTP transport.
export async function withHostedAuth(nodeEnv, run) {
  const directory = await mkdtemp(join(tmpdir(), "testimprint-hosted-auth-"));
  const database = join(directory, "hosted.db");
  const originalFetch = globalThis.fetch;
  const messages = [];
  let prisma;
  try {
    Object.assign(process.env, {
      NODE_ENV: nodeEnv, DATABASE_URL: "file:" + database, CHECKPOINT_DISABLE: "1",
      TESTIMPRINT_DEPLOYMENT_MODE: "hosted", TESTIMPRINT_TRUST_CLOUDFLARE_IP: "0",
      TESTIMPRINT_BETA_EMAILS: "second@example.test, FIRST@Example.Test ",
      AUTH_SECRET: "disposable-hosted-auth-test-secret",
      ENVIRONMENT_SECRET_KEY: "disposable-hosted-auth-test-encryption-key",
      RESEND_API_KEY: "fake-for-local-mock", EMAIL_FROM: "team@example.test",
      SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots"),
      MOBILE_APP_DIR: join(directory, "apps"), ARTIFACT_STORAGE_PROVIDER: "local", REDIS_URL: "",
    });
    await writeFile(database, "");
    const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      env: process.env, encoding: "utf8",
    });
    assert.equal(migration.status, 0, migration.stderr || migration.stdout);
    globalThis.fetch = async (input, init) => {
      assert.equal(new URL(input).hostname, "api.resend.com");
      const message = JSON.parse(init.body);
      assert.equal(message.from, process.env.EMAIL_FROM);
      messages.push(message);
      return Response.json({ id: "stub" });
    };
    ({ prisma } = await import("../../src/server/db.ts"));
    await run({ prisma, messages });
  } finally {
    globalThis.fetch = originalFetch;
    await prisma?.$disconnect();
    await rm(directory, { recursive: true, force: true });
  }
}
