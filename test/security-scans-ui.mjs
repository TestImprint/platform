import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

await withHostedAuth("production", async ({ prisma }) => {
  process.env.TESTIMPRINT_DEPLOYMENT_MODE = "self-hosted";
  Object.assign(process.env, { RUN_QUEUE_WORKER_DISABLED: "1", QUALITY_LAB_WORKER_DISABLED: "1", HEALTH_TICK_DISABLED: "1" });
  const { createApp } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const owner = await prisma.user.create({ data: {
    name: "Scan Owner", email: "scan-owner@example.test", password: "", workspace: "Scan UI", emailVerified: new Date(),
  } });
  const viewer = await prisma.user.create({ data: {
    name: "Scan Viewer", email: "scan-viewer@example.test", password: "", workspace: "Scan UI", emailVerified: new Date(),
  } });
  const workspace = await prisma.workspace.create({ data: {
    name: "Scan UI", slug: "scan-ui", ownerId: owner.id,
    members: { create: [{ userId: owner.id, role: "owner" }, { userId: viewer.id, role: "viewer" }] },
  } });
  let server, browser;
  try {
    const origin = await new Promise((resolve, reject) => {
      server = serve({ fetch: createApp().fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => resolve("http://127.0.0.1:" + port));
      server.once("error", reject);
    });
    process.env.PUBLIC_APP_URL = origin;
    browser = await chromium.launch();
    const errors = [];
    const targets = [
      { id: "edge", name: "Edge gateway", host: "edge.example.test", ports: [80, 443], configHash: "a".repeat(64) },
      { id: "api", name: "API staging", host: "api.example.test", ports: [443, 8443], configHash: "b".repeat(64) },
    ];
    const scans = [{ id: "previous", status: "completed", version: 2, targetId: "edge", targetName: "Edge gateway",
      createdAt: "2026-12-19T12:00:00.000Z", completedAt: "2026-12-19T12:01:00.000Z", reportId: "report-previous",
      summary: { openPorts: 2, findings: 1, coverageComplete: true } },
    { id: "incomplete", status: "completed", version: 2, targetId: "edge", targetName: "Database boundary",
      createdAt: "2026-12-18T12:00:00.000Z", completedAt: "2026-12-18T12:01:00.000Z",
      summary: { openPorts: 0, findings: 0, coverageComplete: false } },
    { id: "running", status: "running", version: 3, targetId: "edge", targetName: "Perimeter running",
      createdAt: "2026-12-20T11:00:00.000Z" }];
    const posts = [];
    const cancelPosts = [];
    const detailRequests = [];
    const schedulePosts = [];
    const schedulePatches = [];
    const scheduleRecords = [{ id: "weekly", name: "Weekly edge", status: "active", version: 1, canResume: true,
      targetId: "edge", intervalHours: 168, nextRunAt: "2026-12-27T12:00:00.000Z",
      lastJobId: "previous", lastAttemptAt: "2026-12-19T12:00:00.000Z" }];
    async function mockScans(page) {
      await page.route(url => url.pathname === "/api/quality/security-scans/capabilities", route => route.fulfill({
        status: 200, contentType: "application/json", body: JSON.stringify({ enabled: true, targets }),
      }));
      await page.route(url => url.pathname === "/api/quality/security-scans", async route => {
        if (route.request().method() === "GET") return route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify({ scans }),
        });
        posts.push(route.request().postDataJSON());
        const scan = { id: "queued", status: "queued", version: 1, targetId: posts.at(-1).targetId,
          targetName: "API staging", createdAt: "2026-12-20T12:00:00.000Z" };
        scans.unshift(scan);
        return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ scan }) });
      });
      await page.route(url => url.pathname.startsWith("/api/quality/security-scans/") && !url.pathname.endsWith("/capabilities") && !url.pathname.endsWith("/cancel"), route => {
        detailRequests.push(route.request().url());
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ scan: {
          ...scans.find(scan => scan.id === route.request().url().split("/").at(-1)),
          observations: [{ address: "192.0.2.10", port: 443, status: "open", tls: {
            status: "invalid", authorized: false, protocol: "TLSv1.3", validTo: "2026-12-01T00:00:00.000Z",
            reason: "Certificate expired.",
          } }],
          findings: [{ id: "TLS_CERT_EXPIRED", severity: "high", address: "192.0.2.10", port: 443,
            evidence: "The certificate has expired." }],
        } }) });
      });
      await page.route(url => url.pathname.startsWith("/api/quality/security-scans/") && url.pathname.endsWith("/cancel"), route => {
        const id = route.request().url().split("/").at(-2);
        const body = route.request().postDataJSON();
        cancelPosts.push({ id, body });
        const scan = scans.find(item => item.id === id);
        Object.assign(scan, { status: "canceled", version: scan.version + 1 });
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ scan }) });
      });
      await page.route(url => url.pathname === "/api/quality/security-schedules", route => {
        if (route.request().method() === "GET") {
          const cursor = new URL(route.request().url()).searchParams.get("cursor");
          return route.fulfill({ status: 200, json: cursor === "weekly"
            ? { records: [{ ...scheduleRecords.at(-1), id: "old", name: "Previous owner", status: "paused", canResume: false }] }
            : { records: scheduleRecords, nextCursor: "weekly" } });
        }
        const body = route.request().postDataJSON();
        schedulePosts.push(body);
        const record = { id: "created", name: body.name, status: "active", version: 1, canResume: true,
          targetId: body.targetId, intervalHours: body.intervalHours, nextRunAt: "2026-12-22T12:00:00.000Z" };
        scheduleRecords.unshift(record);
        return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ record }) });
      });
      await page.route(url => url.pathname.startsWith("/api/quality/security-schedules/"), route => {
        const id = route.request().url().split("/").at(-1);
        const body = route.request().postDataJSON();
        schedulePatches.push(body);
        const record = scheduleRecords.find(item => item.id === id);
        Object.assign(record, { status: body.status, version: record.version + 1 });
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ record }) });
      });
    }
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    await context.addCookies([{ name: "session", value: await createSessionToken(owner.id, workspace.id), url: origin }]);
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await mockScans(page);
    await page.goto(origin + "/dashboard/security");
    const main = page.getByRole("main");
    await main.getByRole("button", { name: "Scans", exact: true }).click();
    await expect(main.getByRole("heading", { name: "Network scans" })).toBeVisible();
    const launch = main.getByRole("form", { name: "Run network scan" });
    await expect(main.getByRole("region", { name: "Approved targets" }).getByText("TCP 80, 443")).toBeVisible();
    await expect(launch.getByRole("button", { name: "Run scan" })).toBeDisabled();
    const launchConsent = launch.getByLabel("I am authorized to test this target.");
    await launchConsent.check();
    await launch.getByLabel("Target", { exact: true }).selectOption("api");
    await expect(launchConsent).not.toBeChecked();
    await expect(launch.getByRole("button", { name: "Run scan" })).toBeDisabled();
    await launchConsent.check();
    // A reconfiguration can change pinned addresses without changing the display name or host.
    targets[1].configHash = "c".repeat(64);
    await main.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(launchConsent).not.toBeChecked();
    await launchConsent.check();
    await launch.getByRole("button", { name: "Run scan" }).click();
    await expect(main.getByText("Scan queued. Progress appears in scan history.")).toBeVisible();
    assert.deepEqual(posts, [{ targetId: "api", targetConfigHash: targets[1].configHash, authorized: true }]);
    await expect(main.getByRole("region", { name: "Scan history" }).getByText("Queued")).toBeVisible();
    await expect(main.getByRole("link", { name: "View findings →" })).toHaveAttribute("href", /\/dashboard\/security\?report=report-previous$/);
    await expect(launch.getByLabel("I am authorized to test this target.")).not.toBeChecked();
    const incomplete = main.locator(".sc-scan-row").filter({ hasText: "Database boundary" });
    await expect(incomplete.getByText("0 open ports · 0 findings")).toBeVisible();
    await expect(incomplete.getByText("Coverage incomplete")).toBeVisible();
    assert.equal(detailRequests.length, 0, "Scan details must load only after expansion");
    await main.locator(".sc-scan-row").filter({ hasText: "Edge gateway" }).getByRole("button", { name: "View details" }).click();
    await expect(main.getByText("TLS invalid")).toBeVisible();
    await expect(main.getByText("Certificate expired.")).toBeVisible();
    await expect(main.getByText("TLS_CERT_EXPIRED")).toBeVisible();
    assert.equal(detailRequests.length, 1);
    const schedules = main.getByRole("region", { name: "Scheduled scans" });
    await schedules.getByRole("button", { name: "Next schedules" }).click();
    await expect(schedules.getByText("Previous owner")).toBeVisible();
    await expect(schedules.getByText("Only the schedule creator can resume scans.")).toBeVisible();
    await expect(schedules.getByRole("button", { name: "Resume schedule" })).toHaveCount(0);
    await schedules.getByRole("button", { name: "Previous schedules" }).click();
    await expect(schedules.getByText("Weekly edge")).toBeVisible();
    const create = schedules.getByRole("form", { name: "Create scan schedule" });
    await expect(create.getByRole("button", { name: "Create schedule" })).toBeDisabled();
    const createConsent = create.getByLabel("I am authorized to schedule scans of this target.");
    await createConsent.check();
    await create.getByLabel("Target", { exact: true }).selectOption("api");
    await expect(createConsent).not.toBeChecked();
    await expect(create.getByRole("button", { name: "Create schedule" })).toBeDisabled();
    await create.getByLabel("Interval in hours").fill("48");
    await create.getByLabel("Schedule name").fill("API twice weekly");
    await create.getByLabel("I am authorized to schedule scans of this target.").check();
    await create.getByRole("button", { name: "Create schedule" }).click();
    await expect(schedules.getByText("API twice weekly")).toBeVisible();
    assert.deepEqual(schedulePosts, [{ targetId: "api", targetConfigHash: targets[1].configHash, intervalHours: 48, authorized: true, name: "API twice weekly" }]);
    const weekly = schedules.getByRole("listitem").filter({ hasText: "Weekly edge" });
    await weekly.getByRole("button", { name: "Pause schedule" }).click();
    await expect(weekly.getByRole("button", { name: "Resume schedule" })).toBeDisabled();
    const resumeConsent = weekly.getByLabel("I am authorized to resume scans of this target.");
    await resumeConsent.check();
    targets[0].configHash = "d".repeat(64);
    await main.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(resumeConsent).not.toBeChecked();
    await expect(weekly.getByRole("button", { name: "Resume schedule" })).toBeDisabled();
    await resumeConsent.check();
    await weekly.getByRole("button", { name: "Resume schedule" }).click();
    await expect(weekly.getByRole("button", { name: "Pause schedule" })).toBeVisible();
    assert.deepEqual(schedulePatches, [{ version: 1, status: "paused" }, { version: 2, status: "active", authorized: true, targetConfigHash: targets[0].configHash }]);
    const queued = main.locator(".sc-scan-row").filter({ hasText: "API staging" });
    await queued.getByRole("button", { name: "Cancel scan" }).click();
    await expect(queued.getByText("Canceled")).toBeVisible();
    assert.deepEqual(cancelPosts, [{ id: "queued", body: { version: 1 } }]);

    await page.setViewportSize({ width: 375, height: 812 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), "Scans should fit a phone viewport");
    if (process.env.UI_SCREENSHOT_DIR) {
      await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, "security-scans-mobile.png"), fullPage: true });
    }

    const readonly = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await readonly.addCookies([{ name: "session", value: await createSessionToken(viewer.id, workspace.id), url: origin }]);
    const viewerPage = await readonly.newPage();
    viewerPage.on("pageerror", error => errors.push(error.message));
    await mockScans(viewerPage);
    await viewerPage.goto(origin + "/dashboard/security");
    await viewerPage.getByRole("main").getByRole("button", { name: "Scans", exact: true }).click();
    const viewerMain = viewerPage.getByRole("main");
    await expect(viewerMain.getByRole("form", { name: "Run network scan" }).getByRole("button", { name: "Run scan" })).toBeDisabled();
    await expect(viewerMain.getByRole("region", { name: "Scan history" }).getByText("Canceled")).toBeVisible();
    await expect(viewerMain.getByRole("button", { name: "Cancel scan" })).toHaveCount(0);
    await expect(viewerMain.getByLabel("I am authorized to test this target.")).toHaveCount(0);
    await expect(viewerMain.getByRole("form", { name: "Create scan schedule" }).getByRole("button", { name: "Create schedule" })).toBeDisabled();
    await expect(viewerMain.getByRole("button", { name: "Pause schedule" })).toHaveCount(0);
    assert.deepEqual(errors, []);
    console.log("Security scans UI passed target selection, authorization, coverage, lazy TLS details, schedules, versioned cancellation, viewer permissions and mobile layout.");
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
});
