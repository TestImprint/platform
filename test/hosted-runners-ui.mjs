import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

// Serve the built UI and real API locally. No connector runs in this fixture,
// so the final assertion checks exactly what is queued for the remote agent.
await withHostedAuth("production", async ({ prisma }) => {
  const { createApp } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const output = process.env.UI_SCREENSHOT_DIR;
  const errors = [];
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  async function capture(page, name) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (output) await page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
  }
  const owner = await prisma.user.create({ data: {
    email: "first@example.test", emailVerified: new Date(), password: "", workspace: "Atlas",
  } });
  async function team(name, runner) {
    const workspace = await prisma.workspace.create({ data: { name, slug: name.toLowerCase(), ownerId: owner.id } });
    const actor = { workspaceId: workspace.id, userId: owner.id };
    await prisma.workspaceMember.create({ data: { ...actor, role: "owner" } });
    const location = await prisma.privateLocation.create({ data: {
      ...actor, name: runner, enrollmentTokenHash: randomUUID(), connectorTokenHash: randomUUID(),
      lastSeenAt: new Date(), status: "online",
    } });
    return { ...actor, location, token: await createSessionToken(owner.id, workspace.id) };
  }
  const assigned = await team("Atlas", "Operator location");
  const customer = await team("Delta", "QA network");
  process.env.TESTIMPRINT_HOSTED_RUNNERS_JSON = JSON.stringify({ [assigned.workspaceId]: assigned.location.id });
  process.env.TESTIMPRINT_HOSTED_MONTHLY_RUN_MINUTES = "45";

  let server, browser;
  try {
    if (output) await mkdir(output, { recursive: true });
    const origin = await new Promise((resolve, reject) => {
      server = serve({ fetch: createApp().fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => {
        resolve("http://127.0.0.1:" + port);
      });
      server.once("error", reject);
    });
    process.env.PUBLIC_APP_URL = origin;
    browser = await chromium.launch();
    for (const account of [assigned, customer]) {
      const managed = account === assigned;
      const name = managed ? "Welcome message" : "Internal help center";
      const url = managed ? "https://shop.example.test" : "http://intranet/help";
      const viewport = managed ? { width: 1440, height: 960 } : { width: 390, height: 844 };
      const context = await browser.newContext({ viewport });
      await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await context.addCookies([{ name: "session", value: account.token, url: origin }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(origin + "/dashboard");
      const usage = page.getByRole("region", { name: "Hosted runner usage" });
      await expect(usage).toContainText(managed ? "0 of 45 min used" : "Connect a private runner");
      await capture(page, managed ? "hosted-dashboard" : "private-dashboard-mobile");
      await page.getByRole("link", { name: "Open tests", exact: true }).click();
      if (!managed) await button(page, "New test").click();
      await expect(button(page, "New API test")).toBeVisible();
      await expect(button(page, "Generate with AI")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Record test", exact: true })).toHaveCount(0);
      await button(page, "New browser test").click();
      const form = page.getByRole("dialog", { name: "New browser test" });
      await form.getByLabel("Test name").fill(name);
      await form.getByLabel("Target URL").fill(url);
      await form.getByLabel("Expected text").fill("Welcome");
      await expect(button(form, "Save test")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await capture(page, managed ? "hosted-new-test" : "hosted-new-test-mobile");
      await button(form, "Save test").click();
      const setup = page.getByRole("dialog", { name: "Run flow" });
      await expect(setup.getByLabel("Target URL")).toHaveValue(url);
      const start = button(setup, "Start run");
      if (managed) {
        await expect(setup).toContainText("TestImprint Cloud");
      } else {
        await expect(setup).toContainText("Choose a private runner");
        await expect(start).toBeDisabled();
      }
      await setup.getByLabel("Browser & runner", { exact: true }).click();
      const runner = setup.getByLabel("Runner", { exact: true });
      await expect(setup.getByLabel("Browser", { exact: true })).toHaveValue("chromium");
      await expect(runner).not.toContainText(assigned.location.name);
      if (!managed) await runner.selectOption(customer.location.id);
      await expect(start).toBeEnabled();
      await capture(page, managed ? "hosted-run" : "private-run-mobile");
      await start.click();
      await expect(page).toHaveURL(/\/dashboard\/runs\/[^/?]+$/);
      const run = await prisma.run.findUniqueOrThrow({
        where: { id: new URL(page.url()).pathname.split("/").at(-1) }, include: { flow: true },
      });
      expect(run).toMatchObject({
        workspaceId: account.workspaceId, privateLocationId: account.location.id, status: "pending",
        executionMode: "private", browser: "chromium", targetUrl: url, flow: { name, source: "web" },
      });
      expect(JSON.parse(run.executionDefinition).steps).toMatchObject([
        { action: "navigate", value: url },
        { action: "assert", selector: "body", assertion_type: "text_contains", value: "Welcome" },
      ]);
      await context.close();
    }
    expect(await prisma.run.count()).toBe(2);
    expect(errors).toEqual([]);
    console.log("Hosted dashboard, browser test creation, managed dispatch and mobile private dispatch passed.");
  } finally {
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
});
