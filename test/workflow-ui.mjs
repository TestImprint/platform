import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chromium, expect } from "playwright/test";
import { checkRecorderInspector } from "./workflow/recorder-inspector-ui.mjs";
import { checkAssetRecovery } from "./workflow/asset-recovery-ui.mjs";
import { checkAddons } from "./workflow/addons-ui.mjs";
import { checkSingleSignOn } from "./workflow/sso-ui.mjs";
import { checkWorkspaceInvitations } from "./workflow/workspace-invitation-ui.mjs";
import { checkWorkspacePermissions } from "./workflow/workspace-permissions-ui.mjs";
import { operatorId } from "./fixtures/workspace-ownership-fixture.mjs";
import { checkWorkspaceOwnership } from "./workflow/workspace-ownership-ui.mjs";
import { checkSoapEditor } from "./workflow/soap-ui.mjs";
import { checkSiteTour } from "./workflow/site-tour-ui.mjs";
import { checkCompactMode } from "./workflow/compact-ui.mjs";
import { checkAISettings } from "./workflow/ai-settings-ui.mjs";
import { checkGenerationDialog } from "./workflow/generation-dialog-ui.mjs";
import { checkSecurityPolicy } from "./workflow/security-policy-ui.mjs";
import { checkRunHistory } from "./workflow/run-history-ui.mjs";
import { checkFlowLibrary } from "./workflow/flow-library-ui.mjs";

// Run after npm run build. The API, authentication, and persistence are real;
// all data and artifacts belong to a disposable test instance.
const directory = await mkdtemp(join(tmpdir(), "testimprint-ui-"));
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
  TESTIMPRINT_SUPER_ADMIN_IDS: operatorId,
  RUN_QUEUE_WORKER_DISABLED: "1", SUITE_SCHEDULER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", ARTIFACT_RETENTION_DISABLED: "1",
  SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots"), MOBILE_APP_DIR: join(directory, "apps"), REDIS_URL: "",
  OTEL_EXPORTER_OTLP_ENDPOINT: "", OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "", ANTHROPIC_API_KEY: "",
  AI_PROVIDER: "", OPENAI_API_KEY: "", OPENROUTER_API_KEY: "", DEEPSEEK_API_KEY: "", AI_API_KEY: "",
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
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const output = process.env.UI_SCREENSHOT_DIR;
  if (output) await mkdir(output, { recursive: true });

  // Opening the app should replace the root entry, so Back leaves the app.
  await page.goto("about:blank");
  await page.goto(origin);
  await expect(page).toHaveURL(`${origin}/signin`);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Home" })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL("about:blank");

  await context.addCookies([{ name: "session", value: "invalid-session", url: origin }]);
  await page.goto(`${origin}/#pricing`);
  await expect(page).toHaveURL(`${origin}/signin`);
  await expect(page.getByRole("button", { name: "Sign In", exact: true })).toBeVisible();
  if (output) await page.screenshot({ path: join(output, "signin-desktop.png"), animations: "disabled" });
  // The appliance checks this document request before showing the form to off-network clients.
  await Promise.all([
    page.waitForRequest(request => request.isNavigationRequest() && request.url() === `${origin}/signup`),
    page.getByRole("link", { name: "Sign up", exact: true }).click(),
  ]);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Home" })).toHaveCount(0);

  await context.addCookies([{ name: "session", value: token, url: origin }]);
  await page.goto(origin);
  await expect(page).toHaveURL(`${origin}/dashboard`);
  await expect(page.getByRole("link", { name: "TestImprint", exact: true })).toHaveAttribute("href", "/dashboard");
  await page.getByRole("heading", { name: "Welcome to TestImprint. Let's run your first test." }).waitFor();
  await page.getByRole("button", { name: "Open Cloud Recorder", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Run your test", exact: true }).isDisabled(), true);
  await page.waitForFunction(() => [...document.querySelectorAll("main [style]")].filter((element) => element.style.opacity).every((element) => Number(getComputedStyle(element).opacity) >= 0.99));
  if (output) await page.screenshot({ path: join(output, "onboarding-desktop.png"), fullPage: true });
  await checkSiteTour({ page, origin, output });
  await checkCompactMode({ page, origin, output });
  await checkAISettings({ page, origin, output });
  await checkGenerationDialog({ browser });

  // Demo flows do not count toward activation, but the workspace is no longer empty.
  const tryDemo = page.getByRole("button", { name: "Try with demo data", exact: true });
  const clearDemo = page.getByRole("button", { name: "Clear demo data", exact: true });
  await tryDemo.click();
  await expect(clearDemo).toBeVisible();
  await expect(tryDemo).toHaveCount(0);
  await clearDemo.click();
  await expect(tryDemo).toBeVisible();
  await expect(clearDemo).toHaveCount(0);

  const flow = await prisma.flow.create({ data: { name: "Checkout smoke", source: "web", steps: JSON.stringify([{ id: "assert", action: "assert", selector: "#success" }]), userId: user.id, workspaceId: workspace.id } });
  const cluster = await prisma.failureCluster.create({ data: { workspaceId: workspace.id, signature: "ui-failure", title: "Checkout success message did not appear", category: "assertion", priority: "high", lastSeenAt: new Date(Date.now() - 10_000) } });
  const run = await prisma.run.create({ data: { userId: user.id, workspaceId: workspace.id, flowId: flow.id, targetUrl: "https://app.test", status: "failed", qualityFinalizedAt: new Date(), failureClusterId: cluster.id } });

  // Populate each home queue through real scoped records. Workers are disabled;
  // setup, navigation and refresh never dispatch application or device work.
  const assigned = await prisma.failureCluster.create({ data: { workspaceId: workspace.id, signature: "home-assigned", title: "Assigned sign-in failure", category: "assertion", priority: "critical", assigneeId: user.id } });
  const assignedRun = await prisma.run.create({ data: { workspaceId: workspace.id, userId: user.id, flowId: flow.id, targetUrl: "https://app.test", status: "failed", failureClusterId: assigned.id, qualityFinalizedAt: new Date(), finishedAt: new Date() } });
  const waitingReview = await prisma.run.create({ data: { workspaceId: workspace.id, userId: user.id, flowId: flow.id, targetUrl: "https://app.test", status: "passed", visualReviewStatus: "pending", qualityFinalizedAt: new Date(), finishedAt: new Date() } });
  await prisma.stepResult.create({ data: { runId: waitingReview.id, stepId: "home-visual", stepIndex: 0, action: "assert", selector: "#success", status: "passed", visualStatus: "pending", diffPercent: 0.03 } });
  // Each longer date range includes one more passing run. Active runs never enter the pass rate.
  const priorRuns = await Promise.all([15, 45].map(days => {
    const createdAt = new Date(Date.now() - days * 86400000);
    return prisma.run.create({ data: {
      userId: user.id, workspaceId: workspace.id, flowId: flow.id, targetUrl: "https://app.test",
      status: "passed", createdAt, duration: 2000, finishedAt: new Date(createdAt.getTime() + 2000),
    } });
  }));
  const active = await prisma.run.create({ data: { workspaceId: workspace.id, userId: user.id, flowId: flow.id, targetUrl: "https://app.test", status: "running" } });
  const blockedRelease = await prisma.release.create({ data: { workspaceId: workspace.id, userId: user.id, name: "Acceptance evidence needed", status: "active", targetDate: new Date(Date.now() + 86400000) } });
  const otherWorkspace = await prisma.workspace.create({ data: { ownerId: user.id, name: "Other workspace", slug: "dashboard-foreign" } });
  await prisma.workspaceMember.create({ data: { workspaceId: otherWorkspace.id, userId: user.id, role: "owner" } });
  await prisma.failureCluster.create({ data: { workspaceId: otherWorkspace.id, signature: "foreign-home", title: "Foreign assigned failure", category: "assertion", assigneeId: user.id } });
  await page.goto(`${origin}/dashboard`);
  await expect(page.getByRole("heading", { name: "Dashboard", level: 1, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your work queue", level: 2, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Dismiss checklist", exact: true }).click();
  const workspaceNav = page.getByRole("navigation", { name: "Workspace navigation", exact: true });
  for (const name of ["Test library", "Review & triage", "Execution targets", "Operations"]) assert.equal(await workspaceNav.getByRole("button", { name, exact: true }).getAttribute("aria-expanded"), "false", `${name} should be collapsed at home`);
  assert.equal(await workspaceNav.getByRole("link", { name: "Device Lab", exact: true }).count(), 0);
  await workspaceNav.getByRole("button", { name: "Execution targets", exact: true }).click();
  await workspaceNav.getByRole("link", { name: "Device Lab", exact: true }).waitFor();
  await workspaceNav.getByRole("button", { name: "Execution targets", exact: true }).click();
  assert.equal(await workspaceNav.getByRole("link", { name: "Device Lab", exact: true }).count(), 0);
  assert.equal(await page.getByRole("link", { name: "Record a test", exact: true }).getAttribute("href"), "/dashboard/cloud-recorder");
  const actionColor = await page.getByRole("link", { name: "Record a test", exact: true }).evaluate(element => {
    const canvas = document.createElement("canvas"); canvas.width = 1; canvas.height = 1;
    const context = canvas.getContext("2d"); context.fillStyle = getComputedStyle(element).color; context.fillRect(0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
  });
  assert(Math.max(...actionColor) < 80, "primary action text must stay dark against its cyan background");
  assert.equal(await page.getByRole("link", { name: "Run a suite", exact: true }).getAttribute("href"), "/dashboard/suites");
  const assignedQueue = page.getByRole("region", { name: "Assigned failures", exact: true });
  const visualQueue = page.getByRole("region", { name: "Visual reviews", exact: true });
  const releaseQueue = page.getByRole("region", { name: "Release blockers", exact: true });
  const activeQueue = page.getByRole("region", { name: "Active runs", exact: true });
  await assignedQueue.getByRole("link", { name: assigned.title, exact: true }).waitFor();
  assert.equal(await assignedQueue.getByRole("link", { name: cluster.title, exact: true }).count(), 0, "unassigned work is not personal work");
  assert.equal(await page.locator("main").getByText("Foreign assigned failure", { exact: true }).count(), 0);
  await visualQueue.getByRole("link", { name: flow.name, exact: true }).waitFor();
  await visualQueue.getByText("Review needed", { exact: true }).waitFor();
  await releaseQueue.getByRole("link", { name: blockedRelease.name, exact: true }).waitFor();
  await releaseQueue.getByText("No cases selected", { exact: true }).waitFor();
  await activeQueue.getByRole("link", { name: flow.name, exact: true }).waitFor();
  const activity = page.getByRole("region", { name: "Run activity", exact: true });
  const recent = page.getByRole("region", { name: "Recent runs", exact: true });
  const checkoutLinks = recent.getByRole("link", { name: flow.name, exact: true });
  const period = activity.getByRole("combobox", { name: "Date range" });
  await expect(period).toHaveValue("7");
  await expect(activity.getByText("33.3%", { exact: true })).toBeVisible();
  await expect(checkoutLinks).toHaveCount(4);
  if (output) await page.screenshot({ path: join(output, "dashboard-work-queue-desktop.png"), fullPage: true });
  for (const [days, rate, count] of [["30", "50%", 5], ["90", "60%", 6]]) {
    await period.selectOption(days);
    await expect(activity.getByText(rate, { exact: true })).toBeVisible();
    await expect(checkoutLinks).toHaveCount(count);
    await expect(recent.getByRole("link", { name: "View all runs" })).toHaveAttribute("href", "/dashboard/runs?days=" + days);
  }
  const weeks = activity.getByRole("group", { name: /^Weekly results/ }).getByRole("button");
  await weeks.first().press("End");
  await expect(weeks.last()).toBeFocused();

  // A failed initial request must not look like a 0% pass rate or an empty workspace.
  const historyFeed = "**/api/runs/history?*";
  await page.route(historyFeed, route => route.fulfill({ status: 503, json: { error: "Run history interrupted" } }));
  await page.reload();
  await expect(activity.getByText(/Run activity is unavailable/)).toBeVisible();
  await expect(activity).not.toContainText(/\b0(?:\.0)?%|\b0 runs\b/i);
  await expect(recent).toHaveCount(0);
  await expect(assignedQueue.getByRole("link", { name: assigned.title, exact: true })).toBeVisible();
  await page.unroute(historyFeed);
  await page.getByRole("button", { name: "Refresh dashboard", exact: true }).click();
  await expect(checkoutLinks.first()).toBeVisible();
  await expect(activity.getByText(/Run activity is unavailable/)).toHaveCount(0);

  // Only the unavailable feed is mocked. Other queues remain real and usable.
  const visualFeed = "**/api/quality/visual-reviews";
  await page.route(visualFeed, route => route.fulfill({ status: 503, json: { error: "Temporary review feed interruption" } }));
  await page.reload();
  await visualQueue.getByRole("alert").filter({ hasText: /visual reviews queue is unavailable/ }).waitFor();
  await expect(visualQueue.getByText("Up to date", { exact: true })).toHaveCount(0);
  await assignedQueue.getByRole("link", { name: assigned.title, exact: true }).waitFor();
  await releaseQueue.getByRole("link", { name: blockedRelease.name, exact: true }).waitFor();
  await activeQueue.getByRole("link", { name: flow.name, exact: true }).waitFor();
  await page.unroute(visualFeed);
  await page.getByRole("button", { name: "Refresh dashboard", exact: true }).click();
  await visualQueue.getByText("Review needed", { exact: true }).waitFor();
  const freshFlow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: user.id, name: "Fresh queue execution", source: "web", steps: "[]" } });
  const freshRun = await prisma.run.create({ data: { workspaceId: workspace.id, userId: user.id, flowId: freshFlow.id, targetUrl: "https://app.test", status: "pending" } });
  await page.getByRole("button", { name: "Refresh dashboard", exact: true }).click();
  await activeQueue.getByRole("link", { name: freshFlow.name, exact: true }).waitFor();
  const freshLink = recent.getByRole("link", { name: freshFlow.name, exact: true });
  await expect(freshLink).toHaveAttribute("href", "/dashboard/runs/" + freshRun.id);
  if (output) await page.screenshot({ path: join(output, "dashboard-work-queue-refreshed.png"), fullPage: true });

  await workspaceNav.getByRole("link", { name: "Failures", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/dashboard/quality" && url.searchParams.get("tab") === "incidents");
  await page.getByRole("heading", { name: "Failure inbox", exact: true }).waitFor();
  await workspaceNav.getByRole("button", { name: "Review & triage", exact: true }).click();
  await workspaceNav.getByRole("link", { name: "Visual review", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/dashboard/quality" && url.searchParams.get("tab") === "reviews");
  const qualityNav = page.getByRole("navigation", { name: "Quality Center sections", exact: true });
  assert.equal(await qualityNav.getByRole("button", { name: "Visual review", exact: true }).getAttribute("aria-pressed"), "true", "same-path navigation must change the active section");
  await page.goBack();
  await page.getByRole("heading", { name: "Failure inbox", exact: true }).waitFor();
  await page.goForward();
  await page.waitForURL(url => url.searchParams.get("tab") === "reviews");
  assert.equal(await qualityNav.getByRole("button", { name: "Visual review", exact: true }).getAttribute("aria-pressed"), "true");

  await page.goto(`${origin}/dashboard`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("heading", { name: "Your work queue", exact: true }).waitFor();
  await expect(period).toBeVisible();
  await expect(freshLink).toBeVisible();
  const opener = page.getByRole("button", { name: "Open navigation", exact: true });
  const initialOverflow = await page.evaluate(() => document.body.style.overflow);
  await opener.click();
  const drawer = page.getByRole("dialog", { name: "Workspace menu", exact: true });
  await drawer.waitFor();
  assert.equal(await drawer.getByRole("button", { name: "Close navigation", exact: true }).evaluate(element => element === document.activeElement), true);
  const logo = drawer.getByRole("link", { name: "TestImprint", exact: true });
  await logo.focus(); await page.keyboard.press("Shift+Tab");
  assert.equal(await drawer.getByRole("button", { name: "Sign out", exact: true }).evaluate(element => element === document.activeElement), true, "drawer focus must wrap");
  await page.keyboard.press("Tab");
  assert.equal(await logo.evaluate(element => element === document.activeElement), true);
  await page.keyboard.press("Escape");
  assert.equal(await opener.getAttribute("aria-expanded"), "false");
  assert.equal(await opener.evaluate(element => element === document.activeElement), true, "Escape restores navigation trigger focus");
  assert.equal(await page.evaluate(() => document.body.style.overflow), initialOverflow);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "home queue fits a phone viewport");
  if (output) await page.screenshot({ path: join(output, "dashboard-work-queue-mobile.png"), fullPage: true });
  await opener.click();
  await page.getByRole("dialog", { name: "Workspace menu", exact: true }).getByRole("link", { name: "Failures", exact: true }).click();
  await page.getByRole("heading", { name: "Failure inbox", exact: true }).waitFor();
  assert.equal(await opener.getAttribute("aria-expanded"), "false", "navigation closes after choosing a page");
  await page.setViewportSize({ width: 1440, height: 1000 });

  // Remove the transient home fixtures so the original triage scenario remains
  // a single failure with a real owner-assignment transition and verification.
  await prisma.run.deleteMany({ where: { id: { in: [assignedRun.id, waitingReview.id, active.id, freshRun.id, ...priorRuns.map(r => r.id)] } } });
  await prisma.failureCluster.delete({ where: { id: assigned.id } });
  await prisma.flow.delete({ where: { id: freshFlow.id } });
  await prisma.release.delete({ where: { id: blockedRelease.id } });
  await page.goto(`${origin}/dashboard/quality`);
  await page.getByRole("button", { name: "Failure inbox", exact: true }).click();
  const inboxButton = name => page.getByRole("button", { name, exact: true });
  const queue = page.getByRole("list", { name: "Failures", exact: true });
  const failureRow = queue.getByRole("button", { name: cluster.title, exact: true });
  const failureTitle = page.getByRole("heading", { name: cluster.title, exact: true });
  const noFailures = page.getByText("No failures match this view.", { exact: true });
  const search = page.getByRole("searchbox", { name: "Search failures or tests" });
  const priority = page.getByRole("combobox", { name: "Filter failures by priority" });
  const mine = page.getByRole("checkbox", { name: "Assigned to me" });
  const owner = page.getByLabel("Owner", { exact: true });
  const notes = "The checkout response is missing the success state.";

  await expect(failureRow).toHaveAttribute("aria-pressed", "true");
  await expect(failureTitle).toBeVisible();
  await expect(inboxButton("Unresolved")).toHaveAttribute("aria-pressed", "true");
  await expect(inboxButton("Resolved")).toContainText("0");
  if (output) await page.screenshot({ path: join(output, "failure-queue-desktop.png"), fullPage: true });
  for (const [view, count] of [["Open", 1], ["Acknowledged", 0], ["All", 1], ["Ignored", 0], ["Unresolved", 1]]) {
    const button = inboxButton(view);
    await expect(button).toContainText(String(count));
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(count ? failureRow : noFailures).toBeVisible();
  }

  // Matching the test name requires searching the associated run evidence.
  const initialPriority = await priority.inputValue();
  await search.fill("unknown payment failure");
  await expect(noFailures).toBeVisible();
  await expect(failureTitle).toBeHidden();
  await search.fill(flow.name);
  await expect(failureRow).toBeVisible();
  await priority.selectOption("critical");
  await expect(noFailures).toBeVisible();
  await priority.selectOption("high");
  await expect(failureRow).toBeVisible();
  await mine.check();
  await expect(noFailures).toBeVisible();
  await inboxButton("Clear filters").click();
  await expect(search).toHaveValue("");
  await expect(priority).toHaveValue(initialPriority);
  await expect(mine).not.toBeChecked();
  await expect(failureTitle).toBeVisible();

  await inboxButton("Triage failure").click();
  await owner.selectOption(user.id);
  await page.getByLabel("Investigation notes").fill(notes);
  await page.getByLabel("Linked issue URL").fill("https://tracker.test/issues/42");
  const saved = page.waitForResponse((response) => response.url().endsWith(`/clusters/${cluster.id}`) && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Save triage", exact: true }).click();
  assert.equal((await saved).status(), 200);
  await page.getByText("Triage saved.", { exact: true }).waitFor();
  assert.equal((await prisma.failureCluster.findUniqueOrThrow({ where: { id: cluster.id } })).assigneeId, user.id);
  if (output) await page.screenshot({ path: join(output, "failure-inbox-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/dashboard/quality?tab=incidents`);
  await expect(failureRow).toBeVisible();
  if (output) await page.screenshot({ path: join(output, "failure-queue-mobile.png"), fullPage: true });
  await mine.check();
  await failureRow.click();
  await expect(failureTitle).toBeVisible();
  await inboxButton("Triage failure").click();
  await expect(owner).toHaveValue(user.id);
  await expect(page.getByLabel("Investigation notes")).toHaveValue(notes);
  await expect(inboxButton("Save triage")).toBeVisible();
  await page.waitForFunction(() => document.querySelector("aside").getBoundingClientRect().right <= 1);
  const overflowingText = await page.locator("main p, main h1, main h2, main h3").evaluateAll((elements) => elements.filter((element) => {
    const bounds = element.getBoundingClientRect();
    return bounds.width > 0 && bounds.right > window.innerWidth + 1;
  }).map((element) => ({ text: element.textContent.slice(0, 80), right: element.getBoundingClientRect().right })));
  assert.deepEqual(overflowingText, [], "mobile text must wrap inside the viewport rather than being clipped");
  if (output) await page.screenshot({ path: join(output, "failure-inbox-mobile.png"), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, "failure inbox should fit the mobile viewport");
  await inboxButton("Back to list").click();
  await expect(failureRow).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 1000 });
  const verification = await prisma.run.create({ data: { userId: user.id, workspaceId: workspace.id, flowId: flow.id, targetUrl: run.targetUrl, status: "passed", qualityFinalizedAt: new Date(), finishedAt: new Date() } });
  // A fresh visit exercises persisted triage and the real verification picker.
  await page.reload();
  await page.getByRole("button", { name: "Failure inbox", exact: true }).click();
  await inboxButton("Triage failure").click();
  await expect(inboxButton("Resolve with evidence")).toBeDisabled();
  await page.getByLabel("Passing verification run").selectOption(verification.id);
  const resolved = page.waitForResponse((response) => response.url().endsWith(`/clusters/${cluster.id}`) && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Resolve with evidence", exact: true }).click();
  assert.equal((await resolved).status(), 200);
  await expect(noFailures).toBeVisible();
  assert.equal((await prisma.failureCluster.findUniqueOrThrow({ where: { id: cluster.id } })).status, "resolved");
  await expect(inboxButton("Unresolved")).toContainText("0");
  await expect(inboxButton("Resolved")).toContainText("1");
  await inboxButton("Resolved").click();
  await expect(inboxButton("Resolved")).toHaveAttribute("aria-pressed", "true");
  await expect(failureRow).toBeVisible();
  // A shared link must show the resolved failure even though the default view excludes it.
  await page.goto(`${origin}/dashboard/quality?tab=incidents&cluster=${cluster.id}`);
  await expect(failureTitle).toBeVisible();
  await expect(inboxButton("Back to list")).toBeVisible();
  await expect(page.getByRole("link", { name: /Resolution evidence/i })).toHaveAttribute("href", "/dashboard/runs/" + verification.id);

  // Exercise API authoring against the real API, without any recorder or AI setup.
  await page.goto(`${origin}/dashboard/flows`);
  await page.getByRole("button", { name: "New API test", exact: true }).click();
  await page.getByRole("heading", { name: "New API test", exact: true }).waitFor();
  await page.getByLabel("Test name", { exact: true }).fill("API browser regression");
  await page.getByLabel("Request URL", { exact: true }).fill("https://api.example.test/health");
  const apiCreated = page.waitForResponse((response) => response.url().endsWith("/api/flows") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Create API test", exact: true }).click();
  assert.equal((await apiCreated).status(), 201);
  const apiFlow = await prisma.flow.findFirstOrThrow({ where: { workspaceId: workspace.id, name: "API browser regression" } });
  await page.waitForURL(`${origin}/dashboard/flows/${apiFlow.id}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Method", { exact: true }).selectOption("POST");
  await page.getByLabel("Request body", { exact: true }).fill('{"name":"browser-test"}');
  await page.getByLabel("Expected status (comma separated)", { exact: true }).fill("201");
  await page.getByLabel(/JSON assertions/).fill('[{"path":"$.status","operator":"equals","value":"ok"}]');
  await page.getByLabel("Request URL", { exact: true }).focus();
  const apiEdited = page.waitForResponse((response) => response.url().endsWith(`/api/flows/${apiFlow.id}`) && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  assert.equal((await apiEdited).status(), 200);
  const editedApi = JSON.parse((await prisma.flow.findUniqueOrThrow({ where: { id: apiFlow.id } })).steps)[0].api;
  assert.equal(editedApi.method, "POST");
  assert.equal(editedApi.assertions.status[0], 201);
  assert.equal(editedApi.assertions.json[0].path, "$.status");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByText("Import API requests", { exact: true }).click();
  await page.getByLabel("API collection JSON file", { exact: true }).setInputFiles({ name: "collection.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ item: [{ name: "Imported health", request: { method: "GET", url: "https://api.example.test/imported" } }] })) });
  await page.getByRole("button", { name: "Add selected", exact: true }).click();
  await page.getByText("Added 1 API request. Review and save the flow.", { exact: true }).waitFor();
  const apiImported = page.waitForResponse((response) => response.url().endsWith(`/api/flows/${apiFlow.id}`) && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  assert.equal((await apiImported).status(), 200);
  assert.equal(JSON.parse((await prisma.flow.findUniqueOrThrow({ where: { id: apiFlow.id } })).steps).length, 2);
  const rerunEnvironment = await prisma.environment.create({ data: { workspaceId: workspace.id, name: "ui-api", label: "UI API", baseUrl: "https://api.example.test" } });
  const rerunDevice = await prisma.deviceProfile.create({ data: { workspaceId: workspace.id, name: "UI mobile", config: JSON.stringify({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }) } });
  const frozenApiSteps = Array.from({ length: 4 }, (_, index) => ({ id: `api-evidence-${index}`, action: "api", selector: "", tag_name: "", timestamp: 0, url: "https://api.example.test/health", source: "api", api: { method: "GET", url: "https://api.example.test/health" } }));
  const apiRun = await prisma.run.create({ data: { userId: user.id, workspaceId: workspace.id, flowId: apiFlow.id, targetUrl: "https://api.example.test", environmentId: rerunEnvironment.id, deviceProfileId: rerunDevice.id, deviceConfig: rerunDevice.config, status: "passed", qualityFinalizedAt: new Date(), finishedAt: new Date(), commitSha: "a".repeat(40), repoSlug: "acme/previous-ci", parameters: JSON.stringify({ PRODUCT_ID: "sku-blue", region: "eu", __testimprint: { performance: false }, githubApp: { checkRunId: 42 }, __githubChecks: { previous: 41 }, githubDeliveryId: "old-delivery", githubDispatchRecovered: true, __testPlanExecutionId: "old-plan-execution" }), executionDefinition: JSON.stringify({ schemaVersion: 1, flow: { id: apiFlow.id, name: apiFlow.name, revisionId: "ui-captured-revision", revision: 1, definitionHash: "f".repeat(64) }, steps: frozenApiSteps, networkMocks: [], testCases: [], dependencies: [], fragments: [] }) } });
  await prisma.stepResult.createMany({ data: frozenApiSteps.map((step, index) => ({ runId: apiRun.id, stepId: step.id, stepIndex: index, action: "api", selector: "", status: "passed", duration: 12, apiResult: index === 0 ? JSON.stringify({ method: "POST", url: "https://api.example.test/health", status: 201, durationMs: 12, request: { headers: { Authorization: "[REDACTED]" } }, response: { headers: { "content-type": "application/json" }, body: '{"status":"ok","token":"[REDACTED]"}', bodyTruncated: false }, assertions: [{ label: "HTTP status", passed: true }, { label: "JSON $.status: equals", passed: true }] }) : null })) });
  await page.goto(`${origin}/dashboard/runs/${apiRun.id}`);
  await page.getByText("4/4 passed", { exact: true }).waitFor();
  assert.equal(await page.getByText("4/2 passed", { exact: true }).count(), 0, "run progress must use captured steps rather than the edited live flow count");
  await page.getByText("Response evidence", { exact: true }).click();
  await page.getByText(/JSON \$\.status: equals/).waitFor();
  await page.locator("details").filter({ has: page.getByText("Response evidence", { exact: true }) }).getByText(/REDACTED/).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll("main [style]")].filter((element) => element.style.opacity).every((element) => Number(getComputedStyle(element).opacity) >= 0.99));
  if (output) await page.screenshot({ path: join(output, "api-run-evidence-desktop.png"), fullPage: true });
  const rerunRoute = `**/api/flows/${apiFlow.id}/run`;
  let rerunBody;
  const runsBeforeRerun = await prisma.run.count({ where: { workspaceId: workspace.id } });
  await page.route(rerunRoute, async (route) => {
    assert.equal(route.request().method(), "POST");
    rerunBody = route.request().postDataJSON();
    await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "Rerun fixture rejected without dispatching work." }) });
  });
  await page.getByRole("button", { name: "Re-run", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Rerun fixture rejected without dispatching work." }).waitFor();
  assert.equal(rerunBody.environmentId, rerunEnvironment.id);
  assert.equal(rerunBody.deviceProfileId, rerunDevice.id);
  assert.equal(rerunBody.parameters.PRODUCT_ID, "sku-blue");
  assert.equal(rerunBody.parameters.region, "eu");
  assert.deepEqual(rerunBody.parameters.__testimprint, { performance: false });
  for (const key of ["githubApp", "__githubChecks", "githubDeliveryId", "githubDispatchRecovered", "__testPlanExecutionId"]) assert.equal(Object.hasOwn(rerunBody.parameters, key), false, `rerun must discard stale ${key}`);
  assert.equal(rerunBody.commitSha, undefined);
  assert.equal(rerunBody.repoSlug, undefined);
  assert.equal(await prisma.run.count({ where: { workspaceId: workspace.id } }), runsBeforeRerun, "intercepted rerun must not create work");
  await page.unroute(rerunRoute);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/dashboard/flows`);
  await expect(page.getByRole("combobox", { name: "Test suite", exact: true })).toBeInViewport({ ratio: 1 });
  await page.getByRole("main").getByRole("button", { name: "New test", exact: true }).click();
  await page.getByRole("button", { name: "New API test", exact: true }).click();
  await page.getByRole("button", { name: "+ Header", exact: true }).click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "API request builder must fit a mobile viewport");
  if (output) await page.screenshot({ path: join(output, "api-request-builder-mobile.png"), fullPage: true });
  await page.setViewportSize({ width: 320, height: 844 });
  const apiDialog = page.getByRole("dialog", { name: "New API test" });
  assert.equal(await apiDialog.evaluate(dialog => dialog.firstElementChild.scrollWidth > dialog.firstElementChild.clientWidth), false, "JSON examples must wrap within the request editor");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${origin}/dashboard/settings?tab=integrations`);
  await page.getByRole("heading", { name: "Defect tracking", exact: true }).waitFor();
  await page.getByRole("button", { name: "Connect issue tracker", exact: true }).click();
  await page.getByLabel("Connection name", { exact: true }).fill("Product defects");
  await page.getByLabel("Repository", { exact: true }).fill("acme/product");
  await page.getByLabel("API token", { exact: true }).fill("test-token-never-saved");
  await page.getByLabel("Tracker", { exact: true }).selectOption("jira");
  await page.getByLabel("Jira Cloud site", { exact: true }).waitFor();
  await page.getByLabel("Project key", { exact: true }).waitFor();
  await page.getByLabel("Tracker", { exact: true }).selectOption("linear");
  await page.getByLabel("Team UUID", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await prisma.defectConnection.count({ where: { workspaceId: workspace.id } }), 0, "canceling tracker setup must not store a token or create a connection");
  await checkSoapEditor({ page, origin, prisma, workspace, output });
  await checkRecorderInspector({ context, origin, output, errors });
  await checkAddons({ context, origin, output, errors });
  await checkWorkspaceInvitations({ browser, owner: page, origin, workspace, prisma, output, errors });
  await checkWorkspacePermissions({ browser, owner: page, origin, workspace, prisma, createSessionToken, output, errors });
  await checkSingleSignOn({ browser, owner: page, origin, workspace, prisma, output });
  await checkWorkspaceOwnership({ browser, origin, prisma, createSessionToken, output, errors });
  await checkSecurityPolicy({ browser, origin, prisma, createSessionToken, output, errors });
  await checkRunHistory({ browser, origin, prisma, createSessionToken, output, errors });
  await checkFlowLibrary({ browser, origin, prisma, createSessionToken, output, errors });
  await checkAssetRecovery({ context, origin, output });
  assert(!logs.includes("qvinv_"), "Invitation tokens must stay out of the request log");
  assert.deepEqual(errors, [], `Browser errors: ${errors.join("; ")}`);
  console.log("Workflow UI passed: populated scoped dashboard queues, truthful unavailable feed and refresh, collapsed navigation, same-path visual review/back-forward, phone drawer keyboard/focus, preserved onboarding/triage/verification, API editing/evidence/rerun and mobile layouts; no browser exceptions.");
} finally {
  await browser?.close();
  child.kill("SIGTERM");
  await childExited;
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
