// After npm run build, run node --import tsx test/system-updates-ui.mjs.
// Exercise real sessions, API and inbox on loopback. Only the host service is simulated.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";

const directory = await mkdtemp(join(tmpdir(), "testimprint-updates-ui-"));
const database = join(directory, "updates.db");
const output = process.env.UI_SCREENSHOT_DIR;
const inbox = join(directory, "inbox");
const status = join(directory, "status", "status.json");
const now = () => new Date().toISOString();
const release = { build: "0.2.3", sha256: "c".repeat(64), source: "feed", compatible: true, notes: "Adds release checks and improves browser recording." };
const rollback = { build: "0.2.1", sha256: "a".repeat(64), source: "previous", compatible: true, notes: "" };
const host = {
  current: "0.2.2", previous: rollback.build, updatedAt: now(), feedEnabled: true, checkedAt: null, checkError: null,
  release, rollback, active: null, history: [], recoveryRequired: false,
  // A different digest for the same tag must never unlock installation.
  preflight: { ...release, sha256: "d".repeat(64), at: now(), passed: true, migrationChange: false, message: "" },
};
const publish = async patch => {
  Object.assign(host, { updatedAt: now() }, patch);
  await writeFile(status + ".tmp", JSON.stringify(host));
  await rename(status + ".tmp", status);
};

let prisma, server, browser;
try {
  Object.assign(process.env, {
    NODE_ENV: "production", TESTIMPRINT_DEPLOYMENT_MODE: "self-hosted", DATABASE_URL: "file:" + database,
    AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(), CHECKPOINT_DISABLE: "1", REDIS_URL: "",
    RUN_QUEUE_WORKER_DISABLED: "1", SUITE_SCHEDULER_DISABLED: "1",
    SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots"),
    TESTIMPRINT_BUILD: host.current, TESTIMPRINT_UPDATE_CATALOG: join(directory, "catalog.json"),
    TESTIMPRINT_UPDATE_DIR: "", TESTIMPRINT_UPDATE_OPERATORS: "",
  });
  await mkdir(inbox);
  await mkdir(join(directory, "status"));
  if (output) await mkdir(output, { recursive: true });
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
  const person = name => prisma.user.create({ data: { name, email: name + "@updates.test", password: "", workspace: "Shop" } });
  const owner = await person("Owner");
  const admin = await person("Admin");
  const viewer = await person("Viewer");
  const workspace = await prisma.workspace.create({ data: {
    name: "Shop", slug: "shop", ownerId: owner.id, members: { create: [
      { userId: owner.id, role: "owner" }, { userId: admin.id, role: "admin" }, { userId: viewer.id, role: "viewer" },
    ] },
  } });
  process.env.TESTIMPRINT_UPDATE_OPERATORS = owner.id;

  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
  const desktop = { width: 1440, height: 960 };
  const context = await browser.newContext({ viewport: desktop, timezoneId: "America/New_York" });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const button = name => page.getByRole("button", { name, exact: true });
  const visit = async user => {
    await context.addCookies([{ name: "session", value: await createSessionToken(user.id, workspace.id), url: origin }]);
    await page.goto(origin + "/dashboard/settings?tab=updates");
    await expect(button("System updates")).toHaveAttribute("aria-pressed", "true");
  };
  const capture = async name => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    if (output) await page.screenshot({ path: join(output, name + ".png"), animations: "disabled", fullPage: true });
  };
  const receive = async (action, target) => {
    await expect(page.getByText(/Waiting for the appliance to acknowledge/)).toBeVisible();
    const request = JSON.parse(await readFile(join(inbox, "job.json"), "utf8"));
    expect(request).toMatchObject({ action, current: host.current, actorId: owner.id, workspaceId: workspace.id });
    if (target) expect(request).toMatchObject({ build: target.build, sha256: target.sha256 });
    await rm(join(inbox, "job.json"));
    return { ...request, build: request.build ?? null, scheduledAt: request.scheduledAt ?? null, updatedAt: now(), message: "" };
  };
  const refresh = async patch => {
    await publish(patch);
    await button("Refresh status").click();
    await expect(page.getByText(/Waiting for the appliance to acknowledge/)).toHaveCount(0);
  };
  const complete = async (job, patch = {}, phase = "succeeded") => {
    await refresh({ active: null, history: [{ ...job, phase }, ...host.history], ...patch });
  };

  await visit(viewer);
  await expect(page.getByText(/requires the Manage operations permission/)).toBeVisible();
  await expect(button("Upload package")).toHaveCount(0);
  await visit(admin);
  await expect(page.getByText("Operator access required")).toBeVisible();
  await expect(button("Check for updates")).toHaveCount(0);
  await page.getByRole("link", { name: "Workspace update requests" }).click();
  await expect(button("Appliance updates")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("link", { name: "System updates" }).click();
  await expect(page.getByText("Operator access required")).toBeVisible();
  await visit(owner);
  await expect(page.getByText("Service disabled")).toBeVisible();
  await expect(page.getByRole("link", { name: "Appliance guide" })).toHaveAttribute("href", "/docs/update-center");
  await expect(button("Upload package")).toHaveCount(0);
  await capture("updates-disabled");
  process.env.TESTIMPRINT_UPDATE_DIR = directory;
  await refresh({ updatedAt: "2020-01-01T00:00:00.000Z" });
  await expect(page.getByText("Status out of date")).toBeVisible();
  await expect(button("Check for updates")).toHaveCount(0);
  await refresh({});
  await expect(page.getByText(release.notes)).toBeVisible();
  await expect(button("Update now")).toHaveCount(0);
  await button("Check for updates").click();
  const check = await receive("check");
  await expect(button("Check compatibility")).toBeDisabled();
  await complete(check, { checkedAt: now() });
  await button("Check compatibility").click();
  const preflight = await receive("preflight", release);
  const passed = { ...release, at: now(), passed: true, message: "Backup space and target verified.", migrationChange: true };
  await complete(preflight, { preflight: passed });
  await expect(button("Update now")).toBeEnabled();
  await capture("updates-ready");
  await page.setViewportSize({ width: 375, height: 812 });
  await capture("updates-mobile");
  await button("Schedule update").click();
  const start = page.getByLabel(/Maintenance start/);
  await start.fill("2020-01-01T09:30");
  await button("Confirm schedule").click();
  await expect(page.getByText(/Choose a future time/)).toBeVisible();
  const local = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10) + "T09:30";
  await start.fill(local);
  const utc = await start.evaluate(input => new Date(input.value).toISOString());
  await capture("updates-schedule");
  await button("Confirm schedule").click();
  const scheduled = await receive("apply", release);
  expect(scheduled).toMatchObject({ confirm: true, scheduledAt: utc });
  await refresh({ active: { ...scheduled, phase: "scheduled" } });
  await button("Cancel scheduled update").click();
  const cancel = await receive("cancel");
  expect(cancel.jobId).toBe(scheduled.id);
  await complete(cancel);
  await page.setViewportSize(desktop);

  await button("Update now").click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button("Update now")).toBeFocused();
  await button("Update now").click();
  await button("Confirm update").click();
  const update = await receive("apply", release);
  expect(update).toMatchObject({ confirm: true, scheduledAt: null });
  await refresh({ active: { ...update, phase: "backup" } });
  await expect(page.getByText("Creating backup")).toBeVisible();
  await expect(button("Upload package")).toBeDisabled();
  await page.route("**/api/update-center/system", route => route.abort(), { times: 1 });
  await button("Refresh status").click();
  await expect(page.getByText(/Reconnecting to the appliance/)).toBeVisible();
  await publish({ active: { ...update, phase: "health" } });
  await expect(page.getByText("Checking service health")).toBeVisible({ timeout: 8_000 });
  await complete({ ...update, message: "Installation interrupted" }, { recoveryRequired: true }, "recovery");
  await expect(page.getByRole("heading", { name: "Manual recovery required" })).toBeVisible();
  await expect(button("Upload package")).toHaveCount(0);

  await refresh({ recoveryRequired: false, feedEnabled: false, release: null, rollback: { ...rollback, compatible: false } });
  await expect(page.getByText(/Offline mode/)).toBeVisible();
  await expect(button("Check for updates")).toHaveCount(0);
  const file = page.getByLabel("Update package");
  const bytes = Buffer.from([0, 255, 3, 45]);
  await file.setInputFiles({ name: "wrong.ova", mimeType: "application/octet-stream", buffer: bytes });
  await expect(page.getByText(/Choose a nonempty/)).toBeVisible();
  await file.setInputFiles({ name: "new.tiupdate", mimeType: "application/octet-stream", buffer: bytes });
  const upload = await receive("upload");
  expect(await readFile(join(inbox, upload.id + ".tiupdate"))).toEqual(bytes);
  await complete({ ...upload, message: "Invalid signature" }, {}, "failed");
  await expect(page.getByRole("alert")).toContainText("Invalid signature");
  await page.getByText(/Roll back to/).click();
  await expect(page.getByText(/Image rollback is unavailable/)).toBeVisible();
  await expect(button("Roll back now")).toHaveCount(0);
  await refresh({ rollback });
  await button("Check rollback compatibility").click();
  await complete(await receive("preflight", rollback), { preflight: { ...passed, ...rollback, migrationChange: false } });
  await button("Roll back now").click();
  await button("Confirm rollback").click();
  const revert = await receive("rollback", rollback);
  expect(revert.confirm).toBe(true);
  await complete(revert);
  await expect(page.getByRole("region", { name: "Update history" })).toContainText("Rollback");
  expect(errors).toEqual([]);
  console.log("System updates UI passed for permissions, receipts, release checks, scheduling, cancellation, restart, offline upload, recovery and rollback.");
} finally {
  await browser?.close();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
