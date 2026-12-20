import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import YAML from "yaml";
import { PERMISSION_CATALOG } from "../src/lib/permissions.ts";
import { TestImprintClient, TestImprintError } from "../packages/sdk/src/index.ts";
const spec = YAML.parse(await readFile("docs/openapi.yaml", "utf8")), operations = new Set();
const refs = [];
function walk(value) { if (!value || typeof value !== "object") return; if (value.$ref?.startsWith("#/")) refs.push(value.$ref); for (const child of Object.values(value)) walk(child); }
walk(spec);
for (const ref of refs) { let node = spec; for (const segment of ref.slice(2).split("/")) node = node?.[segment.replaceAll("~1", "/").replaceAll("~0", "~")]; assert(node, `Unresolved ${ref}`); }
for (const [path, methods] of Object.entries(spec.paths)) for (const [method, operation] of Object.entries(methods)) if (["get", "post", "patch", "put", "delete", "head"].includes(method)) { assert(!operations.has(operation.operationId), `Duplicate ${operation.operationId}`); operations.add(operation.operationId); for (const match of path.matchAll(/\{([^}]+)\}/g)) assert([...(methods.parameters || []), ...(operation.parameters || [])].some((param) => param.in === "path" && param.name === match[1] && param.required), `${method} ${path} missing ${match[1]}`); }
assert(spec.components.schemas.AutomationTargetId.enum.includes("appium-ts")); assert(spec.components.schemas.JUnitImportPayload.properties.framework.enum.includes("appium")); assert(!spec.components.schemas.RunListItem.properties.browserCloudTarget);
const calls = [];
const client = new TestImprintClient({ apiUrl: "https://qa.example.test", apiKey: "qvk_fixture_only", fetch: async (url, init) => { const parsed = new URL(url); assert.equal(parsed.origin, "https://qa.example.test"); assert.equal(new Headers(init.headers).get("Authorization"), "Bearer qvk_fixture_only"); calls.push({ method: init.method, path: parsed.pathname, query: parsed.searchParams, body: init.body ? JSON.parse(init.body) : undefined }); if (parsed.pathname.endsWith("/artifacts/video_url")) return new Response(new Uint8Array([0, 1, 255, 42]), { headers: { "Content-Type": "video/mp4" } }); if (parsed.pathname.endsWith("/mutations/pest-reporter")) return new Response("<?php // fixture reporter", { headers: { "Content-Type": "text/plain" } }); return Response.json({ fixture: true }); } });
assert.deepEqual(Object.keys(spec.components.schemas.PermissionOverrides.properties), PERMISSION_CATALOG.map(item => item.key));
await client.workspaces.invite("a/b", "member@example.test", "viewer");
assert.deepEqual(calls.at(-1).body, { email: "member@example.test", role: "viewer" });
const ownerClient = new TestImprintClient({
  apiUrl: "https://qa.example.test",
  fetch: async (url, init) => {
    calls.push({ method: init.method, path: new URL(url).pathname, body: init.body });
    return Response.json({ token: init.method === "GET" ? "current" : "replacement" });
  },
});
for (const [action, method, expected] of [["link", "GET", "current"], ["regenerate", "POST", "replacement"]]) {
  const operation = spec.paths[`/api/workspaces/{id}/invitations/{invitationId}/${action}`][method.toLowerCase()];
  assert.deepEqual(operation.security, [{ cookieAuth: [] }]);
  assert.equal(operation.responses["200"].$ref, "#/components/responses/WorkspaceInvitationLink");
  const result = action === "link"
    ? await ownerClient.workspaces.getInvitationLink("a/b", "inv?#")
    : await ownerClient.workspaces.regenerateInvitationLink("a/b", "inv?#");
  assert.equal(result.token, expected);
  assert.deepEqual(calls.at(-1), { method, path: `/api/workspaces/a%2Fb/invitations/inv%3F%23/${action}`, body: undefined });
}
const memberUpdate = { role: "viewer", permissionOverrides: { "runs:execute": true } };
await client.workspaces.updateMember("a/b", "member?", memberUpdate);
assert.equal(calls.at(-1).method, "PATCH");
assert.equal(calls.at(-1).path, "/api/workspaces/a%2Fb/members/member%3F");
assert.deepEqual(calls.at(-1).body, memberUpdate);
await client.platform.health(); assert.equal(calls.at(-1).path, "/api/platform-workbench/health");
await client.platform.search("checkout & eu"); assert.equal(calls.at(-1).query.get("q"), "checkout & eu");
await client.platform.recover("device-leases"); assert.deepEqual(calls.at(-1).body, { action: "device-leases" });
await client.platformOps.capabilities(); assert.equal(calls.at(-1).path, "/api/platform-ops/capabilities");
await client.platformOps.replayDelivery("delivery/with?query"); assert.equal(calls.at(-1).path, "/api/platform-ops/outbox/delivery%2Fwith%3Fquery/replay");
await client.platformOps.exportGit("project", 7, false); assert.deepEqual(calls.at(-1).body, { version: 7, push: false });
await client.platformOps.maintenance("journey", 30, "Planned deploy"); assert.deepEqual(calls.at(-1).body, { minutes: 30, reason: "Planned deploy" });
await client.dataStreams.createConnection({ name: "Warehouse", config: { driver: "postgres", url: "postgres://fixture:only@example.test/db", tls: true } }); assert.equal(calls.at(-1).path, "/api/data-streams/connections");
await client.dataStreams.startJob("check"); assert.deepEqual(calls.at(-1).body, { checkId: "check" });
await client.qualityLab.startJob({ name: "Fixture mutations", kind: "mutation-fixture", input: { fixture: "clamp", tests: [{ input: [-1, 0, 10], expected: 0 }], minimumScore: 80 } }); assert.equal(calls.at(-1).body.kind, "mutation-fixture");
assert.match(await client.qualityLab.pestMutationReporter(), /^<\?php/);
await client.browserCloud.createProvider({ name: "Fixture BrowserStack", credentials: { username: "fixture", accessKey: "fixture-only" } }); assert.equal(calls.at(-1).path, "/api/browser-cloud/providers");
await client.browserCloud.updateTarget("target", { version: 4, name: "Windows Chrome", providerId: "provider", config: { browser: "chrome", os: "Windows", osVersion: "11", browserVersion: "latest", local: false, video: false, console: false, networkLogs: false } }); assert.equal(calls.at(-1).method, "PATCH"); assert.equal(calls.at(-1).body.version, 4);
await client.browserCloud.disconnectLocal("provider", "local/identifier"); assert.equal(calls.at(-1).path, "/api/browser-cloud/providers/provider/local/local%2Fidentifier/disconnect");
assert.deepEqual(await client.browserCloud.artifact("run", "video_url"), new Uint8Array([0, 1, 255, 42]));
const denied = new TestImprintClient({ apiUrl: "https://qa.example.test", fetch: async () => Response.json({ error: "Remote artifacts withheld after sensitive input." }, { status: 403 }) }); await assert.rejects(denied.browserCloud.artifact("run", "video_url"), (error) => error instanceof TestImprintError && error.status === 403 && /withheld/.test(error.message));
console.log(`Platform SDK/OpenAPI passed: ${operations.size} unique operations, resolved references, path parameters, typed resource boundaries, scoped URLs, request payloads and authenticated binary/text evidence.`);
