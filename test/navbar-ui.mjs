import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chromium, expect } from "playwright/test";

// All requests use reserved .test destinations. Only the disposable TestImprint
// instance can receive traffic, and no run worker or live provider is started.
const directory = await mkdtemp(join(tmpdir(), "testimprint-navbar-"));
const database = join(directory, "navbar.db");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, NODE_ENV: "test", CHECKPOINT_DISABLE: "1",
  AUTH_SECRET: "isolated-navbar-auth-secret-fixture",
  ENVIRONMENT_SECRET_KEY: "isolated-navbar-environment-fixture",
  RUN_QUEUE_WORKER_DISABLED: "1", SUITE_SCHEDULER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", ARTIFACT_RETENTION_DISABLED: "1",
  SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots"), MOBILE_APP_DIR: join(directory, "apps"),
  REDIS_URL: "", OTEL_EXPORTER_OTLP_ENDPOINT: "", OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "", RESEND_API_KEY: "",
  AI_PROVIDER: "", ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "", OPENROUTER_API_KEY: "", DEEPSEEK_API_KEY: "", AI_API_KEY: "",
});
const output = process.env.UI_SCREENSHOT_DIR;
let browser, child, childExited, prisma, logs = "";
try {
  if (output) await mkdir(output, { recursive: true });
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { encoding: "utf8" });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { createSessionToken } = await import("../src/server/auth.ts");
  const reservation = createServer();
  await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  child = spawn(process.execPath, ["--import", "tsx", "src/server/start.ts"], {
    env: { ...process.env, PORT: String(port), PUBLIC_APP_URL: origin, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  childExited = new Promise(resolve => child.once("exit", resolve));
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-1800); });
  await expect.poll(async () => {
    if (child.exitCode !== null) throw Error("Navbar UI server exited");
    return fetch(origin + "/readyz").then(response => response.ok, () => false);
  }, { timeout: 30_000 }).toBe(true);
  const user = await prisma.user.create({ data: { name: "Tester", email: "qa@example.test", password: "unused", workspace: "QA" } });
  const workspace = await prisma.workspace.create({ data: { name: "TestImprint Demo", slug: "qa", ownerId: user.id } });
  await prisma.workspaceMember.create({ data: { userId: user.id, workspaceId: workspace.id, role: "owner" } });
  const actor = { userId: user.id, workspaceId: workspace.id };
  const flow = await prisma.flow.create({ data: { ...actor, name: "Checkout smoke", steps: "[]", stepCount: 3 } });
  const base = { ...actor, flowId: flow.id, targetUrl: "https://shop.example.test" };
  const active = await prisma.run.create({ data: { ...base, status: "running" } });
  await prisma.stepResult.create({ data: { runId: active.id, stepId: "first", stepIndex: 0, action: "click", selector: "#cart", status: "passed" } });
  await prisma.run.createMany({ data: [
    { ...base, status: "pending" },
    { ...base, status: "failed", finishedAt: new Date(), qualityFinalizedAt: new Date() },
    { ...base, status: "passed", visualReviewStatus: "pending", qualityFinalizedAt: new Date() },
  ] });
  const runIds = () => prisma.run.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  const initialRuns = await runIds();
  const viewer = await prisma.user.create({ data: { name: "Reader", email: "reader@example.test", password: "unused", workspace: "QA", compactMode: true } });
  await prisma.workspaceMember.create({ data: { userId: viewer.id, workspaceId: workspace.id, role: "viewer" } });

  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1512, height: 900 }, colorScheme: "dark" });
  const errors = [];
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith("/api/ai") && route.request().method() === "POST") {
      errors.push("Opening the assistant should not submit an AI prompt");
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", error => errors.push(error.message));
  const header = page.getByRole("banner", { name: "Workspace tools" });
  const menu = page.getByRole("region", { name: "Workspace menu" });
  const crumb = page.getByRole("navigation", { name: "Breadcrumb" });
  const sidebar = page.getByRole("navigation", { name: "Workspace navigation" });
  const button = (name, root = header) => root.getByRole("button", { name, exact: true });
  const help = button("Help and preferences");
  const shell = page.locator(".workspace-shell");
  async function visit(person) {
    await context.addCookies([{ name: "session", value: await createSessionToken(person.id, workspace.id), url: origin }]);
    await page.goto(origin + "/dashboard");
    await expect(help).toBeVisible();
  }
  async function capture(name) {
    // The shell mounts before its lazy page. Check bounds with the real
    // content in place, after the entrance animation has finished.
    const heading = page.getByRole("main").getByRole("heading", { level: 1 }).first();
    await expect(heading).toBeVisible();
    await expect.poll(() => heading.evaluate(node => {
      for (let el = node; el; el = el.parentElement) {
        if (Number(getComputedStyle(el).opacity) < 0.99) return false;
      }
      return true;
    })).toBe(true);
    await expect.poll(() => header.evaluate(bar => {
      const items = [bar, ...bar.querySelectorAll("button, [role=region]")];
      return items.every(el => {
        const bounds = el.getBoundingClientRect();
        return bounds.left >= -1 && bounds.right <= innerWidth + 1;
      }) && document.documentElement.scrollWidth <= innerWidth + 1;
    })).toBe(true);
    if (output) await page.screenshot({ path: join(output, "navbar-" + name + ".png"), animations: "disabled" });
  }
  async function closeMenu() {
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
  async function library() {
    const trigger = button("Favorites and recent");
    if (!await trigger.isVisible()) await help.click();
    await trigger.click();
    await expect(menu.getByRole("heading", { name: "Favorites" })).toBeVisible();
  }
  async function create(kind, title) {
    await button("New").click();
    await button(kind, menu).click();
    const dialog = page.getByRole("dialog", { name: "New " + kind.toLowerCase(), exact: true });
    const submit = button("Create " + kind.toLowerCase(), dialog);
    await expect(submit).toBeDisabled();
    await dialog.getByRole("textbox").fill(title);
    await submit.click();
    await expect(dialog).toBeHidden();
    await expect(crumb).toContainText(title);
    return page.url();
  }

  await visit(user);
  await expect(shell).toHaveCSS("color-scheme", "dark");
  const desktop = page.viewportSize();
  const panel = page.locator("#workspace-sidebar");
  const panelWidth = () => panel.evaluate(node => node.getBoundingClientRect().width);
  const fullWidth = await panelWidth();
  const expand = button("Expand sidebar", panel);
  const tests = sidebar.getByRole("link", { name: "Tests", exact: true });
  const tools = button("Test library", sidebar);
  const switcher = button("Workspace: " + workspace.name, panel);
  const workspaceName = switcher.getByText(workspace.name, { exact: true });
  await expect(workspaceName).toBeVisible();
  await expect.poll(() => workspaceName.evaluate(node =>
    node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight
  )).toBe(true);
  await button("Collapse sidebar", panel).click();
  await expect.poll(panelWidth).toBeLessThan(fullWidth / 2);
  await expect(tests).toHaveAttribute("href", "/dashboard/flows");
  await switcher.click();
  await expect(panel.getByRole("button", { name: /TestImprint Demo Owner/ })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(switcher).toBeFocused();
  await tools.click();
  await expect(sidebar.getByRole("link", { name: "Cloud Recorder" })).toBeInViewport();
  await capture("sidebar-tools");
  await page.keyboard.press("Escape");
  await expect(tools).toHaveAttribute("aria-expanded", "false");
  await expect(tools).toBeFocused();
  await page.reload();
  await expect(expand).toBeVisible();
  await expect.poll(panelWidth).toBeLessThan(fullWidth / 2);
  await page.setViewportSize({ width: 390, height: 840 });
  await button("Open navigation", page).click();
  await expect(expand).toBeHidden();
  await expect.poll(panelWidth).toBeGreaterThan(fullWidth / 2);
  await expect(tests).toHaveText("Tests");
  await button("Close navigation", panel).click();
  await page.setViewportSize(desktop);
  await expand.click();
  await expect.poll(panelWidth).toBe(fullWidth);

  const runs = header.getByRole("button", { name: /^Active runs/ });
  await expect(runs).toHaveAccessibleName(/1 running.*1 queued/);
  await runs.click();
  await expect(menu).toContainText("1 of 3");
  await expect(menu.getByRole("link", { name: /Checkout smoke.*Queued/i })).toBeVisible();
  await expect(menu.getByRole("link", { name: /1 of 3/ })).toHaveAttribute("href", "/dashboard/runs/" + active.id);
  await capture("runs");
  await closeMenu();
  await expect(runs).toBeFocused();

  await button("Notifications, 2 unread").click();
  await expect(menu).toContainText("Run failed");
  await expect(menu).toContainText("Visual changes awaiting review");
  await button("Mark all as read", menu).click();
  await closeMenu();
  await page.reload();
  await button("Notifications").click();
  await expect(menu).toContainText("Run failed");
  await expect(button("Mark all as read", menu)).toHaveCount(0);
  await closeMenu();

  await button("New").click();
  await expect(menu.getByRole("link", { name: "Browser recording" })).toHaveAttribute("href", "/dashboard/cloud-recorder");
  await button("API test", menu).click();
  const api = page.getByRole("dialog", { name: "New API test" });
  await expect(api).toContainText("Import API requests");
  await button("Close", api).click();
  const assistant = button("AI assistant");
  if (!await assistant.isVisible()) await help.click();
  await assistant.click();
  const ai = page.getByRole("dialog", { name: "AI assistant" });
  await button("Summarize a run", ai).click();
  await button("Generate tests", ai).click();
  await expect(ai.getByPlaceholder(/Describe what should happen/)).toBeVisible();
  await button("Close AI assistant", ai).click();

  const title = "Verify the checkout total";
  const caseUrl = await create("Test case", title);
  const created = await prisma.testCase.findFirstOrThrow({ where: { title, workspaceId: workspace.id } });
  assert.equal(caseUrl, origin + "/dashboard/test-cases/" + created.id);
  await library();
  await button("Add this page to favorites", menu).click();
  await expect(button("Remove this favorite", menu)).toBeVisible();
  await closeMenu();
  const suiteName = "Payment acceptance";
  const suiteUrl = await create("Suite", suiteName);
  const suite = await prisma.suite.findFirstOrThrow({ where: { name: suiteName, workspaceId: workspace.id } });
  assert.equal(suiteUrl, origin + "/dashboard/suites/" + suite.id);
  await library();
  await menu.getByRole("link", { name: title, exact: true }).first().click();
  await expect(page).toHaveURL(caseUrl);
  await expect(crumb).toContainText(title);
  await library();
  await expect(menu.getByRole("link", { name: suiteName })).toBeVisible();
  await button("Clear history", menu).click();
  await expect(menu.getByRole("link", { name: suiteName })).toHaveCount(0);
  await expect(menu.getByRole("link", { name: title })).toBeVisible();
  await closeMenu();
  await crumb.getByRole("link", { name: "Test Cases" }).click();
  await expect(page).toHaveURL(origin + "/dashboard/test-cases");
  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog", { name: "Search workspace" });
  await search.getByRole("combobox").fill(title);
  await search.getByRole("option", { name: new RegExp(title) }).click();
  await expect(page).toHaveURL(caseUrl);
  await expect(crumb).toContainText(title);

  await help.click();
  await button("Keyboard shortcuts", menu).click();
  await expect(menu).toContainText("Ctrl K");
  await button("Back to help", menu).click();
  await button("System", menu).click();
  await page.emulateMedia({ colorScheme: "light" });
  await expect(shell).toHaveCSS("color-scheme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(shell).toHaveCSS("color-scheme", "dark");
  await button("Light", menu).click();
  await expect(shell).toHaveCSS("color-scheme", "light");
  await expect(page.locator("#workspace-sidebar img[alt=TestImprint]")).toHaveAttribute("src", "/brand/testimprint-light.svg");
  await capture("preferences");
  await button("Focus mode", menu).click();
  await expect(sidebar).toBeHidden();
  await button("Exit focus mode").click();
  await expect(sidebar).toBeVisible();
  await page.reload();
  await expect(shell).toHaveCSS("color-scheme", "light");
  await expect(crumb).toContainText(title);
  await page.setViewportSize({ width: 768, height: 960 });
  await help.click();
  await capture("tablet");
  await closeMenu();
  await page.setViewportSize({ width: 390, height: 840 });
  await library();
  await expect(button("Remove this favorite", menu)).toBeVisible();
  await expect(menu.getByRole("link", { name: title })).toHaveAttribute("href", "/dashboard/test-cases/" + created.id);
  await capture("phone");
  await closeMenu();
  await page.setViewportSize({ width: 320, height: 710 });
  await button("New").click();
  await capture("narrow");
  await closeMenu();

  // Reuse the same browser storage for a different account on the same team.
  await visit(viewer);
  await expect(header).toHaveClass(/ti-compact/);
  await expect(shell).toHaveCSS("color-scheme", "dark");
  await expect(button("New")).toHaveCount(0);
  await expect(button("Notifications, 1 unread")).toBeVisible();
  await library();
  await expect(menu).toContainText("Pin a page");
  await expect(menu).not.toContainText(title);
  await closeMenu();
  await help.click();
  await expect(button("AI assistant")).toHaveCount(0);
  await capture("viewer");
  await closeMenu();
  assert.deepEqual(await runIds(), initialRuns, "Opening navbar tools must not launch or remove runs");
  assert.deepEqual(errors, []);
  console.log("Navbar UI passed for sidebar collapse and restoration, creation, runs, notifications, favorites, search, AI entry, appearance, focus, mobile and compact viewer isolation.");
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  await browser?.close();
  child?.kill("SIGTERM");
  await childExited;
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
