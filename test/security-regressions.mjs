import assert from "node:assert/strict";
import http from "node:http";
import {
  clearExpiredDesktopHandoffs,
  consumeDesktopHandoff,
  createDesktopHandoff,
} from "../src/server/desktop-auth.ts";
import {
  isPublicAddress,
  postJsonSafely,
  validateOutboundUrl,
} from "../src/server/outbound-http.ts";
import { validateServerConfig } from "../src/server/config.ts";
import { postWebhookJson } from "../src/server/webhook.ts";

const code = await createDesktopHandoff("user-1", "workspace-1");
const handoff = await consumeDesktopHandoff(code);
assert(handoff);
assert.deepEqual({
  userId: handoff.userId,
  workspaceId: handoff.workspaceId,
}, {
  userId: "user-1",
  workspaceId: "workspace-1",
});
assert.equal(typeof handoff.expiresAt, "number");
assert.equal(await consumeDesktopHandoff(code), null, "handoff codes must be single-use");

const expiringCode = await createDesktopHandoff("user-2", "workspace-2");
clearExpiredDesktopHandoffs(Number.POSITIVE_INFINITY);
assert.equal(await consumeDesktopHandoff(expiringCode), null, "expired handoffs must be rejected");

assert.equal(isPublicAddress("127.0.0.1"), false);
assert.equal(isPublicAddress("169.254.169.254"), false);
assert.equal(isPublicAddress("10.2.3.4"), false);
assert.equal(isPublicAddress("::1"), false);
assert.equal(isPublicAddress("8.8.8.8"), true);

const previousPrivateSetting = process.env.ALLOW_PRIVATE_WEBHOOKS;
delete process.env.ALLOW_PRIVATE_WEBHOOKS;
await assert.rejects(
  validateOutboundUrl("http://127.0.0.1/internal"),
  /private or reserved/,
);

process.env.ALLOW_PRIVATE_WEBHOOKS = "1";
const received = [];
const server = http.createServer((request, response) => {
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    received.push(JSON.parse(body));
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ received: JSON.parse(body) }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");
const outboundResponse = await postJsonSafely(
  `http://127.0.0.1:${address.port}/hook`,
  JSON.stringify({ ok: true }),
);
assert.equal(outboundResponse.ok, true);
assert.match(outboundResponse.body, /"ok":true/);
const hook = `http://127.0.0.1:${address.port}/hook`;
const sensitive = {
  targetUrl: "https://private:canary@shop.example:8443/canary?token=canary#canary",
  environment: "staging", suiteName: "Bearer canary", suiteId: "suite",
  message: "private canary error", trace: { raw: "canary" },
};
await postWebhookJson(hook, { ...sensitive, event: "run.completed", runId: "first", status: "failed" });
await postWebhookJson(hook, {
  ...sensitive, event: "suite.run.started", runs: [{ id: "first", flowId: "flow", parameters: "canary" }],
});
await postWebhookJson(hook, { ...sensitive, event: "suite.run.dispatch_failed" });
assert.equal(received.length, 4);
assert(!JSON.stringify(received).includes("canary"));
assert.equal(received[1].targetUrl, "https://shop.example:8443");
assert.equal(received[1].status, "failed");
assert.equal(received[2].environment, "staging");
assert.deepEqual(received[2].runs, [{ id: "first", flowId: "flow" }]);
assert.equal(received[3].suiteName, "[REDACTED]");
await new Promise((resolve, reject) =>
  server.close((error) => (error ? reject(error) : resolve())),
);

if (previousPrivateSetting === undefined) delete process.env.ALLOW_PRIVATE_WEBHOOKS;
else process.env.ALLOW_PRIVATE_WEBHOOKS = previousPrivateSetting;

const previousNodeEnvironment = process.env.NODE_ENV;
const previousAuthSecret = process.env.AUTH_SECRET;
const previousEnvironmentSecret = process.env.ENVIRONMENT_SECRET_KEY;
const previousDatabaseUrl = process.env.DATABASE_URL;
process.env.NODE_ENV = "production";
delete process.env.AUTH_SECRET;
delete process.env.ENVIRONMENT_SECRET_KEY;
delete process.env.DATABASE_URL;
assert.throws(validateServerConfig, /Invalid production configuration/);

if (previousNodeEnvironment === undefined) delete process.env.NODE_ENV;
else process.env.NODE_ENV = previousNodeEnvironment;
if (previousAuthSecret === undefined) delete process.env.AUTH_SECRET;
else process.env.AUTH_SECRET = previousAuthSecret;
if (previousEnvironmentSecret === undefined) delete process.env.ENVIRONMENT_SECRET_KEY;
else process.env.ENVIRONMENT_SECRET_KEY = previousEnvironmentSecret;
if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
else process.env.DATABASE_URL = previousDatabaseUrl;

const { app } = await import("../src/server/app.ts");
const malformedResponse = await app.request("/api/auth/signup", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: "{",
});
assert.equal(malformedResponse.status, 400);
assert.deepEqual(await malformedResponse.json(), {
  error: "Request body must contain valid JSON.",
});

console.log("Security regression checks passed.");
