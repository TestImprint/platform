// private-connector.mjs - Integration test for private connector control plane.
//
// Prereq: API server + Vite fixture must be running.
// Run: `node test/private-connector.mjs`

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

function connectorFetch(connectorToken) {
  return (url, init = {}) =>
    fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${connectorToken}`,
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
    email: "private-connector@testimprint.test",
    password: "testpass123",
    workspace: "private-connector",
  });
  const authed = authFetch(token);

  let flowId = null;
  let locationId = null;

  try {
    console.log(c.y("→ Creating flow"));
    const flowRes = await authed(`${API}/api/flows`, {
      method: "POST",
      body: JSON.stringify({
        name: `private-connector-flow-${Date.now()}`,
        source: "test",
        steps: [makeStep("navigate", "body", FIXTURE)],
      }),
    });
    assert("POST /api/flows → 201", flowRes.status === 201);
    const flow = await flowRes.json();
    flowId = flow.id;

    console.log(c.y("→ Creating private location"));
    const locRes = await authed(`${API}/api/locations`, {
      method: "POST",
      body: JSON.stringify({ name: "QA VPN Connector" }),
    });
    assert("POST /api/locations → 201", locRes.status === 201);
    const locBody = await locRes.json();
    locationId = locBody.location.id;
    const enrollmentToken = locBody.enrollmentToken;
    assert("location returns enrollment token", typeof enrollmentToken === "string" && enrollmentToken.length > 10);

    console.log(c.y("→ Creating private run"));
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

    await wait(500);
    const runBeforeRes = await authed(`${API}/api/runs/${runId}`);
    const runBefore = await runBeforeRes.json();
    assert("private run stays pending before connector claim", runBefore.status === "pending");
    assert("private run executionMode=private", runBefore.executionMode === "private");

    console.log(c.y("→ Enrolling connector"));
    const enrollRes = await fetch(`${API}/api/connectors/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        locationId,
        enrollmentToken,
        connectorName: "local-agent-1",
      }),
    });
    assert("POST /api/connectors/enroll → 200", enrollRes.status === 200);
    const enroll = await enrollRes.json();
    const connectorToken = enroll.connectorToken;
    assert("connector token issued", typeof connectorToken === "string" && connectorToken.length > 10);
    const connector = connectorFetch(connectorToken);

    const hbRes = await connector(`${API}/api/connectors/heartbeat`, {
      method: "POST",
      body: JSON.stringify({ connectorName: "local-agent-1" }),
    });
    assert("POST /api/connectors/heartbeat → 200", hbRes.status === 200);

    console.log(c.y("→ Claiming and completing job"));
    const claimRes = await connector(`${API}/api/connectors/jobs/claim`, {
      method: "POST",
      body: "{}",
    });
    assert("POST /api/connectors/jobs/claim → 200", claimRes.status === 200);
    const claimBody = await claimRes.json();
    const job = claimBody.job;
    assert("connector claimed queued job", !!job && job.runId === runId);
    assert("claimed job includes steps", Array.isArray(job?.steps) && job.steps.length >= 1);

    const completeRes = await connector(`${API}/api/connectors/jobs/${runId}/complete`, {
      method: "POST",
      body: JSON.stringify({
        status: "passed",
        duration: 321,
        stepResults: [
          {
            stepIndex: 0,
            stepId: job.steps[0].id,
            action: "navigate",
            selector: "body",
            status: "passed",
            duration: 111,
          },
        ],
      }),
    });
    assert("POST /api/connectors/jobs/:runId/complete → 200", completeRes.status === 200);

    const runAfterRes = await authed(`${API}/api/runs/${runId}`);
    const runAfter = await runAfterRes.json();
    assert("private run reaches passed", runAfter.status === "passed");
    assert("step results persisted", Array.isArray(runAfter.stepResults) && runAfter.stepResults.length === 1);
  } finally {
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
