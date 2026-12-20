// After npm run build, run node --import tsx test/schedules-ui.mjs.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";

// Serve the built app directly, without starting the scheduler or any workers.
const directory = await mkdtemp(join(tmpdir(), "testimprint-schedules-ui-"));
const database = join(directory, "schedules.db");
const output = process.env.UI_SCREENSHOT_DIR;
let prisma, server, browser;
try {
  Object.assign(process.env, {
    NODE_ENV: "production", TESTIMPRINT_DEPLOYMENT_MODE: "self-hosted", DATABASE_URL: "file:" + database,
    AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(), CHECKPOINT_DISABLE: "1", REDIS_URL: "",
    RUN_QUEUE_WORKER_DISABLED: "1", SUITE_SCHEDULER_DISABLED: "1",
    SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots"),
  });
  await writeFile(database, "");
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"]);
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const origin = await new Promise((resolve, reject) => {
    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => resolve("http://127.0.0.1:" + port));
    server.once("error", reject);
  });
  process.env.PUBLIC_APP_URL = origin;

  const person = email => prisma.user.create({ data: { email, password: "", workspace: "Shop" } });
  const owner = await person("owner@example.test");
  const viewer = await person("viewer@example.test");
  const workspace = await prisma.workspace.create({ data: {
    name: "Shop", slug: "shop", ownerId: owner.id,
    members: { create: [{ userId: owner.id, role: "owner" }, { userId: viewer.id, role: "viewer" }] },
  } });
  const actor = { workspaceId: workspace.id, userId: owner.id };
  const targetUrl = "https://shop.example.test";
  const flow = await prisma.flow.create({ data: {
    ...actor, name: "Open cart", stepCount: 1,
    steps: JSON.stringify([{ id: "cart", action: "navigate", selector: "", value: targetUrl + "/cart" }]),
  } });
  const suite = await prisma.suite.create({ data: {
    ...actor, name: "Payment checks", suiteFlows: { create: { flowId: flow.id } },
  } });

  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
  const desktop = { width: 1440, height: 900 };
  const context = await browser.newContext({ viewport: desktop });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  const main = page.getByRole("main");
  const dialog = page.getByRole("dialog");
  const rows = main.getByRole("list", { name: "Schedules" }).getByRole("listitem");
  const row = name => rows.filter({ hasText: name });
  const details = (scope = main) => scope.getByRole("region", { name: "Schedule details" });
  const button = (name, scope = main) => scope.getByRole("button", { name, exact: true });
  const field = name => dialog.getByLabel(name, { exact: true });
  async function visit(user) {
    const value = await createSessionToken(user.id, workspace.id);
    await context.addCookies([{ name: "session", value, url: origin }]);
    await page.goto(origin + "/dashboard/schedules");
    await expect(main.getByRole("heading", { name: "Schedules", exact: true, level: 1 })).toBeVisible();
  }
  if (output) await mkdir(output, { recursive: true });
  async function layout(name, scope, viewport) {
    await page.setViewportSize(viewport);
    await expect.poll(() => scope.evaluate(el =>
      document.documentElement.scrollWidth <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1,
    )).toBe(true);
    if (output) await page.screenshot({ path: join(output, name + ".png"), fullPage: true, animations: "disabled" });
  }

  await visit(owner);
  await expect(main.getByRole("heading", { name: "No schedules yet" })).toBeVisible();
  await button("New schedule").click();
  await field("Suite").selectOption(suite.id);
  await field("Schedule name").fill("Checkout smoke");
  await field("Target URL").fill(targetUrl);
  await field("Repeat every").selectOption("custom");
  await field("Interval in minutes").fill("45");
  await expect(field("Start paused")).not.toBeChecked();
  await layout("new-schedule-mobile", dialog, { width: 390, height: 844 });
  await button("Create schedule", dialog).click();
  await expect(dialog).toBeHidden();
  const smoke = row("Checkout smoke");
  await expect(smoke.getByRole("link", { name: suite.name })).toHaveAttribute("href", "/dashboard/suites/" + suite.id);
  const created = await prisma.suiteSchedule.findFirstOrThrow({ where: { suiteId: suite.id } });
  expect(created).toMatchObject({ name: "Checkout smoke", intervalMinutes: 45, active: true });

  // An externally added paused schedule should appear after refresh, even if its next run has passed.
  const overdue = await prisma.suiteSchedule.create({ data: {
    ...actor, suiteId: suite.id, targetUrl, name: "Cart regression", intervalMinutes: 1440,
    active: false, nextRunAt: new Date(Date.now() - 60_000),
  } });
  await button("Refresh schedules").click();
  await expect(rows).toHaveCount(2);
  await layout("schedules-mobile", main, { width: 390, height: 844 });
  const disclosure = button(created.name, smoke);
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await disclosure.click();
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(details(smoke)).toBeVisible();
  await disclosure.click();
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await expect(details(smoke)).toBeHidden();

  await layout("schedules-desktop", main, desktop);
  const daily = row(overdue.name);
  await expect(details()).toContainText(created.name);
  await button(overdue.name, daily).click();
  await expect(details()).toContainText(overdue.name);
  const history = details().getByRole("link", { name: "Suite run history" });
  const url = new URL(await history.getAttribute("href"), origin);
  expect(url.pathname).toBe("/dashboard/runs");
  expect(url.searchParams.get("triggerSource")).toBe("schedule");
  expect(url.searchParams.get("suiteId")).toBe(suite.id);
  const sort = main.getByRole("combobox", { name: "Sort schedules" });
  await sort.selectOption("name");
  await expect(rows).toHaveText([/Cart regression/, /Checkout smoke/]);
  await sort.selectOption("frequency");
  await expect(rows).toHaveText([/Checkout smoke/, /Cart regression/]);
  const search = main.getByRole("searchbox", { name: "Search schedules or suites" });
  await search.fill("unrelated");
  await expect(rows).toHaveCount(0);
  await search.fill("checkout");
  await expect(rows).toHaveText([/Checkout smoke/]);
  await search.fill("payment");
  await expect(rows).toHaveCount(2);
  await search.clear();
  await button("Active").click();
  await expect(button("Active")).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveText([/Checkout smoke/]);
  await button("Paused").click();
  await expect(rows).toHaveText([/Cart regression/]);
  await button("All").click();
  await expect(rows).toHaveCount(2);

  await button("Edit schedule", smoke).click();
  await expect(field("Interval in minutes")).toHaveValue("45");
  await field("Schedule name").fill("Hourly checkout");
  await field("Repeat every").selectOption("60");
  await button("Save changes", dialog).click();
  await expect(dialog).toBeHidden();
  const hourly = row("Hourly checkout");
  const saved = () => prisma.suiteSchedule.findUnique({ where: { id: created.id } });
  const message = "Schedule changed on the server";
  const endpoint = origin + "/api/suites/" + suite.id + "/schedules/" + created.id;
  const rejectOnce = method => page.route(endpoint, route => route.request().method() === method
    ? route.fulfill({ status: 409, json: { error: message } })
    : route.continue(), { times: 1 });
  await rejectOnce("PATCH");
  await button("Pause", hourly).click();
  await expect(main.getByRole("alert")).toContainText(message);
  await expect(button("Pause", hourly)).toBeEnabled();
  expect(await saved()).toMatchObject({ active: true });
  await button("Pause", hourly).click();
  await expect(button("Resume", hourly)).toBeVisible();
  await expect(main.getByRole("alert")).toBeHidden();
  await expect.poll(saved).toMatchObject({ name: "Hourly checkout", active: false, intervalMinutes: 60 });
  await button("Resume", hourly).click();
  await expect(button("Pause", hourly)).toBeVisible();
  await expect.poll(saved).toMatchObject({ active: true });
  await button("Resume", daily).click();
  await button("Resume schedule", dialog).click();
  await expect(button("Pause", daily)).toBeVisible();

  await visit(viewer);
  await expect(rows).toHaveCount(2);
  await expect(main.getByRole("button", { name: /^(New schedule|Pause|Resume|Edit schedule|Delete schedule)$/ })).toHaveCount(0);

  await visit(owner);
  await button("Delete schedule", hourly).click();
  await button("Cancel", dialog).click();
  await expect(dialog).toBeHidden();
  await expect(button("Delete schedule", hourly)).toBeFocused();
  await button("Delete schedule", hourly).click();
  await rejectOnce("DELETE");
  await button("Delete schedule", dialog).click();
  await expect(dialog).toContainText(message);
  await button("Delete schedule", dialog).click();
  await expect(dialog).toBeHidden();
  await expect(rows).toHaveText([/Cart regression/]);
  expect(await saved()).toBeNull();

  const environment = await prisma.environment.create({ data: {
    workspaceId: workspace.id, name: "matrix-stage", label: "Stage", baseUrl: "https://matrix.example.test",
  } });
  await prisma.suite.update({
    where: { id: suite.id },
    data: { executionConfig: JSON.stringify({
      browsers: ["chromium", "webkit", "firefox"], environmentIds: [environment.id],
    }) },
  });
  await visit(owner);
  await expect(details()).toContainText(overdue.name);
  await expect(details()).toContainText("WebKit");
  await expect(details()).toContainText("Firefox");
  await expect(details()).toContainText(environment.name);
  await expect(details()).toContainText(environment.baseUrl);
  await expect(details()).not.toContainText(targetUrl);
  await button("New schedule").click();
  await field("Suite").selectOption(suite.id);
  await expect(field("Target URL")).toHaveCount(0);
  await field("Schedule name").fill("Paused staging");
  await field("Start paused").check();
  await button("Create schedule", dialog).click();
  await expect(dialog).toBeHidden();
  await expect(button("Resume", row("Paused staging"))).toBeVisible();
  expect(await prisma.suiteSchedule.findFirstOrThrow({ where: { name: "Paused staging" } })).toMatchObject({
    active: false, suiteId: suite.id,
  });
  expect(errors).toEqual([]);
  console.log("Schedules UI passed creation, filtering, editing, pause/resume, deletion, viewer access and mobile layouts.");
} finally {
  await browser?.close();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
