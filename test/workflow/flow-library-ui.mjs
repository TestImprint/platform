import { join } from "node:path";
import { expect } from "playwright/test";

// Exercise the production list against the workflow harness's disposable database.
export async function checkFlowLibrary({ browser, origin, prisma, createSessionToken, output, errors }) {
  const person = email => prisma.user.create({ data: { email, password: "", workspace: "Library" } });
  const owner = await person("library-owner@example.test");
  const viewer = await person("library-reader@example.test");
  const workspace = await prisma.workspace.create({ data: {
    name: "Library", slug: "flow-library-ui", ownerId: owner.id,
    members: { create: [{ userId: owner.id, role: "owner" }, { userId: viewer.id, role: "viewer" }] },
  } });
  const actor = { userId: owner.id, workspaceId: workspace.id };
  const targetUrl = "https://shop.example.test";
  const save = (name, source, steps) => prisma.flow.create({ data: {
    ...actor, name, source, steps: JSON.stringify(steps), stepCount: steps.length,
  } });
  const checkout = await save("Checkout smoke", "web", [
    { id: "visit", action: "navigate", selector: "", value: targetUrl },
    { id: "submit", action: "click", selector: "#checkout" },
  ]);
  const orders = await save("Order lookup", "api", [
    { id: "lookup", action: "api", selector: "", api: { method: "GET", url: targetUrl + "/orders" } },
  ]);
  const suite = await prisma.suite.create({ data: {
    ...actor, name: "Payment checks", suiteFlows: { create: { flowId: checkout.id } },
  } });
  const base = { ...actor, flowId: checkout.id, targetUrl, suiteId: suite.id };
  const now = Date.now();
  const prior = await prisma.run.create({ data: {
    ...base, status: "passed", createdAt: new Date(now - 60000), finishedAt: new Date(now - 58000), duration: 2000,
  } });
  const latest = await prisma.run.create({ data: {
    ...base, status: "failed", createdAt: new Date(now - 30000), finishedAt: new Date(now - 29000), duration: 1000,
    stepResults: { create: { stepIndex: 1, stepId: "submit", status: "failed", action: "click", selector: "#checkout" } },
  } });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    const main = page.getByRole("main");
    const tests = main.getByRole("article");
    const button = (scope, name) => scope.getByRole("button", { name, exact: typeof name === "string" });
    const preview = page.getByRole("dialog");
    const visit = async (user) => {
      await context.addCookies([{ name: "session", value: await createSessionToken(user.id, workspace.id), url: origin }]);
      await page.goto(origin + "/dashboard/flows");
      await expect(main.getByRole("heading", { name: "Tests", level: 1 })).toBeVisible();
      await expect(tests).toHaveCount(2);
    };
    const fits = async () => {
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    };
    await visit(owner);
    if (output) await page.screenshot({ path: join(output, "flow-library.png"), animations: "disabled" });
    await button(tests, "Run " + checkout.name).click();
    const launch = page.getByRole("dialog", { name: "Run flow" });
    await expect(launch.getByLabel("Target URL", { exact: true })).toHaveValue(targetUrl);
    await page.keyboard.press("Escape");
    await expect(launch).toBeHidden();
    await button(main, /^Failing\s*1$/).click();
    await expect(tests).toHaveCount(1);
    const openCheckout = button(tests, checkout.name);
    await openCheckout.press("Enter");
    await expect(preview.getByRole("link", { name: "Open test" })).toHaveAttribute("href", "/dashboard/flows/" + checkout.id);
    await button(preview, /^Steps\s*\(2\)$/).click();
    await expect(preview.getByRole("listitem")).toHaveCount(2);
    await expect(preview.getByRole("link", { name: "Investigate run" })).toHaveAttribute("href", "/dashboard/runs/" + latest.id);
    await button(preview, "Run history").click();
    await expect(preview.getByRole("link", { name: /Passed/ })).toHaveAttribute("href", "/dashboard/runs/" + prior.id);
    await page.keyboard.press("Escape");
    await expect(preview).toBeHidden();
    await expect(openCheckout).toBeFocused();
    await expect(tests).toHaveCount(1);

    await button(main, /^Never run\s*1$/).click();
    await expect(button(tests, orders.name)).toBeVisible();
    await button(main, /^All tests\s*2$/).click();
    await expect(tests).toHaveCount(2);
    const type = main.getByRole("combobox", { name: "Test type" });
    const group = main.getByRole("combobox", { name: "Test suite" });
    const search = main.getByRole("searchbox", { name: "Search tests and suites" });
    await type.selectOption({ label: "API" });
    await expect(tests).toHaveCount(1);
    await expect(button(tests, orders.name)).toBeVisible();
    await type.selectOption({ index: 0 });
    await group.selectOption({ label: suite.name });
    await expect(tests).toHaveCount(1);
    await expect(openCheckout).toBeVisible();
    await group.selectOption({ index: 0 });
    await expect(tests).toHaveCount(2);
    await search.fill("payment");
    await expect(tests).toHaveCount(1);
    await expect(openCheckout).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await fits();
    await openCheckout.click();
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.clientWidth <= innerWidth)).toBe(true);
    if (output) await page.screenshot({ path: join(output, "flow-library-preview-mobile.png"), animations: "disabled" });
    await button(preview, "Close preview").click();
    await expect(preview).toBeHidden();
    await expect(search).toHaveValue("payment");

    await page.setViewportSize({ width: 1440, height: 900 });
    await visit(viewer);
    await expect(button(main, "New API test")).toHaveCount(0);
    await expect(button(tests, /^Run /)).toHaveCount(0);
    await openCheckout.click();
    await expect(preview).toBeVisible();
    await expect(button(preview, "Configure run")).toHaveCount(0);
    await preview.getByRole("link", { name: "Open test" }).click();
    await expect(page).toHaveURL(origin + "/dashboard/flows/" + checkout.id);
    expect(await prisma.run.count({ where: { workspaceId: workspace.id } })).toBe(2);
    console.log("Flow library UI passed for filtering, preview, history, mobile layout and viewer access.");
  } finally {
    await context.close();
  }
}
