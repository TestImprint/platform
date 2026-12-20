import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chromium, expect } from "playwright/test";
import { screenshotDirectory } from "./fixtures/screenshots.mjs";

// Run after npm run build. The API, authentication, and persistence are real;
// all data and artifacts belong to a disposable test instance.
const directory = await mkdtemp(join(tmpdir(), "testimprint-cases-"));
const database = join(directory, "test.db");
Object.assign(process.env, {
  DATABASE_URL: `file:${database}`, AUTH_SECRET: "isolated-ui-auth-secret-at-least-32-characters",
  ENVIRONMENT_SECRET_KEY: "isolated-ui-environment-secret-at-least-32-characters", NODE_ENV: "test",
});
await writeFile(database, "");
const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env: process.env, encoding: "utf8" });
assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ["--import", "tsx", "src/server/start.ts"], { env: {
  ...process.env, PORT: String(port), PUBLIC_APP_URL: origin, NODE_ENV: "production",
  RUN_QUEUE_WORKER_DISABLED: "1", SUITE_SCHEDULER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", ARTIFACT_RETENTION_DISABLED: "1",
  SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots"), MOBILE_APP_DIR: join(directory, "apps"), REDIS_URL: "",
  OTEL_EXPORTER_OTLP_ENDPOINT: "", OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "", ANTHROPIC_API_KEY: "",
}, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
child.stdout.on("data", (chunk) => { logs += chunk; });
child.stderr.on("data", (chunk) => { logs += chunk; });
const childExited = new Promise((resolve) => child.once("exit", resolve));
let browser;
try {
  const deadline = Date.now() + 30_000;
  while (true) {
    try { if ((await fetch(`${origin}/readyz`)).ok) break; } catch {}
    if (Date.now() > deadline || child.exitCode !== null) throw new Error(`UI server failed to start: ${logs}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const user = await prisma.user.create({ data: { name: "QA Owner", email: "ui@workflow.test", password: "unused", workspace: "Workflow" } });
  const workspace = await prisma.workspace.create({ data: { name: "Workflow", slug: "ui-workflow", ownerId: user.id } });
  await prisma.workspaceMember.create({ data: { userId: user.id, workspaceId: workspace.id, role: "owner" } });
  const token = await createSessionToken(user.id, workspace.id);
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const output = await screenshotDirectory("case-library");

  await context.addCookies([{ name: "session", value: token, url: origin }]);
  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  const owner = { userId: user.id, workspaceId: workspace.id };
  const folder = await prisma.suite.create({ data: { ...owner, name: "Shop" } });
  const checkout = await prisma.suite.create({ data: { ...owner, name: "Checkout", parentId: folder.id } });
  await prisma.testCase.createMany({ data: Array.from({ length: 26 }, (_, i) => ({
    ...owner, title: "Guest checkout on device " + (i + 1), suiteId: checkout.id,
  })) });
  await prisma.testCase.create({ data: {
    ...owner, title: "Payment accepted on a new device", externalId: "qase:SHOP:123",
    steps: { create: { instruction: "Complete the order", expectedResult: "Order accepted", position: 0 } },
  } });
  await page.goto(origin + "/dashboard/test-cases");
  const selectPage = label("Select all cases on this page");
  await expect(selectPage).toBeVisible();
  const capture = async name => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    await page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
  };
  await capture("full");
  await selectPage.check();
  await button("Select all 27 matches").click();
  await button("Next").click();
  await expect(selectPage).toBeChecked();
  await button("AI cleanup").click();
  const cleanup = page.getByRole("dialog", { name: /AI cleanup .* 27 selected/ });
  await expect(cleanup).toBeVisible();
  await expect(button("Generate previews for 27 cases", cleanup)).toBeVisible();
  await button("Close", cleanup).click();
  await button("Edit selected").click();
  const edit = page.getByRole("dialog", { name: "Edit cases" });
  await edit.getByLabel("Priority").selectOption("critical");
  await edit.getByLabel("Add tags").fill("smoke, checkout");
  await button("Update 27 cases").click();
  await expect(edit).toHaveCount(0);
  assert.equal(await prisma.testCase.count({ where: { ...owner, priority: "critical" } }), 27);
  await button("Clear selection").click();
  await label("Search cases").fill("SHOP-123");
  await button("Save view").click();
  await label("View name").fill("Payments");
  await button("Save view", page.getByRole("dialog")).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await button("Reset filters").click();
  await label("Saved views").selectOption({ label: "Payments · Private" });
  await expect(label("Search cases")).toHaveValue("SHOP-123");
  const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(breadcrumb).toContainText("Payments");
  await button("Favorites and recent").click();
  await button("Add this page to favorites").click();
  await page.keyboard.press("Escape");
  await button("Reset filters").click();
  await expect(label("Search cases")).toHaveValue("");
  await button("Favorites and recent").click();
  await page.getByRole("region", { name: "Workspace menu" }).getByRole("link", { name: "Payments" }).first().click();
  await expect(label("Search cases")).toHaveValue("SHOP-123");
  await page.getByRole("link", { name: "Payment accepted on a new device" }).click();
  await expect(breadcrumb).toContainText("SHOP-123");
  await breadcrumb.getByRole("link", { name: "Test Cases" }).click();
  await expect(label("Search cases")).toHaveValue("SHOP-123");
  await button("Preview Payment accepted on a new device").click();
  await expect(page.getByText("Complete the order")).toBeVisible();
  await capture("preview");
  await button("Submit for review").click();
  await expect(page.getByText(/A different user with Manage quality/)).toBeVisible();
  await button("Custom fields").click();
  await label("Field name").fill("Browser");
  await label("Dropdown choices").fill("Safari, Firefox");
  await label("Required").check();
  await button("Create field").click();
  await expect(button("Submit for review")).toBeDisabled();
  await button("Edit case fields").click();
  await edit.getByLabel("Browser").selectOption("Safari");
  await button("Update 1 case").click();
  await expect(button("Submit for review")).toBeEnabled();
  await selectPage.check();
  await button("Shared steps").click();
  await label("Name").fill("Receipt");
  await label("Instruction").fill("Open the emailed receipt");
  await label("Expected result").fill("Payment amount matches the order");
  await button("Create step").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await button("Shared steps").click();
  await page.getByLabel("Reusable step").selectOption({ label: "Receipt (0)" });
  await button("Append to 1 case").click();
  await expect(page.getByText("Open the emailed receipt")).toBeVisible();
  await button("Clear selection").click();
  await page.getByRole("row", { name: /Payment accepted on a new device/ }).dragTo(button("Checkout 26"));
  await expect(button("Checkout 27")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await capture("mobile");
  await button("Close preview").click();
  await button("Reset filters").click();
  await label("Filter by folder").selectOption(folder.id);
  await expect(page.getByRole("heading", { name: /Shop .* 27 of 27/ })).toBeVisible();
  await button("Simple list").click();
  await expect(page.getByPlaceholder("Search title...")).toBeVisible();
  await button("Show case library").click();
  await expect(selectPage).toBeVisible();
  await capture("mobile-table");
  assert.deepEqual(errors, []);
  console.log("Case library UI passed for selection across pages, AI cleanup entry, bulk edit, views, reviews, compact and mobile.");
} catch (error) {
  console.error(logs.slice(-1500));
  throw error;
} finally {
  await browser?.close();
  child.kill("SIGTERM");
  await childExited;
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
