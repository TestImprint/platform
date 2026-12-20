import assert from "node:assert/strict";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

await withHostedAuth("production", async ({ prisma }) => {
  const { validateServerConfig } = await import("../src/server/config.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { createApp } = await import("../src/server/app.ts");
  const { isHosted } = await import("../src/server/deployment.ts");
  const origin = "https://app.example.test";
  Object.assign(process.env, {
    PUBLIC_APP_URL: origin, METRICS_TOKEN: "", TESTIMPRINT_HOSTED_RUNNERS_JSON: "{}",
    ENVIRONMENT_SECRET_KEYRING: "{}", ENVIRONMENT_SECRET_KEY_ID: "default",
    ALLOW_PRIVATE_API_TARGETS: "0", ALLOW_PRIVATE_WEBHOOKS: "0",
  });
  validateServerConfig();
  for (const [key, value] of [
    ["NODE_ENV", "development"], ["TESTIMPRINT_DEPLOYMENT_MODE", "hotsed"],
    ["PUBLIC_APP_URL", "http://app.example.test"], ["PUBLIC_APP_URL", origin + "/"],
    ["RESEND_API_KEY", ""], ["RESEND_API_KEY", "REPLACE_ME"], ["EMAIL_FROM", " "], ["TESTIMPRINT_BETA_EMAILS", "anyone"],
    ["ARTIFACT_STORAGE_PROVIDER", "s33"],
    ["AUTH_SECRET", "CHANGE_ME_with_this_placeholder_string"], ["ENVIRONMENT_SECRET_KEY", process.env.AUTH_SECRET],
    ["ALLOW_PRIVATE_API_TARGETS", "1"], ["ALLOW_PRIVATE_WEBHOOKS", "1"],
    ["ENVIRONMENT_SECRET_KEY_ID", "unknown"], ["ENVIRONMENT_SECRET_KEYRING", '{"default":"weak"}'],
  ]) {
    const previous = process.env[key];
    process.env[key] = value;
    assert.throws(validateServerConfig, undefined, key);
    process.env[key] = previous;
  }
  process.env.ENVIRONMENT_SECRET_KEYRING = "private-value";
  assert.throws(validateServerConfig, { message: "Invalid hosted ENVIRONMENT_SECRET_KEYRING." });
  process.env.ENVIRONMENT_SECRET_KEYRING = "{}";
  Object.assign(process.env, {
    ARTIFACT_STORAGE_PROVIDER: "s3", S3_BUCKET: "pilot", AWS_ACCESS_KEY_ID: "local-test",
    AWS_SECRET_ACCESS_KEY: "", S3_ENDPOINT: "https://account.r2.cloudflarestorage.com",
  });
  assert.throws(validateServerConfig, /AWS_SECRET_ACCESS_KEY/);
  process.env.AWS_SECRET_ACCESS_KEY = "local-test";
  validateServerConfig();
  process.env.S3_ENDPOINT = "http://example.test";
  assert.throws(validateServerConfig, /S3_ENDPOINT/);
  process.env.ARTIFACT_STORAGE_PROVIDER = "local";
  const app = createApp();
  const user = await prisma.user.create({ data: {
    email: "pilot@example.test", emailVerified: new Date(), password: "", workspace: "Pilot",
  } });
  const workspace = await prisma.workspace.create({ data: { name: "Pilot", slug: "pilot", ownerId: user.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role: "owner" } });
  const headers = { Cookie: "session=" + await createSessionToken(user.id, workspace.id), Origin: origin };
  const request = (path, init = {}) => app.request("/api/" + path, { headers, ...init });
  for (const [method, path] of [
    ["POST", "flows/example/selector-probe"], ["POST", "flows/example/selector-suggest"],
    ["POST", "flows/generate"], ["POST", "test-plans/example/run"], ["POST", "quality/clusters/example/rerun"],
    ["GET", "platform-ops/backups"], ["GET", "auth/sso"], ["POST", "auth/sso/example/callback"],
    ["GET", "update-center"], ["POST", "update-center/requests"], ["GET", "update-center/system"],
    ["POST", "auth/desktop-handoff"], ["POST", "governance/projects"], ["POST", "workspaces"],
    ["POST", "ai-studio/runs"], ["POST", "team-lab/drafts/example/validate"],
    ["GET", "scim/v2/Users"], ["GET", "record-ws"], ["GET", "picker-ws"],
    ["POST", "runs/example/share"], ["GET", "admin/workspaces"], ["POST", "new-unreviewed-route"],
  ]) {
    const res = await request(path, { method });
    assert.equal(res.status, 403, path);
    assert.match(res.headers.get("cache-control"), /no-store/);
  }
  assert.equal((await request("flows", { method: "POST", headers: { ...headers, Origin: "https://elsewhere.test" } })).status, 403);
  assert.equal((await app.request("/metrics")).status, 404);
  process.env.METRICS_TOKEN = "local-test-metrics";
  assert.equal((await app.request("/metrics")).status, 401);
  assert.equal((await app.request("/metrics", { headers: { Authorization: "Bearer local-test-metrics" } })).status, 200);
  assert.deepEqual(await (await app.request("/readyz")).json(), { ready: true });
  assert.equal((await app.request("/api/hosted/usage")).status, 401);
  assert.equal((await request("hosted/usage", { headers: { ...headers, "X-Workspace": "different" } })).status, 409);
  const usage = await request("hosted/usage");
  const project = await request("projects", { method: "POST", body: JSON.stringify({ name: "Pilot project" }) });
  assert.equal(project.ok, true);
  assert.deepEqual((await (await request("projects")).json()).projects.map(p => p.name), ["Pilot project"]);
  assert.match(usage.headers.get("cache-control"), /no-store/);
  assert.equal((await usage.json()).managedLocationId, null);
  const switched = await request("workspaces/switch", { method: "POST", body: JSON.stringify({ workspaceId: workspace.id }) });
  assert.equal(switched.status, 200);
  const cookie = switched.headers.get("set-cookie").split(";")[0];
  assert.equal((await request("auth/me", { headers: { Cookie: cookie } })).status, 200);
  await prisma.user.update({ where: { id: user.id }, data: { sessionVersion: { increment: 1 } } });
  assert.equal((await request("auth/me", { headers: { Cookie: cookie } })).status, 401);
  delete process.env.TESTIMPRINT_DEPLOYMENT_MODE;
  assert.equal(isHosted(), false);
  assert.equal((await request("auth/sso")).status, 200);
  console.log("Hosted deployment policy, origin, configuration and session renewal passed.");
});
