// Run after npm run build. No HTTP server or credentials are needed. Every
// request is intercepted, with static assets served from the chosen dist/ tree.
import assert from "node:assert/strict";
import { resolve, join } from "node:path";
import { expect } from "playwright/test";

const dist = resolve("dist");
const origin = "https://dialog.test";
const endpoint = "/api/test-cases/generate";
const prompt = "Visit example.com and make sure the text is readable on the page";
const draft = {
  title: "Page copy remains legible", description: null, tags: ["accessibility"], priority: "medium",
  suggestedFlowId: null, steps: [{ instruction: "Open example.com", expectedResult: "The heading is readable." }],
};
const generated = { testCases: [draft], notes: "Based on the prompt.", candidateFlowCount: 0 };
const workspace = { id: "qa", name: "QA", slug: "qa", role: "owner", permissions: ["read", "cases:write"] };
const api = {
  "/api/auth/me": { id: "operator", name: "QA Operator", workspace: "QA", email: "qa@example.test", activeWorkspace: workspace, compactMode: false },
  "/api/workspaces": [workspace],
  "/api/healing": [],
  "/api/navbar/activity": { running: 0, queued: 0, runs: [], notifications: [] },
  "/api/test-cases": [],
  "/api/test-cases/coverage": { total: 0, passing: 0 },
  "/api/case-library": { cases: [], folders: [], members: [], views: [], fields: [], shared: [] },
};
export async function checkGenerationDialog({ browser }) {
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
  try {
    page.setDefaultTimeout(6000);
    const errors = [];
    const writes = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.clock.install();
    const pending = [];
    await page.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname;
      if (path === "/dashboard/test-cases" || path === "/index.html")
        return route.fulfill({ path: join(dist, "index.html"), contentType: "text/html" });
      if (/^\/(assets|brand)\/[\w./-]+$/.test(path) || path === "/favicon.svg")
        return route.fulfill({ path: join(dist, path) });
      if (path === endpoint || path === endpoint + "/refine") {
        pending.push(route);
        return;
      }
      if (req.method() !== "GET") writes.push([req.method(), path]);
      if (path === "/api/projects") return route.fulfill({ json: { projects: [], unassigned: { tests: 0, suites: 0, testCases: 0, releases: 0, requirements: 0 } } });
      if (path in api) return route.fulfill({ json: api[path] });
      console.log("Unmocked path", path);
      return route.fulfill({ status: 404, json: { error: "No fixture" } });
    });
    await page.goto(origin + "/dashboard/test-cases");
    const open = page.getByRole("button", { name: /Generate with AI/ });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Generate test cases with AI" });
    const button = name => dialog.getByRole("button", { name, exact: typeof name === "string" });
    const field = dialog.getByLabel("What should we test?");
    const generate = button("Generate");
    await field.fill(prompt);
    async function start(action, path = endpoint) {
      await action.click();
      await expect.poll(() => pending.length).toBe(1);
      const route = pending.shift();
      const req = route.request();
      assert.equal(req.method(), "POST");
      assert.equal(req.url(), origin + path);
      if (path === endpoint) assert.deepEqual(req.postDataJSON(), { mode: "from-prompt", prompt });
      return route;
    }
    const cancel = button("Cancel");
    const timer = dialog.getByRole("timer");
    const alert = dialog.getByRole("alert");
    const title = dialog.getByLabel("Test case title");
    const save = button("Save 1 test case");
    async function abortCheck(route, stop) {
      const failed = page.waitForEvent("requestfailed", req => req === route.request());
      await stop();
      const req = await failed;
      assert.match(req.failure().errorText, /ABORTED/);
      await expect(cancel).toBeHidden();
      await expect(timer).toBeHidden();
    }
    async function retryReady() {
      await expect(field).toHaveValue(prompt);
      await expect(generate).toBeEnabled();
      await expect(title).toBeHidden();
    }

    // A real slow request should remain cancellable through the 87-second
    // interval observed on the CPU model. The clock is entirely virtual.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const first = await start(generate);
    await expect(dialog.getByRole("status")).toContainText(/Generating test cases/);
    await expect(timer).toBeVisible();
    const joke = dialog.getByRole("note", { name: "QA joke" });
    await expect(joke).toHaveAttribute("aria-live", "off");
    await expect(joke).toHaveText(/\S/);
    const initial = await joke.innerText();
    await page.clock.fastForward(8_000);
    await expect(joke).not.toHaveText(initial);
    await button("Pause jokes").click();
    const paused = await joke.innerText();
    await page.clock.fastForward(16_000);
    await expect(joke).toHaveText(paused);
    await expect(timer).toHaveText(/0:2[4-6]/);
    await button("Resume jokes").click();
    await page.clock.fastForward(8_000);
    await expect(joke).not.toHaveText(paused);
    await page.clock.fastForward(55_000);
    await expect(timer).toHaveText(/1:2[7-9]/);
    await abortCheck(first, () => cancel.click());
    await expect(joke).toBeHidden();
    await retryReady();

    // The old timer must not cancel a new request at its original deadline.
    // A server that never responds should still be interrupted by the client.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const stalled = await start(generate);
    await expect(button("Resume jokes")).toBeVisible();
    const still = await joke.innerText();
    await page.clock.fastForward(45_000);
    await expect(joke).toHaveText(still);
    await expect(timer).toHaveText(/0:4[5-7]/);
    await expect(cancel).toBeEnabled();
    await abortCheck(stalled, () => page.clock.fastForward(86_000));
    await expect(alert).toContainText(/timed out/i);
    await expect(joke).toBeHidden();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await retryReady();

    // A proxy timeout can arrive without a JSON body.
    const gateway = await start(generate);
    await gateway.fulfill({ status: 504, contentType: "text/html", body: "<h1>Gateway timeout</h1>" });
    await expect(alert).toContainText(/timed out/i);
    await retryReady();

    const incomplete = await start(generate);
    await incomplete.fulfill({ json: { testCases: [] } });
    await expect(alert).toContainText(/incomplete/i);
    await retryReady();

    const retry = await start(generate);
    await retry.fulfill({ json: generated });
    await expect(title).toHaveValue(draft.title);
    await expect(joke).toBeHidden();
    await expect(dialog.getByLabel("Step 1 expected result")).toHaveValue(draft.steps[0].expectedResult);
    await expect(save).toBeEnabled();
    await expect(alert).toBeHidden();

    // Edits and refinement instructions survive cancellation. Retrying the
    // refinement applies exactly the newly returned case.
    const edit = "Edited title";
    const nudge = "Cover text zoom";
    await title.fill(edit);
    await button(/Refine with AI/).click();
    const instruction = dialog.getByLabel("Refine nudge");
    await instruction.fill(nudge);
    const refine = button("Refine");
    const refining = await start(refine, endpoint + "/refine");
    await expect(dialog.getByRole("status")).toContainText(/Refining test case/);
    await expect(button("Pause jokes")).toBeVisible();
    await expect(save).toBeDisabled();
    await abortCheck(refining, () => cancel.click());
    await expect(title).toHaveValue(edit);
    await expect(instruction).toHaveValue(nudge);
    await expect(refine).toBeEnabled();
    const failedRefine = await start(refine, endpoint + "/refine");
    await failedRefine.fulfill({ status: 504, json: { error: "Generation timed out" } });
    await expect(alert).toContainText(/timed out/i);
    await expect(title).toHaveValue(edit);
    await expect(instruction).toHaveValue(nudge);
    const again = await start(refine, endpoint + "/refine");
    assert.equal(again.request().postDataJSON().current.title, edit);
    assert.equal(again.request().postDataJSON().nudge, nudge);
    const revised = { ...draft, title: "Copy remains legible at 200% zoom" };
    await again.fulfill({ json: { testCase: revised } });
    await expect(title).toHaveValue(revised.title);
    await expect(save).toBeEnabled();

    await button("Regenerate").click();
    const leaving = await start(generate);
    await abortCheck(leaving, () => button("Close").click());
    await expect(dialog).toBeHidden();
    await open.click();
    await expect(field).toHaveValue("");
    await expect(title).toBeHidden();
    assert.deepEqual(pending, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    console.log("Offline generation UI passed (joke rotation, pause, reduced motion, 87s timer, cancel, stale timer guard, client and proxy timeout, invalid draft, retry, editable draft, refine, close, no case writes).");
  } finally {
    await page.close();
  }
}
