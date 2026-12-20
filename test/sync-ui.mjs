import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chromium, expect } from "playwright/test";
import { screenshotDirectory } from "./fixtures/screenshots.mjs";

// Run after npm run build. The API, authentication, and persistence are real;
// all data and artifacts belong to a disposable test instance.
const directory = await mkdtemp(join(tmpdir(), "testimprint-sync-"));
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
const child = spawn(process.execPath, ["--import", "tsx", "--import", "./test/fixtures/sync-providers-fixture.mjs", "src/server/start.ts"], { env: {
  ...process.env, TESTIMPRINT_SYNC_FIXTURE: "1", PORT: String(port), PUBLIC_APP_URL: origin, NODE_ENV: "production",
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
  const output = await screenshotDirectory("sync");

  await context.addCookies([{ name: "session", value: token, url: origin }]);
  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  const capture = async (target, name) => {
    for (const [size, width, height] of [["desktop", 1440, 1000], ["mobile", 390, 844]]) {
      await page.setViewportSize({ width, height });
      await expect(target).toBeVisible();
      const contentHeight = await target.evaluate(el => el.offsetHeight);
      if (contentHeight + 128 > height) await page.setViewportSize({ width, height: contentHeight + 128 });
      await target.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await expect.poll(() => target.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(2);
      const box = await target.boundingBox();
      assert(box && box.width <= width, name + " must fit the viewport");
      await target.screenshot({ path: join(output, name + "-" + size + ".png"), animations: "disabled" });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
  };

  const owner = { userId: user.id, workspaceId: workspace.id };
  const returns = await prisma.suite.create({ data: { ...owner, name: "Returns" } });
  await prisma.testCase.create({ data: { ...owner, title: "Offer a refund", suiteId: returns.id } });
  const guest = await prisma.testCase.create({ data: { ...owner, title: "Guest orders" } });
  const connection = await context.request.post(origin + "/api/qase/connection", { data: { code: "SHOP", token: "fixture-token" } });
  assert.equal(connection.status(), 200, await connection.text());
  const dialog = page.getByRole("dialog", { name: "Sync cases and suites" });
  const action = name => button(name, dialog);
  const preview = async () => {
    await action("Preview changes").click();
    await expect(dialog.getByRole("list", { name: "Sync preview" })).toBeVisible();
    await expect(action("Review changes")).toBeDisabled();
  };
  const finish = async () => {
    await Promise.all([page.waitForEvent("load"), action("Done").click()]);
    await expect(dialog).toHaveCount(0);
  };
  const review = async () => {
    await action("Review changes").click();
    await expect(dialog.getByRole("list", { name: "Selected changes" })).toBeVisible();
  };
  const apply = async () => {
    await action("Apply changes").click();
    await expect(dialog.getByRole("heading", { name: "Sync complete" })).toBeVisible();
  };
  const download = async name => {
    const event = page.waitForEvent("download");
    await action(name).click();
    const asset = await event;
    return readFile(await asset.path());
  };
  const local = async (format, file) => {
    await button("Sync").click();
    await label("Local files").check();
    await label("File format").selectOption(format);
    await label("Project name").fill("Storefront");
    if (file) await label("Project files").setInputFiles(file);
    else await label("Start a new export").check();
  };

  await page.goto(origin + "/dashboard/test-cases");
  await button("Sync").click();
  await expect(dialog.getByText("Storefront", { exact: true })).toBeVisible();
  await capture(dialog, "qase-project");
  await preview();
  await action("Pull Apply promo code").click();
  await action("Push Offer a refund").click();
  await expect(dialog.getByText("2 to TestImprint · 2 to Qase · 2 required parents included")).toBeVisible();
  await expect(action("Pull Checkout")).toBeDisabled();
  await expect(action("Pull Reserve inventory")).toHaveAttribute("aria-pressed", "false");
  await capture(dialog, "qase-preview");
  await review();
  assert.equal(await prisma.testCase.count(), 2);
  assert(!logs.includes("[fixture] POST"));
  await expect(dialog.getByText("Reserve inventory")).toHaveCount(0);
  await apply();
  await expect(dialog.getByText("2 pulled · 2 pushed")).toBeVisible();
  await finish();
  const checkout = await prisma.suite.findFirstOrThrow({ where: { name: "Checkout" } });
  const promo = await prisma.testCase.findFirstOrThrow({ where: { title: "Apply promo code" } });
  assert.equal(promo.suiteId, checkout.id);
  assert.equal(await prisma.testCase.count(), 3);

  await page.goto(origin + "/dashboard/suites");
  await button("Sync").click();
  await preview();
  await expect(action("Push Offer a refund")).toHaveCount(0);
  await expect(action("Pull Apply promo code")).toHaveCount(0);
  await action("Push Guest orders").click();
  await review();
  await action("Apply changes").click();
  await expect(dialog.getByText("0 pulled · 0 pushed")).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText("Qase rate limit reached");
  await capture(dialog, "qase-failure");
  await action("Refresh preview").click();
  await expect(action("Push Guest orders")).toHaveAttribute("aria-pressed", "false");
  await expect(action("Review changes")).toBeDisabled();
  await action("Push Guest orders").click();
  await review();
  await apply();
  await expect(dialog.getByText("0 pulled · 1 pushed")).toBeVisible();
  await finish();
  await page.getByRole("link", { name: /Checkout.*1 case/ }).click();
  const cases = page.getByRole("region", { name: /Manual test cases/ });
  await expect(cases.getByRole("link", { name: "Apply promo code" })).toBeVisible();
  await label("Unassigned case").selectOption(guest.id);
  await button("Add case", cases).click();
  await expect(cases.getByRole("link", { name: "Guest orders" })).toBeVisible();
  await label("Parent suite").selectOption(returns.id);
  await button("Save parent", cases).click();
  await expect(cases.getByRole("link", { name: "Returns" })).toBeVisible();
  await capture(cases, "suite-membership");
  await button("Remove case Guest orders", cases).click();
  await expect(cases.getByRole("link", { name: "Guest orders" })).toHaveCount(0);
  assert.equal((await prisma.testCase.findUniqueOrThrow({ where: { id: guest.id } })).suiteId, null);
  assert.equal((await prisma.suite.findUniqueOrThrow({ where: { id: checkout.id } })).parentId, returns.id);

  // Save the merged spec, then supply that exact file again under the same project.
  await page.goto(origin + "/dashboard/suites");
  const spec = {
    name: "cart.spec.ts", mimeType: "text/plain",
    buffer: Buffer.from('import { test } from "@playwright/test";\ntest.describe("Cart", () => {\n  test("Add product", async ({ page }) => { await page.goto("/cart"); });\n});\n'),
  };
  await local("playwright", spec);
  await capture(dialog, "file-project");
  await preview();
  await action("Pull Add product").click();
  await review();
  await apply();
  await expect(dialog.getByText("2 pulled · 0 pushed")).toBeVisible();
  await action("Done").click();
  await expect(action("Close without saving")).toBeVisible();
  await capture(dialog, "download");
  const archive = await download("Download ZIP");
  assert.equal(archive.readUInt32LE(0), 0x04034b50);
  const merged = (await download("Download cart.spec.ts")).toString();
  assert(merged.includes('await page.goto("/cart");') && merged.length > spec.buffer.length);
  await finish();
  const product = await prisma.testCase.findFirstOrThrow({ where: { title: "Add product" } });
  await local("playwright", { ...spec, buffer: Buffer.from(merged) });
  await preview();
  await expect(action("Pull Add product")).toHaveCount(0);
  await expect(action("Push Add product")).toHaveCount(0);
  await expect(dialog.getByText("In sync", { exact: true })).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // Competing edits need an explicit direction and a separate approval to replace.
  await prisma.testCase.update({ where: { id: product.id }, data: { title: "Add a book" } });
  await local("playwright", { ...spec, buffer: Buffer.from(merged.replace("Add product", "Add an album")) });
  await preview();
  await label("Filter changes").selectOption("conflict");
  await expect(action("Push Add a book")).toHaveAttribute("aria-pressed", "false");
  await expect(action("Select visible pushes")).toBeDisabled();
  await dialog.getByText("Compare details").click();
  await capture(dialog, "conflict");
  await action("Pull Add a book").click();
  await action("Push Add a book").click();
  await expect(action("Pull Add a book")).toHaveAttribute("aria-pressed", "false");
  await review();
  await expect(action("Apply changes")).toBeDisabled();
  await label("Replace 1 existing item with the selected versions").check();
  await apply();
  const resolved = (await download("Download cart.spec.ts")).toString();
  assert(resolved.includes("Add a book") && resolved.includes('await page.goto("/cart");'));
  await finish();
  assert.equal(await prisma.testCase.count(), 4);

  // A new export creates safe, skipped definitions. Reuploading the download
  // under the original project must recognize both the case and its suite.
  for (const [format, file, marker] of [
    ["cypress", "testimprint.cy.ts", "it.skip("],
    ["junit", "testimprint.junit.xml", "<skipped "],
    ["xunit", "testimprint.xunit.xml", 'result="Skip"'],
  ]) {
    await local(format);
    await preview();
    await label("Search changes").fill("refund");
    await action("Select visible pushes").click();
    await expect(dialog.getByText("0 to TestImprint · 2 to files · 1 required parent included")).toBeVisible();
    await review();
    await apply();
    const buffer = await download("Download " + file);
    assert(buffer.includes(marker) && buffer.includes("Offer a refund") && !buffer.includes("Guest orders"));
    await finish();
    await local(format, { name: file, mimeType: "text/plain", buffer });
    await preview();
    await expect(dialog.getByText("In sync", { exact: true })).toHaveCount(2);
    await action("Close sync").click();
  }

  const viewer = await prisma.user.create({ data: { email: "viewer@sync.test", password: "unused", workspace: workspace.name } });
  await prisma.workspaceMember.create({ data: { userId: viewer.id, workspaceId: workspace.id, role: "viewer" } });
  await context.addCookies([{ name: "session", value: await createSessionToken(viewer.id, workspace.id), url: origin }]);
  await page.goto(origin + "/dashboard/suites");
  await expect(page.getByRole("heading", { name: "Manage your test suites" })).toBeVisible();
  await expect(button("Sync")).toHaveCount(0);
  await page.getByRole("link", { name: /Checkout.*1 case/ }).click();
  await expect(cases.getByRole("link", { name: "Apply promo code" })).toBeVisible();
  await expect(button("Add case", cases)).toHaveCount(0);
  await expect(button("Remove case Apply promo code", cases)).toHaveCount(0);
  await page.goto(origin + "/dashboard/test-cases");
  await expect(page.getByRole("heading", { name: "Manage your test cases" })).toBeVisible();
  await expect(button("Sync")).toHaveCount(0);
  assert(logs.includes("[fixture] POST Offer a refund") && logs.includes("[fixture] POST Returns"));
  assert(!logs.includes("[fixture] Unexpected provider request"));
  assert.deepEqual(errors, [], "Unexpected browser errors");
  console.log("Isolated sync UI passed.");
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
