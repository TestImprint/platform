// flow-patch.mjs - Integration test for PATCH /api/flows/:id.
//
// Exercises the rename + steps-replace contract used by the dashboard step
// editor. Covers happy path, validation, cross-user isolation, and ensures
// stepCount is recomputed server-side.
//
// Prereq: API server must be running on :3001 (`npm run dev`).
// Run: `node test/flow-patch.mjs`

const API = "http://localhost:3001";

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

// ─── Auth helpers ───────────────────────────────────────────────────────────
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

// ─── Fixtures ───────────────────────────────────────────────────────────────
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

// ─── Main ───────────────────────────────────────────────────────────────────
async function main() {
  console.log(c.y("→ Checking API server"));
  try {
    await fetch(`${API}/api/auth/signin`, { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
  } catch (e) {
    console.error(c.r(`API unreachable at ${API}: ${e.message}`));
    console.error(c.d("Start the dev server with `npm run dev` and retry."));
    process.exit(2);
  }

  console.log(c.y("→ Establishing primary + secondary users"));
  const primaryToken = await signInOrUp({
    email: "flow-patch@testimprint.test",
    password: "testpass123",
    workspace: "flow-patch",
  });
  const secondaryToken = await signInOrUp({
    email: "flow-patch-other@testimprint.test",
    password: "testpass123",
    workspace: "flow-patch-other",
  });
  const primary = authFetch(primaryToken);
  const secondary = authFetch(secondaryToken);

  // ─── Seed a flow owned by the primary user ────────────────────────────────
  console.log(c.y("→ Creating flow"));
  const initialSteps = [
    makeStep("navigate", "body", "https://example.com"),
    makeStep("click", "#login"),
    makeStep("input", "#email", "alice@test.com"),
  ];
  const createRes = await primary(`${API}/api/flows`, {
    method: "POST",
    body: JSON.stringify({
      name: "flow-patch-test",
      steps: initialSteps,
      source: "test",
    }),
  });
  assert("POST /api/flows → 201", createRes.status === 201);
  const { id: flowId } = await createRes.json();

  let flowId_for_cleanup = flowId;
  let publishedFlowId_for_cleanup = null;
  let badPublishFlowId_for_cleanup = null;
  let suiteId_for_cleanup = null;
  let secondarySuiteId_for_cleanup = null;

  try {
    // ─── Recorder publish contract: bearer token + suite attachment ─────────
    {
      console.log(c.y("→ Exercising recorder publish contract"));
      const suiteRes = await primary(`${API}/api/suites`, {
        method: "POST",
        body: JSON.stringify({
          name: `recorder-publish-suite-${Date.now()}`,
          description: "publish contract test",
        }),
      });
      assert("POST /api/suites → 201", suiteRes.status === 201);
      const suite = await suiteRes.json();
      suiteId_for_cleanup = suite.id;

      const tokenRes = await primary(`${API}/api/auth/token`);
      assert("GET /api/auth/token → 200", tokenRes.status === 200);
      const { token } = await tokenRes.json();

      const publishSteps = [
        makeStep("navigate", "body", "https://example.test"),
        makeStep("click", "[data-testid='start']"),
      ];
      const publishRes = await fetch(`${API}/api/flows`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: "recorder-publish-test",
          source: "web",
          steps: publishSteps,
          suiteId: suite.id,
        }),
      });
      const publishBody = await publishRes.json();
      publishedFlowId_for_cleanup = publishBody.id;
      assert("recorder publish with bearer token → 201", publishRes.status === 201);

      const suiteAfter = await (await primary(`${API}/api/suites/${suite.id}`)).json();
      const isAttached = suiteAfter.suiteFlows.some((sf) => sf.flow.id === publishBody.id);
      assert("recorder publish attaches flow to suite", isAttached);

      const secondarySuiteRes = await secondary(`${API}/api/suites`, {
        method: "POST",
        body: JSON.stringify({
          name: `foreign-suite-${Date.now()}`,
          description: "must not accept cross-user publish",
        }),
      });
      assert("secondary POST /api/suites → 201", secondarySuiteRes.status === 201);
      const secondarySuite = await secondarySuiteRes.json();
      secondarySuiteId_for_cleanup = secondarySuite.id;

      const badPublishRes = await fetch(`${API}/api/flows`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: "foreign-suite-publish-should-fail",
          source: "web",
          steps: publishSteps,
          suiteId: secondarySuite.id,
        }),
      });
      const badPublishBody = await badPublishRes.json().catch(() => ({}));
      badPublishFlowId_for_cleanup = badPublishBody.id || null;
      assert("recorder publish rejects foreign suiteId → 404", badPublishRes.status === 404);

      const flowsAfterBadPublish = await (await primary(`${API}/api/flows`)).json();
      assert(
        "rejected suite publish did not create an orphan flow",
        !flowsAfterBadPublish.some((f) => f.name === "foreign-suite-publish-should-fail"),
      );
    }

    // ─── Happy path: rename only ──────────────────────────────────────────────
    {
      const res = await primary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "flow-patch-renamed" }),
      });
      const body = await res.json();
      assert("PATCH name-only → 200",     res.status === 200);
      assert("PATCH name-only reflects",  body.name === "flow-patch-renamed");
    }

    // ─── Happy path: replace steps (reorder + mutate + add + delete) ──────────
    {
      const editedSteps = [
        { ...initialSteps[2], value: "bob@test.com" },  // edit value
        { ...initialSteps[1] },                          // reordered
        makeStep("keypress", "#email", "Enter"),        // added
      ];
      const res = await primary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: JSON.stringify({ steps: editedSteps }),
      });
      const body = await res.json();
      assert("PATCH steps-only → 200",       res.status === 200);
      assert("PATCH steps-only stepCount=3", body.stepCount === 3, `got ${body.stepCount}`);

      // Verify persistence via GET
      const getRes = await primary(`${API}/api/flows/${flowId}`);
      const flow = await getRes.json();
      const persisted = JSON.parse(flow.steps);
      assert("persisted length",   persisted.length === 3);
      assert("persisted order",    persisted[0].action === "input" && persisted[1].action === "click" && persisted[2].action === "keypress");
      assert("edited value saved", persisted[0].value === "bob@test.com");
      assert("stepCount column",   flow.stepCount === 3, `got ${flow.stepCount}`);
    }

    // ─── Happy path: combined name + steps ────────────────────────────────────
    {
      const steps = [makeStep("navigate", "body", "https://other.com")];
      const res = await primary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "combined-rename", steps }),
      });
      const body = await res.json();
      assert("PATCH name+steps → 200",      res.status === 200);
      assert("PATCH name+steps name saved", body.name === "combined-rename");
      assert("PATCH name+steps count=1",    body.stepCount === 1);
    }

    // ─── Validation: empty body ───────────────────────────────────────────────
    {
      const res = await primary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: "{}",
      });
      assert("PATCH empty body → 400", res.status === 400);
    }

    // ─── Validation: bad name (too long) ──────────────────────────────────────
    {
      const res = await primary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "x".repeat(201) }),
      });
      assert("PATCH name > 200 chars → 400", res.status === 400);
    }

    // ─── Validation: name empty string ────────────────────────────────────────
    {
      const res = await primary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "   " }),
      });
      assert("PATCH blank name → 400", res.status === 400);
    }

    // ─── Validation: steps not an array ───────────────────────────────────────
    {
      const res = await primary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: JSON.stringify({ steps: "not-an-array" }),
      });
      assert("PATCH steps non-array → 400", res.status === 400);
    }

    // ─── Validation: step missing action ──────────────────────────────────────
    {
      const res = await primary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: JSON.stringify({ steps: [{ id: "x", selector: "y" }] }),
      });
      const body = await res.json().catch(() => ({}));
      assert("PATCH invalid step → 400",         res.status === 400);
      assert("PATCH invalid step index in msg",  /index 0/.test(body.error || ""), body.error || "");
    }

    // ─── Atomicity: invalid step does not mutate stored flow ──────────────────
    {
      const before = await (await primary(`${API}/api/flows/${flowId}`)).json();
      await primary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "should-not-persist", steps: [{ no: "action" }] }),
      });
      const after = await (await primary(`${API}/api/flows/${flowId}`)).json();
      assert("atomic: name not mutated on invalid steps",  before.name === after.name);
      assert("atomic: steps not mutated on invalid steps", before.steps === after.steps);
    }

    // ─── Empty steps array is valid (clears all steps) ────────────────────────
    {
      const res = await primary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: JSON.stringify({ steps: [] }),
      });
      const body = await res.json();
      assert("PATCH steps:[] → 200",          res.status === 200);
      assert("PATCH steps:[] stepCount=0",    body.stepCount === 0);
    }

    // ─── Authorization: other user cannot PATCH this flow ─────────────────────
    {
      const res = await secondary(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "hijacked" }),
      });
      assert("PATCH by other user → 404", res.status === 404);

      const after = await (await primary(`${API}/api/flows/${flowId}`)).json();
      assert("other-user PATCH did not mutate", after.name !== "hijacked");
    }

    // ─── Unauthenticated PATCH rejected ───────────────────────────────────────
    {
      const res = await fetch(`${API}/api/flows/${flowId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "anon" }),
      });
      assert("PATCH without session → 401", res.status === 401);
    }

    // ─── Non-existent id returns 404, not 500 ─────────────────────────────────
    {
      const res = await primary(`${API}/api/flows/does-not-exist`, {
        method: "PATCH",
        body: JSON.stringify({ name: "ghost" }),
      });
      assert("PATCH unknown id → 404", res.status === 404);
    }
  } finally {
    // ─── Cleanup ──────────────────────────────────────────────────────────────
    if (badPublishFlowId_for_cleanup) {
      await primary(`${API}/api/flows/${badPublishFlowId_for_cleanup}`, { method: "DELETE" }).catch(() => {});
    }
    if (publishedFlowId_for_cleanup) {
      await primary(`${API}/api/flows/${publishedFlowId_for_cleanup}`, { method: "DELETE" }).catch(() => {});
    }
    if (suiteId_for_cleanup) {
      await primary(`${API}/api/suites/${suiteId_for_cleanup}`, { method: "DELETE" }).catch(() => {});
    }
    if (secondarySuiteId_for_cleanup) {
      await secondary(`${API}/api/suites/${secondarySuiteId_for_cleanup}`, { method: "DELETE" }).catch(() => {});
    }
    await primary(`${API}/api/flows/${flowId_for_cleanup}`, { method: "DELETE" }).catch(() => {});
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
