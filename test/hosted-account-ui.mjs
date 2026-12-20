import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

// Run after npm run build. Serve the real API and built SPA on loopback only.
await withHostedAuth("production", async ({ messages }) => {
  const { createApp } = await import("../src/server/app.ts");
  const output = process.env.UI_SCREENSHOT_DIR;
  const errors = [];
  const email = "first@example.test";
  const replacement = "Updated UI test password";
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const input = (page, name) => page.getByLabel(name, { exact: true });
  async function capture(page, name) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const form = await page.locator("main form").boundingBox();
    expect(form.x).toBeGreaterThanOrEqual(16);
    expect(form.x + form.width).toBeLessThanOrEqual(page.viewportSize().width - 16);
    if (output) await page.screenshot({ path: join(output, name + ".png"), fullPage: true, animations: "disabled" });
  }
  async function receivedCode(index) {
    await expect.poll(() => messages.length).toBe(index + 1);
    expect([messages[index].to].flat()).toEqual([email]);
    const code = messages[index].text.match(/\b\d{8}\b/)?.[0];
    expect(code).toBeTruthy();
    return code;
  }
  let server, browser;
  try {
    if (output) await mkdir(output, { recursive: true });
    const origin = await new Promise((resolve, reject) => {
      server = serve({ fetch: createApp().fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => {
        resolve("http://127.0.0.1:" + port);
      });
      server.once("error", reject);
    });
    process.env.PUBLIC_APP_URL = origin;
    browser = await chromium.launch();
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    desktop.on("pageerror", (error) => errors.push(error.message));
    await desktop.goto(origin + "/signup");
    await expect(button(desktop, "Send verification code")).toBeEnabled();
    await capture(desktop, "hosted-signup");
    await input(desktop, "Work email").fill(email);
    await button(desktop, "Send verification code").click();
    const codeField = input(desktop, "Verification code");
    await expect(codeField).toBeVisible();
    await expect(input(desktop, "Work email")).toHaveJSProperty("readOnly", true);
    await capture(desktop, "hosted-verification");
    const code = await receivedCode(0);
    await codeField.fill(code === "00000000" ? "00000001" : "00000000");
    await input(desktop, "Password").fill("Initial UI test password");
    await input(desktop, "Workspace name (optional)").fill("Atlas QA");
    await button(desktop, "Verify and create account").click();
    await expect(desktop.getByRole("alert")).toContainText("Invalid or expired code");
    await codeField.fill(code);
    await button(desktop, "Verify and create account").click();
    await expect(desktop).toHaveURL(origin + "/dashboard");
    await expect(desktop.getByRole("link", { name: "TestImprint", exact: true })).toBeVisible();
    const me = () => desktop.evaluate(async () => (await fetch("/api/auth/me")).status);
    expect(await me()).toBe(200);

    // Recover from another browser session and check revocation of the first.
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mobile.on("pageerror", (error) => errors.push(error.message));
    await mobile.goto(origin + "/signin");
    await expect(button(mobile, "Forgot password?")).toBeVisible();
    await capture(mobile, "hosted-signin-mobile");
    await input(mobile, "Work email").fill(email);
    await button(mobile, "Forgot password?").click();
    await expect(mobile.getByRole("heading", { name: "Reset your password" })).toBeVisible();
    await expect(input(mobile, "Work email")).toHaveValue(email);
    await button(mobile, "Send reset code").click();
    await expect(input(mobile, "Reset code")).toBeVisible();
    await capture(mobile, "hosted-reset-mobile");
    await input(mobile, "Reset code").fill(await receivedCode(1));
    await input(mobile, "New password").fill(replacement);
    await button(mobile, "Reset password").click();
    await expect(mobile.getByRole("status")).toContainText("Password updated");
    expect(await me()).toBe(401);
    await expect(input(mobile, "Work email")).toHaveValue(email);
    await input(mobile, "Password").fill(replacement);
    await button(mobile, "Sign In").click();
    await expect(mobile).toHaveURL(origin + "/dashboard");
    await expect(button(mobile, "Open navigation")).toBeVisible();
    expect(errors).toEqual([]);
    console.log("Hosted signup and password reset passed on desktop and mobile layouts.");
  } finally {
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
});
