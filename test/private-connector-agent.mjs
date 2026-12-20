// private-connector-agent.mjs - Integration test for connector daemon auto-execution.
//
// Prereq: API server + Vite fixture must be running.
// Run: `node test/private-connector-agent.mjs`

import { spawn } from "node:child_process";

const API = "http://localhost:3001";
const FIXTURE = "http://localhost:5173/recorder-fixture.html";

const c = {
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  d: (s) => `\x1b[2m${s}\x1b[0m`,
};

const results = [];
function assert(name, cond, detail = "") {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? c.g("✓") : c.r("✗")} ${name}${detail ? c.d(" - " + detail) : ""}`);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
  if (!res.ok) throw new Error(`auth failed: ${res.status} ${await res.text()}`);
  const setCookie = res.headers.get("set-cookie") || "";
  const m = setCookie.match(/session=([^;]+)/);
  if (!m) throw new Error("no session cookie");
  return m[1];
}

function authFetch(session) {
  return (url, init = {}) =>
    fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Cookie: `session=${session}`,
        ...(init.headers || {}),
      },
    });
}

function makeStep(action, selector, value) {
  return {
    id: `s-${Math.random().toString(36).slice(2)}`,
    action,
    selector,
    value: value ?? "",
    tag_name: "",
    text_content: "",
    timestamp: Date.now(),
    url: FIXTURE,
    source: "test",
  };
}

async function main() {
  console.log(c.y("→ Checking API and fixture"));
  try {
    await fetch(`${API}/api/auth/signin`, {
      method: "POST",
      body: "{}",
      headers: { "Content-Type": "application/json" },
    });
    const fixtureRes = await fetch(FIXTURE);
    if (!fixtureRes.ok) throw new Error(`fixture ${fixtureRes.status}`);
  } catch (e) {
    console.error(c.r(`Prerequisites unavailable: ${e.message}`));
    process.exit(2);
  }

  const token = await signInOrUp({
    email: "private-connector-agent@testimprint.test",
    password: "testpass123",
    workspace: "private-connector-agent",
  });
  const authed = authFetch(token);

  let flowId = null;
  let locationId = null;
  let agent = null;

  try {
    console.log(c.y("→ Creating flow and location"));
    const flowRes = await authed(`${API}/api/flows`, {
      method: "POST",
      body: JSON.stringify({
        name: `private-connector-agent-flow-${Date.now()}`,
        source: "test",
        steps: [
          makeStep("navigate", "body", FIXTURE),
          makeStep("assert", "h1", "TestImprint"),
        ],
      }),
    });
    assert("POST /api/flows → 201", flowRes.status === 201);
    const flow = await flowRes.json();
    flowId = flow.id;

    const locRes = await authed(`${API}/api/locations`, {
      method: "POST",
      body: JSON.stringify({ name: "Agent Runner Location" }),
    });
    assert("POST /api/locations → 201", locRes.status === 201);
    const locBody = await locRes.json();
    locationId = locBody.location.id;
    const enrollmentToken = locBody.enrollmentToken;

    console.log(c.y("→ Starting connector daemon"));
    agent = spawn("npx", ["tsx", "src/connector/agent.ts"], {
      shell: true,
      stdio: "pipe",
      env: {
        ...process.env,
        TESTIMPRINT_CONNECTOR_API_URL: API,
        TESTIMPRINT_CONNECTOR_LOCATION_ID: locationId,
        TESTIMPRINT_CONNECTOR_ENROLLMENT_TOKEN: enrollmentToken,
        TESTIMPRINT_CONNECTOR_NAME: "integration-agent",
      },
    });

    let daemonReady = false;
    const startedAt = Date.now();
    agent.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      if (text.includes("[connector-agent] online")) daemonReady = true;
    });
    while (!daemonReady && Date.now() - startedAt < 15_000) {
      await wait(200);
    }
    assert("connector daemon started", daemonReady);

    console.log(c.y("→ Creating private run and waiting for auto completion"));
    const runRes = await authed(`${API}/api/flows/${flowId}/run`, {
      method: "POST",
      body: JSON.stringify({
        targetUrl: FIXTURE,
        locationId,
      }),
    });
    assert("POST /api/flows/:id/run (private) → 201", runRes.status === 201);
    const runBody = await runRes.json();
    const runId = runBody.id;

    let finalRun = null;
    for (let i = 0; i < 80; i++) {
      const rr = await authed(`${API}/api/runs/${runId}`);
      if (rr.ok) {
        const body = await rr.json();
        if (body.status === "passed" || body.status === "failed" || body.status === "error") {
          finalRun = body;
          break;
        }
      }
      await wait(250);
    }

    assert("private run completed via daemon", !!finalRun);
    assert("private run status is passed", finalRun?.status === "passed", finalRun?.status || "");
    assert(
      "daemon persisted step results",
      Array.isArray(finalRun?.stepResults) && finalRun.stepResults.length >= 2,
      Array.isArray(finalRun?.stepResults) ? `count=${finalRun.stepResults.length}` : "",
    );
  } finally {
    if (agent && !agent.killed) {
      try { agent.kill("SIGTERM"); } catch {}
      await wait(300);
      if (!agent.killed) {
        try { agent.kill("SIGKILL"); } catch {}
      }
    }
    if (locationId) {
      await authed(`${API}/api/locations/${locationId}`, {
        method: "PATCH",
        body: JSON.stringify({ active: false }),
      }).catch(() => {});
    }
    if (flowId) {
      await authed(`${API}/api/flows/${flowId}`, { method: "DELETE" }).catch(() => {});
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(
    "\n" + "━".repeat(40) + "\n" +
      `${passed} passed, ${failed} failed, ${results.length} total`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(c.r("FATAL: " + err.stack));
  process.exit(2);
});
