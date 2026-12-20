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
const directory = await mkdtemp(join(tmpdir(), "testimprint-integrations-"));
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
const child = spawn(process.execPath, ["--import", "tsx", "--import", "./test/fixtures/providers-fixture.mjs", "src/server/start.ts"], { env: {
  ...process.env, TESTIMPRINT_PROVIDER_FIXTURE: "1", PORT: String(port), PUBLIC_APP_URL: origin, NODE_ENV: "production",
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
  const output = await screenshotDirectory("integrations");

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

  await page.goto(origin + "/dashboard/settings?tab=integrations");
  const tracker = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Defect tracking" }) });
  await button("Connect issue tracker").click();
  await label("Connection name").fill("Storefront defects");
  await label("Tracker").selectOption("clickup");
  await label("List ID").fill("901234567890");
  await label("Reopen status (optional)").fill("To Do");
  await capture(tracker, "clickup-setup");
  await label("API token").fill("fixture-clickup-secret");
  await button("Save issue tracker").click();
  await button("Test access", tracker).click();
  await expect(tracker.getByText(/Connected to Checkout defects/)).toBeVisible();
  await capture(tracker, "clickup-verified");

  const qase = page.getByRole("article", { name: "Qase", exact: true });
  await button("Connect Qase").click();
  await label("Qase project code").fill("shop");
  await capture(qase, "qase-setup");
  await label("Qase API token").fill("fixture-qase-secret");
  await button("Verify and save").click();
  await expect(qase.getByText("Storefront", { exact: true })).toBeVisible();
  await button("Test Qase access").click();
  await expect(qase.getByText("Project access verified.")).toBeVisible();
  await capture(qase, "qase-verified");
  await button("Disable Qase").click();
  await button("Enable Qase").click();
  await expect(button("Disable Qase")).toBeEnabled();
  await button("Edit Qase").click();
  await expect(label("Qase API token")).toHaveValue("");
  await button("Cancel", qase).click();
  await qase.getByRole("link", { name: "Import test cases from Qase" }).click();

  const dialog = page.getByRole("dialog", { name: "Import test cases" });
  await expect(dialog).toBeVisible();
  await expect(label("Source type")).toHaveValue("qase");
  const replace = dialog.getByRole("checkbox", { name: "Replace matching test cases" });
  const selectPage = dialog.getByRole("checkbox", { name: "Select page", exact: true });
  const selectCase = id => label("Select SHOP-" + id);
  const selected = count => expect(dialog.getByText(count + " selected", { exact: true })).toBeVisible();
  const clearSelection = button("Clear selection", dialog);
  const pageSize = label("Rows per page");
  const qasePanel = dialog.locator(":scope > div");
  await expect(replace).not.toBeChecked();
  await expect(pageSize).toHaveValue("20");

  // Selecting the first page must leave the next page fully usable.
  await selectPage.check();
  await selected(20);
  await expect(selectCase(20)).toBeChecked();
  await button("Next page", dialog).click();
  await expect(selectCase(21)).toBeEnabled();
  await expect(selectPage).not.toBeChecked();
  await selectPage.check();
  await selected(40);
  await expect(selectCase(40)).toBeChecked();
  await selectPage.uncheck();
  await selected(20);
  await expect(selectCase(21)).not.toBeChecked();
  await selectPage.check();
  await selected(40);
  await button("Review selection", dialog).click();
  await expect(selectCase(1)).toBeChecked();
  await button("Next page", dialog).click();
  await expect(selectCase(21)).toBeChecked();
  await button("Remove this page", dialog).click();
  await selected(20);
  await expect(selectCase(1)).toBeChecked();
  await button("Back to results", dialog).click();
  await expect(selectCase(21)).not.toBeChecked();
  await selectPage.check();
  await selected(40);
  await button("Previous page", dialog).click();
  await expect(selectCase(1)).toBeChecked();
  await expect(selectPage).toBeChecked();
  await clearSelection.click();
  await expect(selectCase(1)).not.toBeChecked();
  await expect(button("Import selected cases", dialog)).toBeDisabled();

  await selectCase(3).check();
  await expect(selectPage).toBeChecked({ indeterminate: true });
  await selectCase(7).click({ modifiers: ["Shift"] });
  await selected(5);
  await expect(selectCase(2)).not.toBeChecked();
  await expect(selectCase(5)).toBeChecked();
  await expect(selectCase(8)).not.toBeChecked();
  await capture(qasePanel, "qase-import");
  await pageSize.selectOption("50");
  await expect(selectCase(50)).toBeEnabled();
  await expect(selectCase(5)).toBeChecked();
  await selectPage.check();
  await selected(50);
  await pageSize.selectOption("100");
  await expect(selectCase(100)).toBeEnabled();
  await expect(selectPage).toBeChecked({ indeterminate: true });
  await selectPage.check();
  await selected(100);
  await clearSelection.click();
  await expect(selectCase(100)).not.toBeChecked();

  // Select all is scoped to the applied search and preserves unrelated choices.
  await selectCase(1).check();
  await label("Search Qase cases").fill("refund");
  await button("Search", dialog).click();
  await button("Select all 1 result", dialog).click();
  await selected(2);
  await button("Review selection", dialog).click();
  await expect(selectCase(1)).toBeChecked();
  await expect(selectCase(21)).toBeChecked();
  await selectCase(21).click();
  await expect(selectCase(21)).toHaveCount(0);
  await selected(1);
  await button("Back to results", dialog).click();
  await expect(selectCase(21)).not.toBeChecked();
  await button("Import selected cases", dialog).click();
  const complete = page.getByRole("dialog", { name: "Import complete" });
  await expect(complete.getByText("1 created", { exact: true })).toBeVisible();
  await button("Done", complete).click();
  await expect(page).toHaveURL(origin + "/dashboard/test-cases");
  await expect(dialog).toBeHidden();
  const checkout = page.getByRole("link", { name: /Guest checkout accepts a valid discount/ });
  await expect(checkout).toBeVisible();
  assert.equal(await prisma.testCase.count({ where: { workspaceId: workspace.id } }), 1);
  await button("Import").click();
  await dialog.getByRole("button", { name: /^Import from Qase/ }).click();
  await expect(label("Source type")).toHaveValue("qase");
  await expect(selectCase(1)).toBeDisabled();
  await selectPage.check();
  await expect(selectCase(1)).not.toBeChecked();
  await expect(selectCase(2)).toBeChecked();
  await selected(19);
  await replace.check();
  await expect(selectCase(1)).toBeEnabled();
  await selectCase(1).check();
  await selected(20);
  await replace.uncheck();
  await expect(selectCase(1)).not.toBeChecked();
  await selected(19);
  await button("Cancel", dialog).click();

  // Exercise the browser file picker and actual downloads alongside a connected case.
  const spec = {
    name: "payments.spec.js", mimeType: "text/javascript",
    buffer: Buffer.from(`
      import { test } from "@playwright/test";
      test.describe("Wallet payments", () => {
        test("Pay with a saved card", async () => {
          await test.step("Choose a saved card", async () => {});
          await test.step("Confirm payment", async () => {});
        });
        test("Cancel a pending payment", async () => {});
      });
    `),
  };
  async function previewSpec(file) {
    await button("Import").click();
    await label("Source type").selectOption("playwright");
    await label("Test files").setInputFiles(file);
    await expect(dialog.getByText(/Wallet payments · 2 steps/)).toBeVisible();
  }
  const payment = dialog.getByRole("checkbox", { name: /Pay with a saved card/ });
  const otherPayment = dialog.getByRole("checkbox", { name: /Cancel a pending payment/ });
  const importSelected = button("Import selected cases", dialog);
  const workspaceCases = { workspaceId: workspace.id };
  await previewSpec(spec);
  await expect(dialog.getByText("2 of 2 selected")).toBeVisible();
  await expect(payment).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /Keep suite structure/ })).toBeChecked();
  await otherPayment.uncheck();
  await expect(dialog.getByText("1 of 2 selected")).toBeVisible();
  // Measure the scrollable panel itself, not just the full-screen backdrop.
  await capture(dialog.locator(":scope > div"), "playwright-preview");
  assert.equal(await prisma.testCase.count({ where: workspaceCases }), 1, "Preview must not persist cases");
  await importSelected.click();
  await expect(complete.getByText("1 created", { exact: true })).toBeVisible();
  await expect(complete.getByText("1 suite created")).toBeVisible();
  await button("Done", complete).click();
  await expect(page.getByRole("link", { name: /Pay with a saved card/ })).toBeVisible();
  assert.equal(await prisma.testCase.count({ where: workspaceCases }), 2);
  const savedPayment = await prisma.testCase.findFirstOrThrow({
    where: { ...workspaceCases, title: "Pay with a saved card" },
    include: { suite: true, steps: { orderBy: { position: "asc" } } },
  });
  assert.equal(savedPayment.suite.name, "Wallet payments");
  assert.deepEqual(savedPayment.steps.map(step => step.instruction), ["Choose a saved card", "Confirm payment"]);

  await previewSpec(spec);
  await expect(payment).toBeDisabled();
  await expect(payment).not.toBeChecked();
  await expect(otherPayment).toBeChecked();
  await expect(dialog.getByText("Already imported")).toBeVisible();
  await button("Cancel", dialog).click();

  async function exportPayment(format, extension) {
    await button("Export").click();
    const exporter = page.getByRole("dialog", { name: "Export test cases" });
    await label("Export format").selectOption(format);
    await label("Select suite").selectOption({ label: "Wallet payments" });
    await expect(exporter.getByText(/skipped test templates/)).toBeVisible();
    if (format === "pytest") await capture(exporter.locator(":scope > div"), "pytest-export");
    const download = page.waitForEvent("download");
    await button("Export", exporter).click();
    const file = await download;
    const name = file.suggestedFilename();
    assert(name.endsWith(extension), "Unexpected download name " + name);
    const buffer = await readFile(await file.path());
    assert.match(buffer.toString(), /Pay with a saved card/);
    assert.doesNotMatch(buffer.toString(), /Guest checkout accepts a valid discount|Cancel a pending payment/);
    return { name, buffer };
  }
  const python = await exportPayment("pytest", ".py");
  assert.match(python.buffer.toString(), /@pytest\.mark\.skip\(/);
  assert.match(python.buffer.toString(), /Choose a saved card[\s\S]*Confirm payment/);
  const exported = await exportPayment("playwright", ".spec.js");
  assert.match(exported.buffer.toString(), /test\.skip\(/);
  await previewSpec({ ...exported, mimeType: spec.mimeType });
  await expect(dialog.getByText("0 of 1 selected")).toBeVisible();
  await expect(importSelected).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /Allow replacing matching cases/ }).check();
  await payment.check();
  await expect(dialog.getByText(/replace 1 existing case/)).toBeVisible();
  await capture(dialog.locator(":scope > div"), "playwright-reimport");
  await importSelected.click();
  await expect(complete.getByText("1 replaced", { exact: true })).toBeVisible();
  await button("Done", complete).click();
  assert.equal(await prisma.testCase.count({ where: workspaceCases }), 2, "Reimport must update the same record");
  const roundTrip = await prisma.testCase.findUniqueOrThrow({
    where: { id: savedPayment.id }, include: { steps: { orderBy: { position: "asc" } } },
  });
  assert.equal(roundTrip.suiteId, savedPayment.suiteId);
  assert.deepEqual(roundTrip.steps.map(step => step.instruction), ["Choose a saved card", "Confirm payment"]);
  console.log("Case file UI passed for Playwright import, duplicate handling, pytest export and Playwright round-trip.");

  await checkout.click();
  const results = page.getByRole("region", { name: "Qase results" });
  await expect(results.getByText("SHOP-1")).toBeVisible();
  await button("+ Record Manual Result").click();
  await button("Passed").click();
  await page.getByPlaceholder("Notes (optional)").fill("local-only-fixture-note");
  await button("Save Result").click();
  const run = label("Qase run ID");
  await run.fill("0");
  await expect(button("Review publication")).toBeDisabled();
  await run.fill("42");
  await button("Review publication").click();
  await expect(results.getByText("Publish SHOP-1 to Qase run #42?")).toBeVisible();
  await expect(results).not.toContainText("local-only-fixture-note");
  await capture(results, "qase-confirm");
  assert(!logs.includes("[fixture] Qase delivery"));
  await button("Publish to Qase").click();
  await expect(results.getByText("Sent to run #42")).toBeVisible();
  await expect(button("Review publication")).toBeDisabled();
  await capture(results, "qase-sent");
  await page.reload();
  await run.fill("42");
  await expect(button("Review publication")).toBeDisabled();

  // Losing the remote acknowledgement must not offer a second send.
  await run.fill("43");
  await button("Review publication").click();
  await button("Publish to Qase").click();
  await expect(results.getByText("Delivery unknown for run #43")).toBeVisible();
  await expect(button("Review publication")).toBeDisabled();

  const viewer = await prisma.user.create({ data: { email: "viewer@integration.test", password: "unused", workspace: workspace.name } });
  await prisma.workspaceMember.create({ data: { userId: viewer.id, workspaceId: workspace.id, role: "viewer" } });
  await context.addCookies([{ name: "session", value: await createSessionToken(viewer.id, workspace.id), url: origin }]);
  await page.reload();
  await expect(results.getByText("Sent to run #42")).toBeVisible();
  await expect(button("Review publication")).toHaveCount(0);
  await page.goto(origin + "/dashboard/test-cases");
  await button("Import").click();
  await label("Source type").selectOption("qase");
  await expect(dialog.getByText(/Importing cases requires/)).toBeVisible();
  await expect(button("Import selected cases")).toHaveCount(0);
  await page.goto(origin + "/dashboard/settings?tab=integrations");
  await expect(qase.getByText("Storefront", { exact: true })).toBeVisible();
  await expect(button("Edit Qase")).toHaveCount(0);
  await expect(qase.getByRole("link", { name: "Import test cases from Qase" })).toHaveCount(0);
  await expect(button("Connect issue tracker")).toHaveCount(0);

  // Keep the full-project run separate from the publication and permissions fixtures.
  const connection = await prisma.qaseConnection.findUniqueOrThrow({
    where: { workspaceId: workspace.id }, select: { code: true, title: true, encryptedToken: true },
  });
  const bulk = await prisma.workspace.create({ data: {
    name: "Bulk import", slug: "ui-bulk-import", ownerId: user.id,
    members: { create: { userId: user.id, role: "owner" } },
    qaseConnection: { create: connection },
  } });
  await context.addCookies([{ name: "session", value: await createSessionToken(user.id, bulk.id), url: origin }]);
  await page.goto(origin + "/dashboard/test-cases?import=qase");
  await button("Select all 836 results", dialog).click();
  await selected(836);
  await expect(selectPage).toBeChecked();
  await expect(selectCase(1)).toBeChecked();
  await button("Next page", dialog).click();
  await expect(selectCase(21)).toBeChecked();
  await capture(qasePanel, "qase-bulk");
  await selectCase(21).uncheck();
  await selected(835);
  await expect(selectPage).toBeChecked({ indeterminate: true });
  await selectCase(21).check();
  await selected(836);
  assert.equal(await prisma.testCase.count({ where: { workspaceId: bulk.id } }), 0);
  await importSelected.click();
  await expect(complete.getByText("836 created", { exact: true })).toBeVisible({ timeout: 90_000 });
  await button("Done", complete).click();
  const imported = await prisma.testCase.findMany({
    where: { workspaceId: bulk.id }, orderBy: { qaseCaseId: "asc" }, select: { qaseCaseId: true, _count: { select: { steps: true } } },
  });
  assert.deepEqual(imported.map(row => row.qaseCaseId), Array.from({ length: 836 }, (_, index) => index + 1));
  assert(imported.every(row => row._count.steps === 2), "Every selected case must preserve both steps");
  assert.equal(await prisma.testCase.count({ where: workspaceCases }), 2);
  console.log("Qase bulk UI passed for 836 imported cases, page and range selection, filtered results, mobile layout and workspace isolation.");

  // Import a nested case, then drop only its depth metadata to reproduce a legacy import.
  const { encryptSecret } = await import("../src/server/secret-crypto.ts");
  const stepsWorkspace = await prisma.workspace.create({ data: {
    name: "Step review", slug: "ui-step-review", ownerId: user.id,
    members: { create: [{ userId: user.id, role: "owner" }, { userId: viewer.id, role: "viewer" }] },
    qaseConnection: { create: connection },
    activeAiProvider: "openai",
    aiProviders: { create: { provider: "openai", model: "gpt-4o-mini", encryptedApiKey: encryptSecret("fixture-ai-secret") } },
  } });
  const ownerToken = await createSessionToken(user.id, stepsWorkspace.id);
  const nestedImport = await fetch(origin + "/api/qase/import", {
    method: "POST", headers: { "Content-Type": "application/json", Cookie: "session=" + ownerToken },
    body: JSON.stringify({ code: "SHOP", caseIds: [846] }),
  });
  assert.equal(nestedImport.status, 200);
  assert.equal((await nestedImport.json()).created, 1);
  const reviewCases = { workspaceId: stepsWorkspace.id };
  const ordered = { steps: { orderBy: { position: "asc" } } };
  const loadSource = () => prisma.testCase.findFirstOrThrow({ where: { ...reviewCases, qaseCaseId: 846 }, include: ordered });
  const source = await loadSource();
  assert.deepEqual(source.steps.map(step => step.qaseDepth), [0, 1, ...Array(17).fill(0), 0, 1, 2, 2, 2]);
  await prisma.testCaseStep.updateMany({ where: { testCaseId: source.id }, data: { qaseDepth: null } });
  const sourceUrl = origin + "/dashboard/test-cases/" + source.id;
  const stepsRegion = page.getByRole("region", { name: "Qase steps" });
  const checks = stepsRegion.getByText("17 checks", { exact: true });
  const repeated = 'Expect "poll toBe"';
  const expandedChecks = stepsRegion.locator("details[open] ol").getByText(repeated, { exact: true });
  await context.addCookies([{ name: "session", value: await createSessionToken(viewer.id, stepsWorkspace.id), url: origin }]);
  await page.goto(sourceUrl);
  await checks.click();
  await expect(expandedChecks).toHaveCount(17);
  await expect(button("Restore nesting")).toHaveCount(0);
  await expect(button("Draft manual steps")).toHaveCount(0);

  await context.addCookies([{ name: "session", value: ownerToken, url: origin }]);
  await page.goto(sourceUrl);
  await expect(stepsRegion.getByText("Automation detected")).toBeVisible();
  await expect(stepsRegion.getByText("24 steps", { exact: true })).toBeVisible();
  const setup = stepsRegion.locator("summary").filter({ hasText: "Setup" });
  const teardown = stepsRegion.locator("summary").filter({ hasText: "Teardown" });
  await expect(setup).toBeVisible();
  await expect(teardown).toBeVisible();
  await expect(checks).toBeVisible();
  await expect(expandedChecks).toHaveCount(0);
  await capture(stepsRegion, "qase-legacy-steps");
  await setup.click();
  await expect(stepsRegion.getByText("beforeEach hook", { exact: true })).toBeVisible();
  await checks.click();
  await expect(expandedChecks).toHaveCount(17);
  await button("All steps", stepsRegion).click();
  await expect(stepsRegion.getByText(repeated, { exact: true })).toHaveCount(17);
  await expect(stepsRegion.getByText("afterEach hook", { exact: true })).toBeVisible();
  await button("Grouped", stepsRegion).click();
  assert((await loadSource()).steps.every(step => step.qaseDepth === null), "Grouping legacy steps must be read-only");

  const restoreResponse = page.waitForResponse(response => response.request().method() === "POST" &&
    response.url() === origin + "/api/qase/cases/" + source.id + "/restore-nesting");
  await button("Restore nesting").click();
  const restored = await restoreResponse;
  assert.equal(restored.status(), 200);
  assert.deepEqual((await restored.json()).steps.map(step => step.id), source.steps.map(step => step.id));
  await expect(stepsRegion.getByText("Original Qase nesting restored.")).toBeVisible();
  assert.deepEqual((await loadSource()).steps, source.steps, "Restoring depth must preserve every original step and ID");
  await page.reload();
  await expect(teardown).toBeVisible();
  await expect(button("Restore nesting")).toHaveCount(0);
  await teardown.click();
  const cleanup = stepsRegion.locator("details details").filter({ hasText: "afterEach hook" });
  await expect(cleanup.getByText('Expect "toHaveCount"', { exact: true })).toBeVisible();
  await capture(stepsRegion, "qase-restored-steps");
  await teardown.click();

  // The preview requires an explicit request. Editing it must not modify the source.
  await button("Draft manual steps").click();
  await expect(button("Generate preview")).toBeEnabled();
  await expect(stepsRegion.getByText("OpenAI", { exact: true })).toBeVisible();
  assert(!logs.includes("[fixture] Manual preview"));
  const previewResponse = page.waitForResponse(response => response.request().method() === "POST" &&
    response.url() === origin + "/api/test-cases/" + source.id + "/manual-preview");
  await button("Generate preview").click();
  assert.equal((await previewResponse).status(), 200);
  await expect(label("Instruction 1")).toHaveValue("Open the order history.");
  await expect(label("Expected result 1")).toHaveValue("The order list appears.");
  const draftTitle = "Review a refund in order history";
  const instruction = "Open the customer's order history.";
  const expectedResult = "The refunded order appears in the list.";
  await label("Draft title").fill(draftTitle);
  await label("Instruction 1").fill(instruction);
  await label("Expected result 1").fill(expectedResult);
  await capture(stepsRegion, "qase-manual-preview");
  assert.equal(await prisma.testCase.count({ where: reviewCases }), 1);
  await button("Save manual draft").click();
  const openDraft = page.getByRole("link", { name: "Open manual draft", exact: true });
  await expect(openDraft).toBeVisible();
  const draft = await prisma.testCase.findFirstOrThrow({ where: { ...reviewCases, title: draftTitle }, include: ordered });
  assert.notEqual(draft.id, source.id);
  assert.equal(draft.status, "draft");
  assert.equal(draft.qaseCaseId, null);
  assert.equal(draft.externalId, null);
  assert.deepEqual(draft.steps.map(step => [step.instruction, step.expectedResult, step.qaseDepth]), [
    [instruction, expectedResult, null], ["Select the refunded order.", "The order status is Refunded.", null],
  ]);
  assert.deepEqual(await loadSource(), source);
  assert.equal(await prisma.testCase.count({ where: reviewCases }), 2);
  await openDraft.click();
  await expect(page).toHaveURL(origin + "/dashboard/test-cases/" + draft.id);
  await expect(page.getByText(instruction, { exact: true })).toBeVisible();
  await expect(stepsRegion).toHaveCount(0);
  assert.equal(logs.match(/\[fixture\] Manual preview/g)?.length, 1);
  console.log("Qase steps UI passed for legacy grouping, read-only expansion, nesting recovery and reviewed manual drafts.");

  assert.equal(logs.match(/\[fixture\] Qase delivery/g)?.length, 2);
  assert(!logs.includes("[fixture] Unexpected provider request"));
  assert(!logs.includes("fixture-ai-secret"));
  assert(!logs.includes("fixture-clickup-secret") && !logs.includes("fixture-qase-secret"));
  assert.deepEqual(errors, [], "Unexpected browser errors");
  console.log("Isolated integrations UI passed for ClickUp, Qase import, manual results and publication receipts.");
} finally {
  await browser?.close();
  child.kill("SIGTERM");
  await childExited;
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
