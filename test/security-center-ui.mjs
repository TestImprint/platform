import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

function fixture(vulnerabilities) {
  const counts = { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 };
  const packages = {};
  for (const [name, severity] of Object.entries(vulnerabilities)) {
    packages[name] = { name, severity, via: ["redacted-private-fixture"] };
    counts[severity]++;
    counts.total++;
  }
  return { auditReportVersion: 2, vulnerabilities: packages, metadata: { vulnerabilities: counts } };
}

await withHostedAuth("production", async ({ prisma }) => {
  const { createApp } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const output = process.env.UI_SCREENSHOT_DIR;
  const errors = [];
  let server, browser;
  try {
    const owner = await prisma.user.create({ data: {
      name: "Alex Chen", email: "qa@example.test", password: "", workspace: "Atlas", emailVerified: new Date(),
    } });
    const workspace = await prisma.workspace.create({ data: {
      name: "Atlas", slug: "atlas", ownerId: owner.id, members: { create: { userId: owner.id, role: "owner" } },
    } });
    const origin = await new Promise((resolve, reject) => {
      server = serve({ fetch: createApp().fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => resolve("http://127.0.0.1:" + port));
      server.once("error", reject);
    });
    process.env.PUBLIC_APP_URL = origin;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => errors.push(error.message));
    await page.context().addCookies([{ name: "session", value: await createSessionToken(owner.id, workspace.id), url: origin }]);
    const main = page.getByRole("main");
    const button = name => main.getByRole("button", { name, exact: typeof name === "string" });
    async function capture(name) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (output) {
        await mkdir(output, { recursive: true });
        await page.screenshot({ path: join(output, "security-" + name + ".png"), animations: "disabled", fullPage: true });
      }
    }
    await page.goto(origin + "/dashboard/security");
    await expect(main.getByRole("heading", { name: "Bring in your first report" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Security", exact: true }).first()).toBeVisible();
    await capture("empty");
    await button("Policy").click();
    await main.getByRole("group", { name: "Security mode" }).getByText("Report only", { exact: true }).click();
    await button("Save run checks").click();
    await expect(main.getByText("Saved for future runs.")).toBeVisible();
    await main.getByLabel("Fail at severity").selectOption("moderate");
    await button("Save threshold").click();
    await expect(main.getByText("Threshold saved.")).toBeVisible();
    await capture("policy");
    const name = "Checkout dependencies";
    const sample = { "demo-network": "high", "demo-stream": "moderate", "demo-locale": "low" };
    const variants = [
      {}, { "demo-payload": "high" }, { "demo-router": "critical", "demo-loader": "low" },
      { "demo-events": "moderate" }, {}, { "demo-validator": "high" },
      { "demo-error": "high", "demo-date": "low" },
    ];
    for (const [i, extra] of variants.entries()) {
      const result = await page.request.post(origin + "/api/quality/security-reports", {
        data: { format: "npm-audit", name, commitSha: "12cdab1" + i, report: fixture({ ...sample, ...extra }) },
      });
      expect(result.status()).toBe(201);
    }
    await button("Import report").click();
    await main.getByLabel("Report format").selectOption("npm-audit");
    await main.getByLabel("Report name").fill(name);
    await main.getByLabel("Commit SHA").fill("cafe0123456789abcdef0123456789abcdef1234");
    await main.getByLabel("Report JSON").fill(JSON.stringify(fixture({
      ...sample, "demo-parser": "critical", "demo-validator": "high",
    })));
    await button("Import report").click();
    await expect(main.getByText("Threshold failed")).toBeVisible();
    await expect(button(/^New 2$/i)).toBeVisible();
    await expect(button(/^Recurring 3$/i)).toBeVisible();
    await expect(button(/^Resolved 2$/i)).toBeVisible();
    await expect(button("Create defect")).toHaveCount(5);
    await capture("findings");
    await button(/^New 2$/i).click();
    await expect(main.getByText("demo-locale")).toHaveCount(0);
    await main.getByLabel("Filter findings").fill("demo-parser");
    await button("Remediation").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("critical severity", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Send to AI for review")).toHaveCount(0);
    await capture("guidance");
    await page.keyboard.press("Escape");
    await button("Create defect").click();
    await dialog.getByLabel("Assignee").selectOption(owner.id);
    await dialog.getByRole("button", { name: "Assign defect" }).click();
    await expect(button(/Open · Alex Chen/)).toBeVisible();
    await button(/Open · Alex Chen/).click();
    await dialog.getByLabel("Defect status").selectOption("in_progress");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(button(/In progress · Alex Chen/)).toBeVisible();
    await button("Evidence").click();
    await expect(main.getByText("Security evidence", { exact: true })).toBeVisible();
    for (const ext of ["json", "csv"]) {
      const download = page.waitForEvent("download");
      await button("Export " + ext.toUpperCase()).click();
      const raw = await readFile(await (await download).path(), "utf8");
      expect(raw).toContain("demo-parser");
      expect(raw).not.toMatch(/redacted-private-fixture|fingerprint|qa@example/);
      if (ext === "json") expect(JSON.parse(raw).findings).toHaveLength(7);
    }
    await capture("evidence");
    await button("Run checks").click();
    await expect(main.getByText("Recent security checks")).toBeVisible();
    await page.evaluate(id => localStorage.setItem("testimprint:workspace-theme:" + id, "light"), owner.id);
    await page.reload();
    await expect(button(/In progress · Alex Chen/)).toBeVisible();
    await capture("light");
    await page.setViewportSize({ width: 375, height: 812 });
    await capture("mobile");
    await button(/^Resolved 2$/i).click();
    await expect(main.getByText("Baseline only")).toHaveCount(2);
    await expect(button("Create defect")).toHaveCount(0);
    await main.getByLabel("Compare with").selectOption({ label: await main.getByLabel("Compare with").getByRole("option", { name: /^12cdab13/ }).innerText() });
    await expect(button(/^Resolved 1$/i)).toBeVisible();
    await button("Import report").click();
    await capture("import-mobile");
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await page.getByRole("link", { name: /Security defect assigned to you/ }).click();
    await expect(main.locator('li[aria-current="true"]')).toContainText("demo-parser");
    await expect(main.locator('li[aria-current="true"]')).toBeInViewport();
    expect(errors).toEqual([]);
    console.log("Security dashboard passed import, comparison, controls, assignment, local guidance, downloads and responsive layouts.");
  } catch (error) {
    if (output && browser?.contexts()[0]?.pages()[0]) await browser.contexts()[0].pages()[0].screenshot({ path: join(output, "security-error.png") });
    throw error;
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
});
