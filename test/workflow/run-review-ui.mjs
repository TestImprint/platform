import assert from "node:assert/strict";
import { expect } from "playwright/test";

// Store real, distinct checkout screenshots for both runs. The fixture never
// contacts the target URL and keeps the original frozen two-step definition.
export async function verifyRunReview({ page, prisma, runBase, workspace, origin, writeStepScreenshot, PNG, screenshot }) {
  const { steps } = JSON.parse(runBase.executionDefinition);
  assert.deepEqual(steps.map(step => step.id), ["checkout", "receipt"]);
  const checkout = await page.context().newPage();
  const now = Date.now();
  async function makeRun(start, receiptMs, order) {
    const duration = 200 + receiptMs;
    const finishedAt = new Date(start + duration);
    const run = await prisma.run.create({ data: {
      ...runBase, createdAt: new Date(start), finishedAt, qualityFinalizedAt: finishedAt, duration, status: "passed",
    } });
    for (const [stepIndex, step] of steps.entries()) {
      await checkout.setContent(`<!doctype html><style>
        body{margin:0;display:grid;place-items:center;height:100vh;background:#eef2f7;color:#18304b;font:20px system-ui}
        main{width:460px;background:white;border:1px solid #cad4e0;border-radius:16px;padding:42px}
        h1{font-size:34px;margin:12px 0}p{color:#506581;margin:0 0 36px}
        strong{display:block;border-top:1px solid #d1dbe5;padding-top:20px}span{float:right}
      </style><main><b style="color:${stepIndex ? "#067454" : "#1d5499"}">Order #${order}</b>
      <h1>${stepIndex ? "Order confirmed" : "Confirming payment…"}</h1>
      <p>${stepIndex ? "Your receipt is ready." : "Please keep this window open."}</p>
      <strong>Order total <span>$43.18</span></strong></main>`);
      const png = await checkout.screenshot();
      const stored = await writeStepScreenshot(workspace.id, run.id, stepIndex, png);
      await prisma.stepResult.create({ data: {
        runId: run.id, stepIndex, stepId: step.id, action: step.action, selector: step.selector,
        status: "passed", duration: stepIndex ? receiptMs : 200, screenshotPath: stored.relPath,
      } });
    }
    return run;
  }
  let baseline, current;
  try {
    await checkout.setViewportSize({ width: 960, height: 540 });
    baseline = await makeRun(now - 10_000, 200, 1042);
    current = await makeRun(now - 5_000, 900, 1043);
  } finally {
    await checkout.close();
  }

  const direct = `${origin}/dashboard/runs/${current.id}#run-step-1`;
  await page.goto(direct);
  const review = page.getByRole("region", { name: "Snapshot Explorer" });
  const button = name => review.getByRole("button", { name, exact: true });
  const nav = review.getByRole("navigation", { name: "Test steps" });
  const firstRow = nav.getByRole("button", { name: /Click confirm/i });
  const receiptRow = nav.getByRole("button", { name: /Receipt is visible/i });
  const receipt = page.getByRole("heading", { name: "Receipt is visible", exact: true });
  const first = page.getByRole("heading", { name: "Click confirm", exact: true });
  const search = nav.getByRole("searchbox", { name: "Find a step or selector", exact: true });
  await expect(receipt).toBeVisible();
  await expect(receiptRow).toHaveAttribute("aria-current", "step");
  await review.getByRole("img", { name: "Screenshot after step 2" }).evaluate(img => img.decode());
  await expect(button("Next step")).toBeDisabled();
  await expect(button("Failure timeline")).toHaveCount(0);
  await expect(review.getByText("Slower by 700ms (350%)", { exact: true })).toBeVisible();
  await screenshot("run-review-desktop.png");
  await nav.getByRole("button", { name: /^Slower\s*1$/ }).click();
  await expect(firstRow).toHaveCount(0);
  await expect(receiptRow).toBeVisible();
  await nav.getByRole("button", { name: /^All\s*2$/ }).click();
  await expect(firstRow).toBeVisible();

  // Isolate the clipboard so a test run cannot overwrite the user's clipboard.
  await page.evaluate(() => {
    let value;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async text => { value = text; }, readText: async () => value,
    } });
  });
  await button("Copy step link").click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(direct);
  await button("Previous step").click();
  await expect(first).toBeVisible();
  await expect(review.getByText(/Slower by/)).toHaveCount(0);
  await expect(button("Previous step")).toBeDisabled();
  await button("Next step").click();
  await expect(receipt).toBeVisible();
  await button("Previous step").click();
  await button("Play screenshots").click();
  await expect(receipt).toBeVisible();
  await expect(button("Play screenshots")).toBeVisible();

  await button("Compare").click();
  await expect(review.getByRole("link", { name: /Last pass/ })).toHaveAttribute("href", `/dashboard/runs/${baseline.id}#run-step-1`);
  const slider = page.getByRole("slider", { name: "Drag to compare evidence" });
  const source = page.getByRole("combobox", { name: "Compare against" });
  await expect(source).toHaveValue("previous");
  await expect(slider).toHaveValue("50");
  await expect(page.getByRole("img", { name: "Step 1", exact: true })).toHaveAttribute("src", `/api/runs/${current.id}/steps/0/image`);
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("51");
  await expect(slider).toHaveAttribute("aria-valuetext", "51% Step 1, 49% Step 2");
  await source.selectOption("passing");
  const previous = page.getByRole("img", { name: "Last pass · step 2" });
  await expect(previous).toHaveAttribute("src", `/api/runs/${baseline.id}/steps/1/image`);
  await previous.evaluate(img => img.decode());
  const actual = page.getByRole("img", { name: "Step 2", exact: true });
  await expect(actual).toHaveAttribute("src", `/api/runs/${current.id}/steps/1/image`);
  await actual.evaluate(img => img.decode());
  await screenshot("run-review-compare-desktop.png");
  await slider.press("Home");
  const right = PNG.sync.read(await actual.screenshot());
  await slider.press("End");
  const left = PNG.sync.read(await actual.screenshot());
  assert(!right.data.equals(left.data), "moving the divider should change the painted preview");

  await button("Screenshot").click();
  await search.fill("#confirm");
  await expect(receiptRow).toHaveCount(0);
  await firstRow.click();
  await expect(first).toBeVisible();
  await search.clear();
  const original = page.viewportSize();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(search).toBeHidden();
    await button("Steps").click();
    await expect(search).toBeVisible();
    await search.fill("#receipt");
    await expect(firstRow).toHaveCount(0);
    await receiptRow.click();
    await expect(search).toBeHidden();
    await expect(receipt).toBeVisible();
    await review.getByRole("img", { name: "Screenshot after step 2" }).evaluate(img => img.decode());
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    await screenshot("run-review-mobile.png");
  } finally {
    await page.setViewportSize(original);
  }
}
