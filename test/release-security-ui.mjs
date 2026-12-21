import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

// Run after npm run build. A synthetic Cloud workspace and a loopback server
// exercise the real hosted permissions, SPA, report import and approval paths.
await withHostedAuth("production", async ({ prisma }) => {
  const { createApp } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const output = process.env.UI_SCREENSHOT_DIR;
  const errors = [];
  let browser, server;
  try {
    const owner = await prisma.user.create({ data: {
      email: "owner@release.example", password: "", workspace: "Payments", emailVerified: new Date(),
    } });
    const workspace = await prisma.workspace.create({ data: {
      name: "Payments", slug: "payments", ownerId: owner.id, members: { create: { userId: owner.id, role: "owner" } },
    } });
    const test = await prisma.testCase.create({ data: {
      workspaceId: workspace.id, userId: owner.id, title: "Confirm payment", status: "active",
      steps: { create: [{ position: 0, instruction: "Review order", expectedResult: "Order confirmed" }] },
    } });
    const origin = await new Promise((resolve, reject) => {
      server = serve({ fetch: createApp().fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => {
        resolve("http://127.0.0.1:" + port);
      });
      server.once("error", reject);
    });
    process.env.PUBLIC_APP_URL = origin;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1366, height: 920 } });
    page.on("pageerror", error => errors.push(error.message));
    await page.context().addCookies([{ name: "session", value: await createSessionToken(owner.id, workspace.id), url: origin }]);
    async function write(path, data, method = "POST") {
      const response = await page.request.fetch(origin + "/api/" + path, { method, data });
      expect(response.ok(), path + " " + response.status()).toBeTruthy();
      return response.json();
    }
    const release = await write("releases", { name: "Checkout 1.0" });
    const plan = await write("test-plans", { name: "Smoke checks", releaseId: release.id, testCaseIds: [test.id] });
    await write("test-plans/" + plan.id + "/cases/" + plan.cases[0].id, {
      status: "passed", stepResults: [{ index: 0, status: "passed" }],
    }, "PATCH");
    const commitSha = "cab1d5078cff78be3c559987d80a09cb6092b43f";
    const report = await write("quality/security-reports", {
      name: "Checkout dependencies", format: "npm-audit", commitSha,
      report: { auditReportVersion: 2, vulnerabilities: {}, metadata: {
        vulnerabilities: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 },
      } },
    });
    const legacy = await write("quality/security-reports", {
      name: "Old SARIF", format: "sarif", commitSha,
      report: { version: "2.1.0", runs: [{ tool: { driver: { name: "Fixture" } }, results: [] }] },
    });
    const original = await prisma.labRecord.findUniqueOrThrow({ where: { id: legacy.id } });
    const summary = JSON.parse(original.data);
    delete summary.sarifParserVersion;
    await prisma.labRecord.update({ where: { id: legacy.id }, data: { data: JSON.stringify(summary) } });
    await page.goto(origin + "/dashboard/releases/" + release.id);
    const button = name => page.getByRole("button", { name, exact: true });
    const security = page.getByRole("region", { name: "Release security" });
    const approve = button("Approve release");
    const checkWidth = async () => {
      expect(await security.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    };
    await expect(approve).toBeEnabled();
    await button("Require a report").click();
    await expect(approve).toBeDisabled();
    await security.getByLabel("Release commit SHA").fill(commitSha);
    await expect(security.getByText(/Reimport older SARIF reports/)).toBeVisible();
    await expect(security.locator("option").filter({ hasText: "Old SARIF" })).toHaveCount(0);
    await button("Save requirement").click();
    await expect(security.getByText("Blocked", { exact: true })).toBeVisible();
    await expect(approve).toBeDisabled();
    await page.setViewportSize({ width: 375, height: 812 });
    await button("Edit requirement").click();
    await security.getByRole("combobox", { name: "Security report" }).selectOption(report.id);
    await checkWidth();
    await button("Save requirement").click();
    await expect(approve).toBeEnabled();
    await expect(security.getByText(report.name, { exact: true })).toBeVisible();
    await expect(security.getByRole("link", { name: "View security report" }))
      .toHaveAttribute("href", "/dashboard/security?report=" + report.id);
    await checkWidth();
    if (output) {
      await mkdir(output, { recursive: true });
      await security.screenshot({ path: join(output, "release-security-mobile.png"), animations: "disabled" });
    }
    await page.setViewportSize({ width: 1366, height: 920 });
    await approve.click();
    await expect(button("Reopen release")).toBeVisible();
    await expect(button("Edit requirement")).toHaveCount(0);
    await checkWidth();
    if (output) await page.screenshot({ path: join(output, "release-security.png"), fullPage: true, animations: "disabled" });
    expect(errors).toEqual([]);
    console.log("Hosted release approval and security evidence passed on desktop and mobile.");
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
  }
});
