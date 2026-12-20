import { join } from "node:path";
import { expect } from "playwright/test";

// The workflow UI harness supplies its disposable database and local server.
export async function checkRunHistory({ browser, origin, prisma, createSessionToken, output, errors }) {
  const owner = await prisma.user.create({ data: { email: "history@example.test", password: "", workspace: "History" } });
  const workspace = await prisma.workspace.create({ data: {
    name: "History", slug: "history-ui", ownerId: owner.id,
    members: { create: { userId: owner.id, role: "owner" } },
  } });
  const actor = { workspaceId: workspace.id, userId: owner.id };
  const flow = await prisma.flow.create({ data: { ...actor, name: "Checkout smoke", steps: "[]" } });
  const base = { ...actor, flowId: flow.id, targetUrl: "https://shop.example.test" };
  const now = Date.now();
  const failed = await prisma.run.create({ data: {
    ...base, status: "failed", duration: 3500, createdAt: new Date(now - 60000), finishedAt: new Date(now - 56500),
  } });
  const passed = await prisma.run.create({ data: {
    ...base, status: "passed", duration: 1500, createdAt: new Date(now - 30000), finishedAt: new Date(now - 28500),
  } });
  await prisma.run.create({ data: { ...base, status: "pending" } });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await context.addCookies([{ name: "session", value: await createSessionToken(owner.id, workspace.id), url: origin }]);
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/dashboard/runs");
    const main = page.getByRole("main");
    const table = main.getByRole("table", { name: "Run history" });
    const inspectName = run => "Inspect " + flow.name + " #" + run.id.slice(-8);
    const inspect = run => table.getByRole("button", { name: inspectName(run), exact: true });
    const results = table.getByRole("button", { name: /^Inspect / });
    const failedTab = main.getByRole("button", { name: /^Failed\s*1$/ });
    const drawer = page.getByRole("dialog");
    const fullRun = drawer.getByRole("link", { name: "Open full run" });
    await expect(main.getByRole("heading", { name: "Runs", level: 1 })).toBeVisible();
    await expect(results).toHaveCount(3);
    await expect(main.getByText(/^50(?:\.0)?%$/)).toBeVisible();
    if (output) await page.screenshot({ path: join(output, "run-history.png"), animations: "disabled" });
    const trends = main.getByRole("button", { name: "Trends" });
    await trends.click();
    await expect(main.getByRole("heading", { name: "Daily outcomes" })).toBeVisible();
    await trends.click();
    const duration = table.getByRole("button", { name: "Duration" });
    await duration.click();
    await expect(results.first()).toHaveAccessibleName(inspectName(failed));
    await duration.click();
    await expect(results.first()).toHaveAccessibleName(inspectName(passed));

    // Same-name executions must still lead to the right full run after filtering.
    await failedTab.click();
    await expect(failedTab).toHaveAttribute("aria-pressed", "true");
    await expect(results).toHaveCount(1);
    await expect(inspect(failed)).toBeVisible();
    await page.reload();
    await expect(failedTab).toHaveAttribute("aria-pressed", "true");
    await inspect(failed).press("Enter");
    await expect(fullRun).toHaveAttribute("href", "/dashboard/runs/" + failed.id);
    // The next pass must remain discoverable while the list only shows failures.
    await drawer.getByRole("button", { name: "View run #" + passed.id.slice(-8) }).click();
    await expect(fullRun).toHaveAttribute("href", "/dashboard/runs/" + passed.id);
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(inspect(failed)).toBeFocused();
    await expect(failedTab).toHaveAttribute("aria-pressed", "true");

    await main.getByRole("button", { name: /^All runs\s*3$/ }).click();
    await expect(inspect(passed)).toBeVisible();
    // Finish an older search while the next value is still waiting for its debounce.
    const search = main.getByRole("searchbox", { name: "Search runs" });
    const earlier = /\/api\/runs\/history\?.*search=Checkout(?:&|$)/;
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    await page.route(earlier, async route => { await gate; await route.continue(); }, { times: 1 });
    const pending = page.waitForRequest(earlier);
    await search.fill("Checkout");
    await pending;
    const term = "#" + passed.id.slice(-8);
    await search.fill(term);
    resume();
    await expect(results).toHaveCount(1);
    await expect(search).toHaveValue(term);
    await expect(inspect(passed)).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(inspect(passed)).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    if (output) await page.screenshot({ path: join(output, "run-history-mobile.png"), animations: "disabled" });
    await inspect(passed).click();
    await expect(fullRun).toHaveAttribute("href", "/dashboard/runs/" + passed.id);
    await expect.poll(() => drawer.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.clientWidth <= innerWidth)).toBe(true);
    await fullRun.click();
    await expect(page).toHaveURL(origin + "/dashboard/runs/" + passed.id);
    console.log("Run history UI passed for status, search, inspection, focus restoration and mobile navigation.");
  } finally {
    await context.close();
  }
}
