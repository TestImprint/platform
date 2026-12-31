import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

// Run after npm run build. Exercise the built app against a disposable origin.
// No real provider is contacted, even when a developer has credentials set.
await withHostedAuth("production", async ({ messages }) => {
  process.env.PUBLIC_APP_URL = "https://app.example.test";
  process.env.TESTIMPRINT_GOOGLE_CLIENT_ID = "mock.apps.googleusercontent.com";
  process.env.TESTIMPRINT_GOOGLE_CLIENT_SECRET = "test-only";
  const { createApp } = await import("../src/server/app.ts");
  let server, browser;
  try {
    const origin = await new Promise((resolve, reject) => {
      server = serve({ fetch: createApp().fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => {
        resolve("http://127.0.0.1:" + port);
      });
      server.once("error", reject);
    });
    browser = await chromium.launch();
    for (const width of [390, 1366]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: "light" });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await page.goto(origin + "/signin");
      const google = page.getByRole("link", { name: "Sign in with Google" });
      await expect(google).toBeVisible();
      await expect(google).toHaveAttribute("href", "/api/auth/google/start");
      const password = page.getByLabel("Password", { exact: true });
      await expect(password).toHaveAttribute("type", "password");
      await password.fill("test input");
      await page.getByRole("button", { name: "Show password" }).click();
      await expect(password).toHaveAttribute("type", "text");
      await page.getByRole("button", { name: "Hide password" }).press("Enter");
      await expect(password).toHaveAttribute("type", "password");
      await expect(password).toHaveValue("test input");
      await expect(page.getByRole("link", { name: "TestImprint source code" })).toBeVisible();
      await expect(page.getByRole("link", { name: "AGPL-3.0-only" })).toHaveAttribute("href", "/license.txt");
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
      const lightMode = page.getByRole("button", { name: "Switch to light mode" });
      await expect(lightMode).toBeVisible();
      await page.getByText("Sign in with SSO", { exact: true }).click();
      const input = page.getByLabel("Workspace sign-in link");
      await input.fill("https://elsewhere.invalid/api/auth/sso/example/start");
      await input.press("Enter");
      await expect(page.getByRole("alert")).toHaveText("Enter a valid TestImprint SSO link.");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.goto(origin + "/signup");
      await expect(lightMode).toBeVisible();
      await expect(page.getByRole("link", { name: "Sign up with Google" })).toHaveAttribute("href", "/api/auth/google/start?signup=1");
      await expect(page.getByText("Sign in with SSO", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Send verification code" })).toBeEnabled();
      expect(errors).toEqual([]);
      await page.close();
    }
    delete process.env.TESTIMPRINT_GOOGLE_CLIENT_SECRET;
    const page = await browser.newPage();
    await page.goto(origin + "/signin");
    await expect(page.getByText("Sign in with SSO", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in with Google" })).toHaveCount(0);
    expect(messages).toEqual([]);
    console.log("Hosted Google, email and SSO screens passed at desktop and mobile widths.");
  } finally {
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
  }
});
