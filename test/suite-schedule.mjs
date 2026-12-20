// suite-schedule.mjs - Integration test for suite schedules + webhook alerts.
//
// Prereq: API server must be running on :3001 (`npm run dev`).
// Run: `node test/suite-schedule.mjs`

import { createServer } from "node:http";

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
    url: "about:blank",
    source: "test",
  };
}

async function main() {
  console.log(c.y("→ Checking API server"));
  try {
    await fetch(`${API}/api/auth/signin`, {
      method: "POST",
      body: "{}",
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error(c.r(`API unreachable at ${API}: ${e.message}`));
    console.error(c.d("Start the dev server with `npm run dev` and retry."));
    process.exit(2);
  }

  console.log(c.y("→ Starting local webhook receiver"));
  const events = [];
  const webhookServer = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      try {
        events.push(JSON.parse(body || "{}"));
      } catch {
        events.push({ raw: body });
      }
      res.statusCode = 204;
      res.end();
    });
  });
  await new Promise((resolve) => webhookServer.listen(0, "127.0.0.1", resolve));
  const webhookAddress = webhookServer.address();
  if (!webhookAddress || typeof webhookAddress === "string") {
    throw new Error("failed to start webhook receiver");
  }
  const webhookUrl = `http://127.0.0.1:${webhookAddress.port}/events`;

  let flowId = null;
  let suiteId = null;
  let scheduleId = null;
  let authed = null;

  try {
    console.log(c.y("→ Signing in test user"));
    const token = await signInOrUp({
      email: "suite-schedule@testimprint.test",
      password: "testpass123",
      workspace: "suite-schedule",
    });
    authed = authFetch(token);

    console.log(c.y("→ Creating flow + suite"));
    const flowRes = await authed(`${API}/api/flows`, {
      method: "POST",
      body: JSON.stringify({
        name: `suite-schedule-flow-${Date.now()}`,
        source: "test",
        steps: [makeStep("navigate", "body", FIXTURE)],
      }),
    });
    assert("POST /api/flows → 201", flowRes.status === 201);
    const flowBody = await flowRes.json();
    flowId = flowBody.id;

    const suiteRes = await authed(`${API}/api/suites`, {
      method: "POST",
      body: JSON.stringify({
        name: `suite-schedule-${Date.now()}`,
        description: "schedule integration test",
      }),
    });
    assert("POST /api/suites → 201", suiteRes.status === 201);
    const suiteBody = await suiteRes.json();
    suiteId = suiteBody.id;

    const addRes = await authed(`${API}/api/suites/${suiteId}/flows`, {
      method: "POST",
      body: JSON.stringify({ flowIds: [flowId] }),
    });
    assert("POST /api/suites/:id/flows → 201", addRes.status === 201);

    console.log(c.y("→ Creating due schedule"));
    const scheduleRes = await authed(`${API}/api/suites/${suiteId}/schedules`, {
      method: "POST",
      body: JSON.stringify({
        name: "hourly smoke",
        targetUrl: FIXTURE,
        intervalMinutes: 60,
        nextRunAt: new Date(Date.now() - 30_000).toISOString(),
        webhookUrl,
      }),
    });
    assert("POST /api/suites/:id/schedules → 201", scheduleRes.status === 201);
    const schedule = await scheduleRes.json();
    scheduleId = schedule.id;

    console.log(c.y("→ Waiting for scheduled run creation"));
    let scheduledRun = null;
    for (let i = 0; i < 40; i++) {
      const runsRes = await authed(`${API}/api/runs?suiteId=${suiteId}&limit=20`);
      if (runsRes.ok) {
        const runs = await runsRes.json();
        scheduledRun = runs.find(
          (run) =>
            run.suiteScheduleId === scheduleId &&
            run.triggerSource === "schedule",
        );
        if (scheduledRun) break;
      }
      await wait(500);
    }
    assert("scheduler created run for due schedule", !!scheduledRun);

    console.log(c.y("→ Waiting for start webhook"));
    let startEvent = null;
    for (let i = 0; i < 40; i++) {
      startEvent = events.find(
        (evt) => evt.event === "suite.run.started" && evt.scheduleId === scheduleId,
      );
      if (startEvent) break;
      await wait(250);
    }
    assert("webhook received suite.run.started event", !!startEvent);

    const pauseRes = await authed(`${API}/api/suites/${suiteId}/schedules/${scheduleId}`, {
      method: "PATCH",
      body: JSON.stringify({ active: false }),
    });
    assert("PATCH /api/suites/:id/schedules/:scheduleId → 200", pauseRes.status === 200);
    if (pauseRes.ok) {
      const paused = await pauseRes.json();
      assert("schedule can be paused", paused.active === false);
    }
  } finally {
    if (authed && scheduleId && suiteId) {
      await authed(`${API}/api/suites/${suiteId}/schedules/${scheduleId}`, {
        method: "DELETE",
      }).catch(() => {});
    }
    if (authed && suiteId) {
      await authed(`${API}/api/suites/${suiteId}`, { method: "DELETE" }).catch(() => {});
    }
    if (authed && flowId) {
      await authed(`${API}/api/flows/${flowId}`, { method: "DELETE" }).catch(() => {});
    }
    await new Promise((resolve) => webhookServer.close(resolve));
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
