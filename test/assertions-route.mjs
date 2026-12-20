// test/assertions-route.mjs
// Run: node test/assertions-route.mjs
// Prereq: API server running on :3001
import assert from "node:assert/strict";

const API = "http://localhost:3001";

async function signInOrUp(creds) {
  let res = await fetch(`${API}/api/auth/signin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(creds),
  });
  if (res.status === 401) {
    res = await fetch(`${API}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(creds),
    });
  }
  if (!res.ok) throw new Error(`auth failed: ${res.status}`);
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  return cookie;
}

async function main() {
  const cookie = await signInOrUp({
    email: `assertions-test-${Date.now()}@example.com`,
    password: "password123",
  });

  const bad = await fetch(`${API}/api/flows/suggest-assertions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({}),
  });
  assert.equal(bad.status, 400, "missing fields should 400");
  console.log("✓ rejects missing fields");

  const noAuth = await fetch(`${API}/api/flows/suggest-assertions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ steps: [], snapshots: {} }),
  });
  assert.equal(noAuth.status, 401, "no auth should 401");
  console.log("✓ rejects unauthenticated");

  const empty = await fetch(`${API}/api/flows/suggest-assertions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ steps: [], snapshots: {} }),
  });
  assert.equal(empty.status, 200, "empty flow → 200");
  const body = await empty.json();
  assert.ok(Array.isArray(body.assertions), "response has assertions array");
  console.log("✓ empty flow returns shape");

  console.log("all tests passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
