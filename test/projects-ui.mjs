import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chromium, expect } from "playwright/test";

// Use a built UI, real API/authentication, a disposable database and artifacts.
const directory = await mkdtemp(join(tmpdir(), "testimprint-project-ui-"));
Object.assign(process.env, {
  DATABASE_URL: `file:${join(directory, "test.db")}`,
  AUTH_SECRET: "project-ui-isolated-auth-over-thirty-two-characters",
  ENVIRONMENT_SECRET_KEY: "project-ui-isolated-encryption-over-thirty-two",
  NODE_ENV: "test",
});
await writeFile(join(directory, "test.db"), "");
const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
  env: process.env,
  encoding: "utf8",
});
assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts"),
  { createSessionToken } = await import("../src/server/auth.ts");
const reservation = createServer();
await new Promise((done) => reservation.listen(0, "127.0.0.1", done));
const port = reservation.address().port;
await new Promise((done) => reservation.close(done));
const origin = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ["--import", "tsx", "src/server/start.ts"], {
  env: {
    ...process.env,
    PORT: String(port),
    PUBLIC_APP_URL: origin,
    NODE_ENV: "production",
    RUN_QUEUE_WORKER_DISABLED: "1",
    SUITE_SCHEDULER_DISABLED: "1",
    HEALTH_TICK_DISABLED: "1",
    ARTIFACT_RETENTION_DISABLED: "1",
    SCREENSHOT_DIR: join(directory, "screenshots"),
    SNAPSHOT_DIR: join(directory, "snapshots"),
    REDIS_URL: "",
    ANTHROPIC_API_KEY: "",
    OTEL_EXPORTER_OTLP_ENDPOINT: "",
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "",
  browser;
child.stdout.on("data", (chunk) => {
  logs += chunk;
});
child.stderr.on("data", (chunk) => {
  logs += chunk;
});
const exited = new Promise((done) => child.once("exit", done));
try {
  const deadline = Date.now() + 30000;
  while (true) {
    try {
      if ((await fetch(`${origin}/readyz`)).ok) break;
    } catch {}
    if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Project UI server failed: ${logs}`);
    await new Promise((done) => setTimeout(done, 100));
  }
  const user = await prisma.user.create({
      data: {
        name: "Project Owner",
        email: "project-ui@testimprint.test",
        password: "unused",
        workspace: "Project UI",
      },
    }),
    workspace = await prisma.workspace.create({
      data: { name: "Project UI", slug: "project-ui", ownerId: user.id },
    });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role: "owner" } });
  const auth = await createSessionToken(user.id, workspace.id);
  async function api(path, method = "GET", body, authenticated = true) {
    const response = await fetch(`${origin}/api/${path}`, {
      method,
      headers: {
        ...(authenticated ? { Authorization: `Bearer ${auth}` } : {}),
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await response.json();
    assert(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(value)}`);
    return value;
  }
  const { project } = await api("projects", "POST", { name: "Checkout" });
  const first = await api("flows", "POST", { name: "Place order", projectId: project.id, steps: [] });
  const other = await api("flows", "POST", { name: "Find inventory", steps: [] });
  await api("suites", "POST", { name: "Cart smoke", projectId: project.id });
  const cart = await api("test-cases", "POST", { title: "Add to cart", projectId: project.id });
  await api("test-plan-templates", "POST", {
    name: "Cart regression", projectId: project.id, cases: [{ testCaseId: cart.id, assigneeId: user.id }],
  });
  await api("test-cases", "POST", { title: "Other project case" });
  await api("releases", "POST", { name: "Store release", projectId: project.id });
  await api("requirements", "POST", { key: "ORD-107", title: "Place an order", projectId: project.id });
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1380, height: 920 } });
  await context.addCookies([{ name: "session", value: auth, url: origin }]);
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const picker = (name) => button("Project: " + name);
  const menu = page.getByRole("dialog", { name: "Choose project" });
  const main = page.getByRole("main");
  const projectLink = (name) => main.getByRole("link", { name, exact: true });
  const article = (name) => main.getByRole("article", { name, exact: true });
  const unassigned = article("No project");
  const search = main.getByRole("searchbox", { name: "Search projects" });
  const sort = main.getByRole("combobox", { name: "Sort projects" });
  const assignment = page.getByRole("dialog", { name: "Assign items" });
  const kind = (name) => assignment.getByRole("checkbox", { name, exact: true });
  const destination = assignment.getByRole("combobox", { name: "Destination project" });
  const screenshot = async (name) => {
    if (process.env.UI_SCREENSHOT_DIR) {
      await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: join(process.env.UI_SCREENSHOT_DIR, name + ".png"),
        fullPage: true,
        animations: "disabled",
      });
    }
  };
  async function checkLayout() {
    await expect(search).toBeVisible();
    await expect(sort).toBeVisible();
    await expect(button("Assign items")).toBeVisible();
    await expect
      .poll(() =>
        main.evaluate((node) => {
          const controls = node.querySelectorAll("article, a, button, input, select");
          return (
            document.documentElement.scrollWidth <= innerWidth + 1 &&
            Array.from(controls).every((control) => {
              const { left, right } = control.getBoundingClientRect();
              return left >= -1 && right <= innerWidth + 1;
            })
          );
        }),
      )
      .toBe(true);
  }
  const resourceLabels = {
    flows: /\btests\b/i,
    suites: /suites?\b/i,
    "test-cases": /cases?\b/i,
    releases: /releases?\b/i,
    requirements: /requirements?\b/i,
  };
  async function resource(card, path, id, count) {
    const link = card.getByRole("link", { name: resourceLabels[path] });
    await expect(link).toHaveAttribute("href", "/dashboard/" + path + "?project=" + id);
    await expect(link).toHaveAccessibleName(new RegExp("\\b" + count + "\\b"));
    await expect(link).toContainText(String(count));
    return link;
  }
  async function manageProjects() {
    await checkLayout();
    const checkout = article("Checkout");
    await expect(projectLink("Checkout")).toHaveAttribute("href", "/dashboard/flows?project=" + project.id);
    await resource(checkout, "flows", project.id, 2);
    await resource(checkout, "suites", project.id, 1);
    await resource(checkout, "test-cases", project.id, 1);
    await resource(checkout, "releases", project.id, 1);
    await resource(checkout, "requirements", project.id, 1);
    await search.fill("ChEcK");
    await expect(checkout).toBeVisible();
    await expect(projectLink("Storefront")).toHaveCount(0);
    await search.fill("No such project");
    await expect(checkout).toHaveCount(0);
    await button("Clear search").click();
    await button("Actions for Checkout").click();
    await expect(button("Edit")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(button("Edit")).toBeHidden();
    await expect(button("Actions for Checkout")).toBeFocused();
    await button("Actions for Storefront").click();
    await button("Edit").click();
    await page.getByLabel("Project name").fill("Accounts");
    await page.getByLabel("Description").fill("Login and registration");
    await button("Save changes").click();
    await expect(picker("Accounts")).toBeVisible();
    await expect(article("Accounts")).toContainText("Login and registration");
    await search.fill("registration");
    await expect(article("Accounts")).toBeVisible();
    await expect(checkout).toHaveCount(0);
    await search.clear();
    const names = main.getByRole("link", { name: /^(Checkout|Accounts)$/ });
    await sort.selectOption("name");
    await expect(names).toHaveText(["Accounts", "Checkout"]);
    await sort.selectOption("size");
    await expect(names).toHaveText(["Checkout", "Accounts"]);
    await sort.selectOption("recent");
    await expect(names).toHaveText(["Accounts", "Checkout"]);

    // Deleting the selected project must unassign its case and clear the picker.
    await button("Assign items").click();
    await destination.selectOption({ label: "Accounts" });
    await expect(assignment.getByRole("checkbox")).toHaveCount(1);
    await expect(kind("Test cases")).not.toBeChecked();
    await expect(button("Review assignment")).toBeDisabled();
    await kind("Test cases").check();
    await button("Review assignment").click();
    await button("Assign 1 item").click();
    await expect(assignment).toBeHidden();
    const accounts = (await api("projects")).projects.find((item) => item.name === "Accounts");
    assert.equal(accounts.counts.testCases, 1);
    await resource(article("Accounts"), "test-cases", accounts.id, 1);
    await button("Actions for Accounts").click();
    await button("Delete").click();
    await expect(page.getByRole("dialog", { name: "Delete project" })).toContainText("Accounts");
    await button("Delete project").click();
    await expect(picker("All projects")).toBeVisible();
    await expect(projectLink("Accounts")).toHaveCount(0);
    const cases = await resource(unassigned, "test-cases", "none", 1);
    await cases.click();
    await expect(page).toHaveURL(origin + "/dashboard/test-cases?project=none");
    await expect(page.getByLabel("Select Other project case", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Select Add to cart", { exact: true })).toHaveCount(0);
  }
  async function largeWorkspace() {
    // Reproduce the original counts in a separate workspace. The 838 cases
    // exceed the selection limit for moving individual rows in the library.
    const team = await prisma.workspace.create({
      data: { name: "QA Team", slug: "qa-team", ownerId: user.id },
    });
    const owner = { workspaceId: team.id, userId: user.id };
    await prisma.workspaceMember.create({ data: { ...owner, role: "owner" } });
    const target = await prisma.project.create({
      data: {
        workspaceId: team.id,
        createdById: user.id,
        name: "Test Project",
        nameKey: "test project",
        description: "Test project",
      },
    });
    await prisma.flow.createMany({
      data: ["Sign in", "Browse", "Sign out"].map((name) => ({ ...owner, name, steps: "[]" })),
    });
    await prisma.suite.create({ data: { ...owner, name: "Smoke tests" } });
    await prisma.testCase.createMany({
      data: Array.from({ length: 838 }, (_, index) => ({ ...owner, title: "Regression case " + (index + 1) })),
    });
    await context.addCookies([{ name: "session", value: await createSessionToken(user.id, team.id), url: origin }]);
    await page.setViewportSize({ width: 1920, height: 884 });
    await page.goto(origin + "/dashboard/projects?project=" + target.id);
    await expect(picker("Test Project")).toBeVisible();
    await expect(projectLink("Test Project")).toBeVisible();
    await expect(projectLink("No project")).toHaveAttribute("href", "/dashboard/flows?project=none");
    await expect(unassigned.getByRole("heading")).toContainText("842 unassigned items");
    await resource(unassigned, "flows", "none", 3);
    await resource(unassigned, "suites", "none", 1);
    await resource(unassigned, "test-cases", "none", 838);
    const shell = page.locator(".workspace-shell");
    const heading = main.getByRole("heading", { name: "Projects", level: 1 });
    await expect(shell).toHaveCSS("color-scheme", "dark");
    await checkLayout();
    await screenshot("projects-example-dark");
    for (const theme of ["Light", "Dark"]) {
      await button("Help and preferences").click();
      await button(theme).click();
      await heading.click();
      await expect(page.getByRole("region", { name: "Workspace menu" })).toBeHidden();
      await expect(shell).toHaveCSS("color-scheme", theme.toLowerCase());
      const logo = page.locator("#workspace-sidebar img[alt=TestImprint]");
      if (theme === "Light") await expect(logo).toHaveAttribute("src", "/brand/testimprint-light.svg");
      await logo.evaluate((image) => image.decode());
      if (theme === "Light") await screenshot("projects-example-light");
    }
    await page.setViewportSize({ width: 320, height: 680 });
    await checkLayout();
    await screenshot("projects-example-narrow");
    await page.setViewportSize({ width: 390, height: 844 });
    await checkLayout();
    await screenshot("projects-example-mobile");
    await button("Assign items").click();
    await destination.selectOption(target.id);
    await expect(assignment.getByRole("checkbox")).toHaveCount(3);
    for (const name of ["Tests", "Suites", "Test cases"]) await expect(kind(name)).not.toBeChecked();
    await kind("Test cases").check();
    await button("Review assignment").click();
    await expect(button("Assign 838 items")).toBeVisible();
    await expect(assignment).toContainText("Test Project");
    await screenshot("projects-assignment-review");
    await button("Assign 838 items").click();
    await expect(assignment).toBeHidden();
    await resource(article("Test Project"), "test-cases", target.id, 838);
    await resource(unassigned, "flows", "none", 3);
    await resource(unassigned, "suites", "none", 1);
    assert.equal(await prisma.testCase.count({ where: { workspaceId: team.id, projectId: target.id } }), 838);

    // A concurrent addition invalidates the review. Neither selected type should move.
    await button("Assign items").click();
    await destination.selectOption(target.id);
    await expect(kind("Test cases")).toHaveCount(0);
    await kind("Tests").check();
    await kind("Suites").check();
    await button("Review assignment").click();
    await expect(button("Assign 4 items")).toBeVisible();
    await prisma.flow.create({ data: { ...owner, name: "New test", steps: "[]" } });
    await button("Assign 4 items").click();
    await expect(assignment.getByRole("alert")).toContainText(/selection changed/i);
    await expect(button("Assign 4 items")).toHaveCount(0);
    const remaining = { workspaceId: team.id, projectId: null };
    assert.equal(await prisma.flow.count({ where: remaining }), 4);
    assert.equal(await prisma.suite.count({ where: remaining }), 1);
    await button("Review assignment").click();
    await button("Assign 5 items").click();
    await expect(assignment).toBeHidden();
    await resource(article("Test Project"), "flows", target.id, 4);
    await resource(article("Test Project"), "suites", target.id, 1);
    await expect(button("Assign items")).toHaveCount(0);
  }
  try {
    await page.goto(origin + "/dashboard/flows");
    await button("Find inventory").waitFor();
    await picker("All projects").click();
    await menu.getByRole("searchbox").fill("check");
    await menu.getByRole("button", { name: /Checkout/ }).click();
    await page.waitForURL("**/dashboard/flows?project=" + project.id);
    await button("Place order").waitFor();
    assert.equal(await button("Find inventory").count(), 0);
    await page.reload();
    await picker("Checkout").waitFor();
    await page.goto(origin + "/dashboard/flows");
    await picker("Checkout").waitFor();
    await page.waitForURL("**/dashboard/flows?project=" + project.id);
    await picker("Checkout").click();
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    assert(await picker("Checkout").evaluate((node) => document.activeElement === node));
    await picker("Checkout").click();
    await menu.getByRole("button", { name: "All projects" }).click();
    await page.getByLabel("Select Find inventory").check();
    await button("Move to project…").click();
    const move = page.getByRole("dialog", { name: "Move to project" });
    await move.getByRole("combobox").selectOption(project.id);
    await move.getByRole("button", { name: "Move", exact: true }).click();
    await move.waitFor({ state: "hidden" });
    assert.equal((await api("flows/" + other.id)).projectId, project.id);
    await picker("All projects").click();
    await menu.getByRole("link", { name: "Manage projects" }).click();
    await button("New project").click();
    await page.getByLabel("Project name").fill("Storefront");
    await button("Create project").click();
    await picker("Storefront").waitFor();
    await screenshot("projects");
    await manageProjects();
    await page.goto(origin + "/dashboard/flows?project=removed");
    await picker("All projects").waitFor();
    await button("Place order").waitFor();
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await button("Open navigation").click();
    await picker("All projects").click();
    await menu.getByRole("searchbox").waitFor();
    await screenshot("projects-menu");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await menu.getByRole("button", { name: /Checkout/ }).click();
    await button("Place order").waitFor();
    await button("Find inventory").waitFor();
    await screenshot("projects-mobile");
    assert.equal((await api("flows/" + first.id)).projectId, project.id);
    // Return via the sidebar while the project library is still cached. A page
    // reload would hide a missing invalidation after API test creation.
    await button("New test").click();
    await button("New API test").click();
    await page.getByRole("textbox", { name: "Test name", exact: true }).fill("Checkout health");
    await button("Create API test").click();
    await page.waitForURL("**/dashboard/flows/*");
    await button("Open navigation").click();
    await page
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Tests", exact: true })
      .click();
    await page.waitForURL("**/dashboard/flows?project=" + project.id);
    await button("Checkout health").waitFor();
    for (const [path, title] of [
      ["suites", "Cart smoke"],
      ["test-cases", "Add to cart"],
      ["releases", "Store release"],
      ["requirements", "Place an order"],
    ]) {
      await page.goto(origin + "/dashboard/" + path);
      await page.waitForURL("**/dashboard/" + path + "?project=" + project.id);
      await page
        .getByLabel("Select " + title, { exact: true })
        .first()
        .waitFor();
      await screenshot("projects-" + path);
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        path + " must fit on a phone",
      );
      assert.equal(await page.getByText("Other project case", { exact: true }).count(), 0);
    }
    await prisma.workspaceMember.updateMany({ where: { userId: user.id }, data: { role: "viewer" } });
    await page.goto(origin + "/dashboard/projects");
    await page.getByRole("link", { name: "Checkout", exact: true }).waitFor();
    assert.equal(await button("New project").count(), 0);
    assert.equal(await button("Delete").count(), 0);
    await resource(unassigned, "test-cases", "none", 1);
    await expect(button("Actions for Checkout")).toHaveCount(0);
    await expect(button("Assign items")).toHaveCount(0);
    await article("Checkout").getByRole("link", { name: "Templates · 1 in Checkout" }).click();
    await expect(main.getByRole("heading", { name: /Cart regression/ })).toBeVisible();
    assert.equal(new URL(page.url()).searchParams.get("project"), project.id);
    await expect(button("New run")).toHaveCount(0);
    await expect(button("Edit template")).toHaveCount(0);
    await expect(button("New template")).toHaveCount(0);
    await page.goto(origin + "/dashboard/flows");
    await button("Place order").waitFor();
    assert.equal(await page.getByLabel("Select Place order").count(), 0);
    await largeWorkspace();
    assert.deepEqual(errors, []);
    console.log(
      "Projects browser checks passed desktop, mobile, themes, keyboard, persistence, management and bulk assignment.",
    );
  } catch (error) {
    await screenshot("projects-failure");
    console.error(page.url(), errors, (await page.locator("body").innerText()).slice(0, 900));
    throw error;
  }
} finally {
  await browser?.close();
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
  await exited;
  clearTimeout(timer);
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
