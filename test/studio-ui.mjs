import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chromium, expect } from "playwright/test";
import { screenshotDirectory } from "./fixtures/screenshots.mjs";

// Run after npm run build. The API, authentication, and persistence are real;
// all data and artifacts belong to a disposable test instance.
const directory = await mkdtemp(join(tmpdir(), "testimprint-studio-"));
const database = join(directory, "test.db");
Object.assign(process.env, {
  DATABASE_URL: `file:${database}`, AUTH_SECRET: "isolated-ui-auth-secret-at-least-32-characters",
  ENVIRONMENT_SECRET_KEY: "isolated-ui-environment-secret-at-least-32-characters", NODE_ENV: "test", CHECKPOINT_DISABLE: "1",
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
const stub = join(directory, "provider.mjs");
const display = join(directory, "catalog.json");
const build = "fixture-build-1";
const packageToInstall = { build: "fixture-build-2", sha256: "a".repeat(64), action: "apply", compatible: true };
await writeFile(display, JSON.stringify({
  current: build, previous: "fixture-build-0", available: [packageToInstall], history: [], updatedAt: new Date().toISOString(),
}));
// All inference stays in process. The mock uses the same transport boundary as the provider API.
await writeFile(stub, `
const step = { instruction: "Visit the cart", expectedResult: "The basket total appears" };
const replies = {
  RunAnswer: { answer: "The checkout step exceeded its timeout.", evidence: ["The first step timed out."], nextStep: "Review the checkout timing." },
  RequirementsToTests: { cases: [{ title: "Check basket total", steps: [step] }], warnings: [] },
  ManualPreview: { steps: [step], warnings: [] },
  CoverageGaps: { gaps: [{ title: "Boundary behavior", reason: "Missing negative totals", related: [1] }] },
  ManualToAutomation: { steps: [{ action: "expectText", label: "Total", value: null }], warnings: [] },
};
const native = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url || input);
  if (url.origin === process.env.PUBLIC_APP_URL) return native(input, init);
  if (url.href !== "http://fixture.invalid/v1/chat/completions") throw Error("External fetch blocked");
  const body = JSON.parse(init.body);
  const content = JSON.stringify(replies[body.response_format.json_schema.name]);
  return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 20, completion_tokens: 10 } });
};
`);
const child = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(stub).href, "src/server/start.ts"], { env: {
  ...process.env, TESTIMPRINT_BUILD: build, TESTIMPRINT_UPDATE_CATALOG: display, AI_PROVIDER: "ollama", AI_MODEL: "fixture-model",
  OLLAMA_BASE_URL: "http://fixture.invalid", OLLAMA_API_KEY: "fake-fixture-key", OPENAI_API_KEY: "", RESEND_API_KEY: "",
  PORT: String(port), PUBLIC_APP_URL: origin, NODE_ENV: "production",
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
  const output = await screenshotDirectory("studio");

  await context.addCookies([{ name: "session", value: token, url: origin }]);
  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  const combo = name => page.getByRole("combobox", { name, exact: true });
  const owner = { userId: user.id, workspaceId: workspace.id };

  const heading = name => page.getByRole("heading", { name, exact: true });
  const openTab = async (tab, name) => {
    await page.goto(origin + "/dashboard/studio?tab=" + tab);
    await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
  };
  const capture = async name => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth), {
      message: "Unexpected horizontal overflow in " + name,
    }).toBeLessThanOrEqual(2);
    await page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
  };
  const mobile = async name => {
    await page.setViewportSize({ width: 390, height: 844 });
    await capture(name + "-mobile");
    await page.setViewportSize({ width: 1440, height: 1000 });
  };
  const { getCurrentTestCaseDefinition } = await import("../src/server/definitions.ts");
  const reviewer = await prisma.user.create({ data: {
    name: "QA Reviewer", workspace: "Workflow", email: "review@workflow.test", password: "unused",
  } });
  await prisma.workspaceMember.create({ data: { userId: reviewer.id, workspaceId: workspace.id, role: "editor" } });
  const release = await prisma.release.create({ data: { ...owner, name: "Basket release" } });
  const plan = await prisma.testPlan.create({ data: { ...owner, name: "Basket smoke", releaseId: release.id } });
  await prisma.requirement.create({ data: { ...owner, releaseId: release.id, key: "REQ1",
    title: "Basket behavior", description: "A guest can view the cart total." } });
  const cases = [];
  for (const title of ["Guest checkout", "Signed-in checkout"]) {
    const item = await prisma.testCase.create({ data: { ...owner, title, qaseCaseId: cases.length + 1,
      externalId: "qase:SHOP:" + (cases.length + 1),
      steps: { create: { position: 0, instruction: "Open cart", expectedResult: "Total" } },
    } });
    const { definitionSnapshot, definitionHash } = await getCurrentTestCaseDefinition(prisma, workspace.id, item.id);
    await prisma.testPlanCase.create({ data: { testCaseId: item.id, testPlanId: plan.id,
      status: "untested", definitionHash, definitionSnapshot } });
    cases.push(item);
  }

  await openTab("board", "QA board");
  await button("+ New task").click();
  await label("Task title").fill("Review basket");
  await combo("Linked case").selectOption(cases[0].id);
  await combo("Assignee").selectOption(reviewer.id);
  await combo("Priority").selectOption("high");
  await label("Due date").fill("2027-05-01");
  await button("Save task").click();
  await button("Edit Review basket").click();
  await label("Task title").fill("Verify basket");
  await combo("Status").selectOption("Done");
  await button("Save task").click();
  await expect(button("Edit Verify basket")).toBeVisible();
  await expect(page.getByText("0 open · 1 done")).toBeVisible();
  await combo("Filter by assignee").selectOption(user.id);
  await expect(button("Edit Verify basket")).toHaveCount(0);
  await combo("Filter by assignee").selectOption("");
  await button("Balance plan work").click();
  await combo("Test plan").selectOption(plan.id);
  await button("Preview assignments").click();
  await expect(button("Assign 2 cases")).toBeVisible();
  const assigned = () => prisma.testPlanCase.count({ where: { testPlanId: plan.id, assigneeId: { not: null } } });
  assert.equal(await assigned(), 0);
  await capture("board");
  await mobile("board");
  await button("Assign 2 cases").click();
  await expect(page.getByText("Assigned 2 cases.")).toBeVisible();
  assert.equal(await assigned(), 2);
  await page.reload();
  await expect(button("Edit Verify basket")).toBeVisible();

  await openTab("overview", "My dashboard");
  await button("Customize").click();
  await button("Move Case library later").click();
  await combo("Case library width").selectOption("3");
  await button("Save layout").click();
  await expect(button("Customize")).toBeVisible();
  await page.reload();
  await button("Customize").click();
  await expect(combo("Case library width")).toHaveValue("3");
  await expect(button("Move Work queue earlier")).toBeDisabled();
  await capture("widgets");
  await mobile("widgets");

  await openTab("ai", "AI Studio");
  await expect(heading("Draft cases from a specification")).toBeVisible();
  await page.getByLabel(/Open text locally/).setInputFiles({
    name: "criteria.md", mimeType: "text/markdown", buffer: Buffer.from("The guest sees the basket total before checkout."),
  });
  await expect(page.getByRole("textbox", { name: "Requirements or acceptance criteria" })).toHaveValue(/guest sees/);
  await button("Generate suggestions").click();
  await expect(label("Title")).toHaveValue("Check basket total");
  await label("Title").fill("Basket total for guest");
  await capture("suggestion");
  await mobile("suggestion");
  await button("Approve & save draft").click();
  await expect(page.getByRole("link", { name: /Basket total for guest/ })).toBeVisible();
  assert.equal(await prisma.testCase.count({ where: { ...owner, status: "draft", title: "Basket total for guest" } }), 1);
  await button("Coverage gaps").click();
  await button("Analyze coverage").click();
  await expect(heading("Boundary behavior")).toBeVisible();
  await expect(page.getByRole("link", { name: /Related ·/ })).toHaveCount(1);
  await button("Manual to automation").click();
  await combo("Manual case").selectOption(cases[0].id);
  await button("Pytest · Python").click();
  await button("Generate proposal").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"), button("Download test_manual.py").click(),
  ]);
  assert.equal(download.suggestedFilename(), "test_manual.py");
  await expect(page.getByText(/page\.goto\(os\.environ/)).toBeVisible();
  await mobile("automation-proposal");
  await button("Usage & budgets").click();
  await expect(page.getByRole("row", { name: /fixture-model/ })).toBeVisible();
  await label("Tokens").fill("60000");
  await label("Ollama / local input rate").fill("0");
  await label("Ollama / local output rate").fill("0");
  await button("Save limits & rates").click();
  await expect(page.getByText("Saved · revision 1")).toBeVisible();
  await capture("usage");
  await mobile("usage");

  await page.goto(origin + "/dashboard/test-cases");
  await label("Select all cases on this page").check();
  await button("AI cleanup").click();
  const dialog = page.getByRole("dialog", { name: /AI cleanup .* 3 selected/ });
  await button("Generate previews for 3 cases", dialog).click();
  await expect(dialog.getByText("1 of 3 reviewed or ready")).toBeVisible();
  await dialog.getByLabel("Title", { exact: true }).fill("Reviewed basket");
  await button("Next", dialog).click();
  await button("Skip", dialog).click();
  await button("Confirm skip", dialog).click();
  await button("Previous", dialog).click();
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue("Reviewed basket");
  await capture("bulk-review");
  await mobile("bulk-review");
  await button("Approve & save draft", dialog).click();
  await expect(dialog.getByText(/1 saved · 1 skipped/)).toBeVisible();
  await button("Close", dialog).click();
  await button("Discard & close", dialog).click();
  await expect(dialog).toHaveCount(0);
  assert.equal(await prisma.testCase.count({ where: { ...owner, title: "Reviewed basket", externalId: null } }), 1);

  await openTab("automation", "Automation Studio");
  const tools = page.getByRole("navigation", { name: "Automation tools" });
  await expect(heading("Compare a checkout")).toBeVisible();
  await capture("repository");
  await mobile("repository");
  for (const [name, title] of [
    ["API mocks", "New mock response"], ["Contracts", "Compare OpenAPI contracts"], ["Email & SMS", "Test inbox"],
    ["Compare runs", "Compare environments"], ["Dependencies", "Flow dependencies"],
  ]) {
    await button(name, tools).click();
    await expect(heading(title)).toBeVisible();
    if (name === "API mocks") {
      await label("Name").fill("Basket response");
      await button("Create mock").click();
      await button("Test response").click();
      await expect(page.getByText(/Basket response · HTTP 200/)).toBeVisible();
    }
    await mobile(name.replace(/\W+/g, "-").toLowerCase());
  }

  await openTab("reports", "Release reports");
  await expect(combo("Release")).toHaveValue(release.id);
  await expect(heading("Coverage gaps")).toBeVisible();
  await expect(page.getByText("REQ1 · Basket behavior")).toBeVisible();
  await expect(page.getByText("0 of 2 checks passed")).toBeVisible();
  await capture("reports");
  await mobile("reports");
  await combo("Link lifetime").selectOption("1");
  await button("Create link").click();
  const url = await page.getByLabel(/Copy now/).inputValue();
  assert.ok(url.startsWith(origin + "/brief#"));
  const brief = await context.newPage();
  await brief.goto(url);
  await expect(brief.getByText("0 of 2 checks passed")).toBeVisible();
  await expect(brief.getByText("REQ1 · Basket behavior")).toHaveCount(0);
  await button("Revoke link").click();
  await expect(button("Revoke link")).toHaveCount(0);
  await brief.reload();
  await expect(brief.getByRole("alert")).toHaveText(/revoked/);
  await brief.close();

  await openTab("admin", "Workspace controls");
  await expect(heading("Current usage")).toBeVisible();
  await label("Maximum test cases").fill("70");
  await label("Maximum artifact storage (MiB)").fill("80");
  await label("Maximum retention (days)").fill("45");
  await button("Save limits").click();
  await expect(page.getByText("Limits saved.")).toBeVisible();
  await page.reload();
  await expect(label("Maximum test cases")).toHaveValue("70");
  await expect(label("Maximum retention (days)")).toHaveValue("45");
  await capture("limits");
  await mobile("limits");
  const controls = page.getByRole("navigation", { name: "Workspace controls" });
  await button("Projects", controls).click();
  await expect(heading("New project workspace")).toBeVisible();
  await button("Directory roles", controls).click();
  await expect(heading("Directory roles")).toBeVisible();
  await button("Appliance updates", controls).click();
  await expect(page.getByText(build, { exact: true })).toBeVisible();
  await button("Request update").click();
  await button("Confirm request").click();
  await expect(page.getByText(/recorded. Share the receipt/)).toBeVisible();
  assert.equal(await prisma.labRecord.count({ where: { workspaceId: workspace.id, kind: "appliance-update-request" } }), 1);
  await capture("updates");
  await mobile("updates");
  await button("Audit log", controls).click();
  await label("Action").fill("appliance.request");
  await button("Apply filters").click();
  await expect(page.getByText("appliance.request", { exact: true })).toBeVisible();
  await expect(page.getByText("ai.budget", { exact: true })).toHaveCount(0);
  const [csv] = await Promise.all([page.waitForEvent("download"), button("Export filtered CSV").click()]);
  const events = await readFile(await csv.path(), "utf8");
  assert.match(events, /appliance\.request/);
  assert.doesNotMatch(events, /ai\.budget/);
  await mobile("audit");
  const runSource = await prisma.flow.create({ data: { ...owner, name: "Checkout timing", steps: "[]" } });
  const failedRun = await prisma.run.create({ data: {
    ...owner, flowId: runSource.id, status: "failed", targetUrl: "https://sample.invalid", duration: 5400,
    stepResults: { create: { stepIndex: 0, stepId: "first", action: "click", selector: "#next", status: "failed", errorMessage: "Timeout" } },
  } });
  const assistant = page.getByRole("dialog", { name: "AI assistant" });
  await button("AI assistant").click();
  await expect(assistant).toBeVisible();
  await expect(assistant).toContainText("fixture-model");
  await assistant.getByRole("combobox", { name: "Failed run" }).selectOption(failedRun.id);
  await assistant.getByLabel(/Question/).fill("What should I check?");
  await button("Ask assistant", assistant).click();
  await expect(assistant).toContainText("The checkout step exceeded its timeout.");
  await capture("assistant");
  await mobile("assistant");
  await button("Summarize a run", assistant).click();
  await assistant.getByRole("combobox", { name: "Completed run" }).selectOption(failedRun.id);
  await button("Generate summary", assistant).click();
  await expect(assistant.getByRole("heading", { name: "Run summary" })).toBeVisible();
  const previousCount = await prisma.testCase.count({ where: owner });
  await button("Generate tests", assistant).click();
  await assistant.getByLabel("Requirements or acceptance criteria").fill("Check basket totals for guests.");
  await button("Preview tests", assistant).click();
  await expect(assistant.getByLabel("Title", { exact: true })).toHaveValue("Check basket total");
  assert.equal(await prisma.testCase.count({ where: owner }), previousCount);
  await assistant.getByLabel("Title", { exact: true }).fill("Assistant draft for guest");
  await button("Approve & save draft", assistant).click();
  await expect(assistant).toContainText("Saved a separate draft");
  assert.equal(await prisma.testCase.count({ where: { ...owner, title: "Assistant draft for guest", status: "draft" } }), 1);
  await page.keyboard.press("Escape");
  await expect(assistant).toHaveCount(0);
  console.log("Navbar assistant UI passed for failure questions, summaries, reviewed drafts, mobile layout and Escape.");
  assert.deepEqual(errors, []);
  console.log("Studio UI passed for team tasks, workload balancing, dashboard, reports and revocation, AI drafts, automation, budgets, updates, filtered audit export, workspace controls and mobile widths.");
} catch (error) {
  console.error(logs.slice(-1600));
  const active = browser?.contexts()[0]?.pages()[0];
  if (active) console.error((await active.locator("body").innerText().catch(() => "")).slice(-1200));
  throw error;
} finally {
  await browser?.close();
  child.kill("SIGTERM");
  await childExited;
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
