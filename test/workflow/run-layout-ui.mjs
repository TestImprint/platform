import assert from "node:assert/strict";
import { expect } from "playwright/test";

const shape = [
  ["assert", "#title", 450, "exists"],
  ["click", "#express", 330],
  ["assert", "#total", 297, "text_equals", "$30.00"],
  ["click", "#order", 324],
  ["assert", "#receipt", 306, "exists"],
  ["click", "#reset", 310],
  ["assert", "#title", 270, "exists"],
  ["assert", "#total", 287, "exists"],
];
const page0 = `<!doctype html><style>body{font:18px sans-serif;margin:0;background:#f7f4ea;padding:40px}</style>
  <h1 id="title">Checkout</h1><button id="express">Express delivery</button><p id="total">$24.00</p>
  <button id="order">Place sample order</button><a id="reset">Reset</a><p id="receipt"></p>`;

// An eight-step run with real captures. The failed run stops at step 3, so the
// steps after it have neither a capture nor a duration.
async function fixtures({ prisma, workspace, owner, browser, runBase, freezeFlowDefinition, capturePageSnapshot, persistRunObservation }) {
  const steps = shape.map(([action, selector, , assertion_type, value], index) => ({
    id: "layout-" + index, action, selector, tag_name: "div", timestamp: index, source: "manual",
    url: "https://staging.example.test/cart", ...(assertion_type ? { assertion_type } : {}), ...(value ? { value } : {}),
  }));
  const flow = await prisma.flow.create({ data: {
    workspaceId: workspace.id, userId: owner.id, name: "Grove reset", steps: JSON.stringify(steps), stepCount: steps.length,
  } });
  const frozen = await freezeFlowDefinition(prisma, workspace.id, flow.id, owner.id);
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const source = await context.newPage();
  async function make(status, stopAt, captured) {
    await source.setContent(page0);
    const run = await prisma.run.create({ data: { ...runBase, ...frozen, flowId: flow.id, status, duration: 6200,
      ...(status === "running" ? { finishedAt: null, qualityFinalizedAt: null } : {}) } });
    for (const [index, step] of steps.entries()) {
      const result = index < stopAt ? "passed" : status === "failed" ? (index === stopAt ? "failed" : "skipped") : "pending";
      if (index < captured) for (const phase of ["before", "after"]) {
        if (phase === "after" && step.action === "click" && status !== "failed") await source.evaluate((selector) => {
          const set = (id, text) => { document.querySelector(id).textContent = text; };
          if (selector === "#express") set("#total", "$30.00");
          if (selector === "#order") set("#receipt", "Sample order placed");
          if (selector === "#reset") { set("#total", "$24.00"); set("#receipt", ""); }
        }, step.selector);
        const snapshot = await capturePageSnapshot(source, { phase, stepIndex: index, stepId: step.id, elapsedMs: index * 700 + (phase === "after" ? 300 : 0), secrets: [], selector: step.selector });
        await persistRunObservation(run.id, workspace.id, "layout-claim", { category: "dom-snapshot", mimeType: "application/json", fileName: `${index}-${phase}.json`, encoding: "utf8", stepIndex: index, stepId: step.id, data: JSON.stringify(snapshot), redacted: true }, [], (action) => prisma.$transaction(action));
      }
      if (result === "pending") continue;
      await prisma.stepResult.create({ data: { runId: run.id, stepIndex: index, stepId: step.id, action: step.action, selector: step.selector, status: result,
        duration: result === "skipped" ? 0 : result === "failed" ? 5000 : shape[index][2],
        ...(result === "failed" ? { errorMessage: "Element text did not match the expected text." } : {}) } });
    }
    return run;
  }
  const runs = { passed: await make("passed", 8, 8), failed: await make("failed", 2, 3), live: await make("running", 2, 2) };
  await context.close();
  return runs;
}

const checks = {
  async "one status line"({ open, page }) {
    const header = page.locator(".ed-run > header");
    const verdict = page.getByRole("region", { name: "Run verdict and attempt", exact: true });
    await open("passed");
    const line = await header.innerText();
    for (const fact of ["Passed", "8/8 steps", "6.2s", "Gate passed", "Attempt 1 of 1", "staging.example.test/cart"])
      assert.equal(line.split(fact).length, 2, `the header states "${fact}" once: ${line}`);
    await expect(verdict).toHaveCount(0);
    await expect(page.getByText(/8 recorded|checks passed/)).toHaveCount(0);
    await open("failed");
    await expect(verdict).toContainText("Release gate: failed");
    await expect(verdict).toContainText(/Attempt\s+1\s+of\s+1/);
    assert.doesNotMatch(await header.innerText(), /\bgate\b|attempt/i, "the gate section replaces those facts in the header");
  },
  async "one step list"({ open, page, explorer }) {
    await open("failed");
    const rows = explorer.getByRole("navigation", { name: "Test steps" }).locator(".rr-step");
    await expect(rows).toHaveCount(8);
    for (const text of ["03", "Total reads", "#total", "5.0s"]) await expect(rows.nth(2)).toContainText(text);
    await expect(rows.nth(5)).toContainText("Skipped");
    await expect(rows.nth(5)).not.toContainText("0ms");
    await expect(page.getByLabel("Step timeline", { exact: true })).toHaveCount(0);
  },
  async "timeline scrubber"({ open, page, heading }) {
    const segments = page.getByRole("region", { name: "Run timeline", exact: true }).getByRole("button");
    const widths = () => segments.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().width));
    await open("passed");
    await expect(segments).toHaveCount(8);
    const passed = await widths();
    assert(passed[0] > passed[6] * 1.2, `450ms is wider than 270ms: ${passed}`);
    await open("failed");
    const failed = await widths();
    assert(failed[2] > failed[0] * 3, `the 5s step dominates: ${failed}`);
    assert(failed.slice(3).every((width) => width === failed[3] && width <= 48), `skipped steps are fixed stubs: ${failed}`);
    await expect(segments.nth(2)).toHaveText("3 · 5.0s");
    await expect(segments.nth(2)).toHaveAttribute("aria-current", "step");
    await segments.nth(1).click();
    await expect(heading("Click express")).toBeVisible();
    await expect(segments.nth(1)).toHaveAttribute("aria-current", "step");
    await open("failed", "#run-step-0");
    await expect(heading("Title exists")).toBeVisible();
  },
  async "before, after and diff"({ open, page, explorer, heading }) {
    const mode = (step, name) => explorer.getByRole("button", { name: `Step ${step} ${name}`, exact: true });
    const frame = page.frameLocator('iframe[title="Captured DOM preview"]');
    await open("passed", "#run-step-1");
    await expect(mode(2, "after snapshot")).toHaveAttribute("aria-pressed", "true");
    await expect(frame.locator("#total")).toHaveText("$30.00");
    await mode(2, "before snapshot").click();
    await expect(frame.locator("#total")).toHaveText("$24.00");
    await mode(2, "state diff").click();
    await expect(explorer.locator("[data-change]").first()).toBeVisible();
    await explorer.getByRole("button", { name: "Next step", exact: true }).click();
    await expect(mode(3, "state diff")).toHaveAttribute("aria-pressed", "true");
    await expect(explorer.locator("[data-change]")).toHaveCount(0);
    // A running run refetches its captures. That must not move the reviewer.
    await open("live", "#run-step-0");
    await mode(1, "before snapshot").click();
    await page.waitForResponse((response) => response.url().endsWith("/inspector"));
    await page.waitForResponse((response) => response.url().endsWith("/inspector"));
    await expect(heading("Title exists")).toBeVisible();
    await expect(mode(1, "before snapshot")).toHaveAttribute("aria-pressed", "true");
  },
  async "inspector beside the preview"({ open, page, explorer, tools, canvas }) {
    await open("passed");
    await expect(tools).toBeVisible();
    const inspector = await tools.boundingBox(), preview = await canvas.boundingBox();
    assert(inspector.x >= preview.x + preview.width, "the inspector sits beside the preview at 1440");
    const names = (await tools.getByRole("heading").allInnerTexts()).slice(0, 3);
    assert.deepEqual(names, ["Element inspector", "Result", "State changes"]);
    await expect(tools.getByText("No changes from the before state.", { exact: true })).toBeVisible();
    await expect(tools.getByText(/\+0 added/)).toHaveCount(0);
    await expect(tools.getByRole("button", { name: "Copy selector", exact: true })).toHaveCSS("border-top-width", "1px");
    const review = await tools.getByRole("button", { name: "Review assertion", exact: true }).boundingBox();
    assert(review.width < inspector.width * 0.6, "Review assertion is a secondary control");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await tools.boundingBox()).y >= (await canvas.boundingBox()).y + (await canvas.boundingBox()).height).toBe(true);
    await expect(explorer).toBeVisible();
  },
  async "no page scroll in the evidence area"({ open, page, explorer, tools, canvas }) {
    for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080]]) for (const run of ["passed", "failed"]) {
      await page.setViewportSize({ width, height });
      await open(run);
      await canvas.waitFor();
      const at = `${run} at ${width}x${height}`;
      await expect.poll(async () => { const box = await explorer.boundingBox(); return box.y + box.height; }, { message: at }).toBeLessThanOrEqual(height);
      const box = await canvas.boundingBox();
      assert(box.height >= 150 && box.y + box.height <= height, `${at}: the preview is on screen: ${JSON.stringify(box)}`);
      if (width >= 1440) {
        const pane = await tools.evaluate((element) => ({ overflow: getComputedStyle(element).overflowY, bottom: element.getBoundingClientRect().bottom }));
        assert(pane.overflow === "auto" && pane.bottom <= height, `${at}: the inspector scrolls in its own pane`);
      }
    }
  },
  async "compare keeps its images on short windows"({ open, page, explorer }) {
    for (const [width, height] of [[1280, 640], [1440, 640], [375, 812]]) {
      await page.setViewportSize({ width, height });
      await open("failed");
      await explorer.getByRole("button", { name: "Compare", exact: true }).click();
      const board = explorer.locator(".rr-pictures");
      await expect.poll(async () => (await board.boundingBox()).height, { message: `${width}x${height}` }).toBeGreaterThanOrEqual(215);
      await board.scrollIntoViewIfNeeded();
      await expect(board).toBeInViewport({ ratio: 0.9 });
    }
  },
  async "failed runs open on the failure"({ open, page, explorer, tools, heading }) {
    await open("failed");
    await expect(heading("Total reads “$30.00”")).toBeVisible();
    await expect(tools.getByRole("heading").first()).toHaveText("Failure");
    const failure = tools.getByRole("region", { name: "Failure", exact: true });
    await expect(failure.getByRole("definition").first()).toContainText("$30.00");
    await expect(failure.getByRole("definition").nth(1)).toContainText("$24.00");
    await expect(explorer.locator('[data-highlight="failed"]')).toBeVisible();
    await expect(page.locator(".ed-primary")).toHaveText("Investigate failure");
    await expect(page.getByRole("link", { name: "Investigate failure", exact: true })).toHaveAttribute("href", /area=investigate/);
    await open("passed");
    await expect(page.locator(".ed-primary")).toHaveText("Re-run");
    await expect(tools.getByRole("region", { name: "Failure", exact: true })).toHaveCount(0);
  },
  async "the header opens the share dialog"({ open, page }) {
    await open("passed");
    await page.getByRole("button", { name: "Share", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Share this run", exact: true });
    await dialog.getByRole("button", { name: "Create share link", exact: true }).click();
    await expect(dialog.getByText("No active share links yet.", { exact: true })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  },
  async "skipped steps say so"({ open, page, explorer, heading }) {
    await open("failed");
    await page.getByRole("region", { name: "Run timeline", exact: true }).getByRole("button").nth(5).click();
    await expect(explorer.getByText("This step did not run", { exact: true })).toBeVisible();
    await expect(explorer.getByText("0ms", { exact: true })).toHaveCount(0);
    await expect(explorer.getByText("The run stopped at step 3, so there is no snapshot here.", { exact: true })).toBeVisible();
    await explorer.getByRole("button", { name: "Go to failed step", exact: true }).click();
    await expect(heading("Total reads “$30.00”")).toBeVisible();
  },
};

export async function verifyRunLayout(setup) {
  const { page, origin } = setup;
  const runs = await fixtures(setup);
  const explorer = page.getByRole("region", { name: "Snapshot Explorer", exact: true });
  const original = page.viewportSize();
  const failures = [];
  for (const [name, check] of Object.entries(checks)) {
    await page.setViewportSize({ width: 1440, height: 900 });
    try {
      await check({
        page, explorer,
        tools: explorer.getByRole("complementary", { name: "Snapshot inspection tools", exact: true }),
        canvas: explorer.getByRole("region", { name: "Snapshot canvas", exact: true }),
        heading: (text) => explorer.getByRole("heading", { name: text, exact: true }),
        async open(run, hash = "") {
          await page.goto("about:blank");
          await page.goto(`${origin}/dashboard/runs/${runs[run].id}${hash}`);
          await explorer.getByText(/^\d+ captures$/).waitFor();
        },
      });
    } catch (error) {
      failures.push(`${name}: ${error.message}`);
    }
  }
  await page.setViewportSize(original);
  assert.deepEqual(failures, [], "run detail layout");
}
