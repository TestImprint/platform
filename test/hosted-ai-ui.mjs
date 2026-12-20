import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

// Run after npm run build. Test the real browser, API and disposable SQLite
// ledger locally. Never allow a network request to a provider.
await withHostedAuth("production", async ({ prisma }) => {
  process.env.TESTIMPRINT_AI_API_KEY = "sk-disposable-ui-pilot";
  process.env.TESTIMPRINT_REQUESTS_DB = "";
  const { createApp } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const output = process.env.UI_SCREENSHOT_DIR;
  const errors = [], calls = [], sent = [];
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const { id: userId } = await prisma.user.create({ data: {
    email: "first@example.test", emailVerified: new Date(), password: "", workspace: "Atlas",
  } });
  const { id: workspaceId } = await prisma.workspace.create({ data: { name: "Atlas", slug: "atlas", ownerId: userId } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId, role: "owner" } });
  const session = await createSessionToken(userId, workspaceId);
  process.env.TESTIMPRINT_PLATFORM_ADMIN_ID = userId;
  globalThis.fetch = async (url, init) => {
    expect(String(url)).toBe("https://api.openai.com/v1/chat/completions");
    calls.push(JSON.parse(init.body));
    const content = JSON.stringify({
      cases: [{ title: "Empty basket", steps: [{ instruction: "Remove all items from the basket", expectedResult: "Total is zero" }] }],
      warnings: [],
    });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  };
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
    for (const mobile of [false, true]) {
      const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 };
      const context = await browser.newContext({ viewport });
      await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await context.addCookies([{ name: "session", value: session, url: origin }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        if (new URL(request.url()).pathname === "/api/ai-studio/preview") sent.push(request.postDataJSON());
      });
      if (!mobile) {
        await page.goto(origin + "/dashboard/settings?tab=beta");
        await button(page, "Enable pilot").click();
        await expect(button(page, "Pause all workspaces")).toBeVisible();
        await button(page, "Allow workspace").click();
        await expect(button(page, "Block workspace")).toBeVisible();
        await button(page, "AI test drafts").click();
      } else {
        await page.goto(origin + "/dashboard/settings?tab=ai");
        await button(page, "Help and preferences").click();
        await button(page, "Light").click();
        await button(page, "Help and preferences").click();
      }
      await expect(page.getByText("Off for this workspace")).toBeVisible();
      await expect(button(page, "AI assistant")).toHaveCount(0);
      const enable = button(page, "Allow sending requirements to OpenAI");
      await enable.click();
      await expect(page.getByText("Enabled for this workspace")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (output) await page.screenshot({ path: join(output, "hosted-ai-settings-" + (mobile ? "mobile" : "desktop") + ".png") });
      if (mobile) await button(page, "Help and preferences").click();
      await button(page, "AI assistant").click();
      const dialog = page.getByRole("dialog", { name: "AI assistant" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("Summarize a run")).toHaveCount(0);
      await expect(dialog.getByText("Ask about a failure")).toHaveCount(0);
      await expect(dialog.getByText(/AI Studio/)).toHaveCount(0);
      const field = dialog.getByLabel("Requirements or acceptance criteria");
      const confirm = dialog.getByRole("checkbox");
      const send = button(dialog, "Send & preview tests");
      const before = calls.length;
      await field.fill("Remove all items from the basket.");
      await expect(send).toBeDisabled();
      await confirm.check();
      await expect(send).toBeEnabled();
      await field.fill("Remove all items for customer@example.test and verify the total is zero.\npassword=private-value");
      await expect(confirm).not.toBeChecked();
      await expect(send).toBeDisabled();
      await expect(dialog.getByText(/\[email\].*\[credential\]/)).toBeVisible();
      expect(calls.length).toBe(before);
      expect(sent.length).toBe(before);
      await confirm.check();
      expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      if (output) await page.screenshot({ path: join(output, "hosted-ai-" + (mobile ? "mobile" : "desktop") + ".png") });
      await send.click();
      await expect(dialog.getByText(/Proposed draft/)).toBeVisible();
      await expect(dialog.getByText((before + 1) + " of 25 requests used this month")).toBeVisible();
      await expect(confirm).not.toBeChecked();
      expect(calls.length).toBe(before + 1);
      expect(JSON.stringify(sent)).not.toMatch(/@example|private-value/);
      expect(sent.at(-1).consent).toBe(true);
      expect(JSON.parse(calls.at(-1).messages[1].content)).toEqual({ specification: sent.at(-1).specification });
      expect(await prisma.testCase.count()).toBe(0);
      if (mobile) {
        await dialog.getByLabel("Title", { exact: true }).fill("Reviewed empty basket");
        await button(dialog, "Approve & save draft").click();
        await expect(dialog.getByText(/Saved a separate draft/)).toBeVisible();
        expect(await prisma.testCase.findMany()).toMatchObject([{ workspaceId, title: "Reviewed empty basket", status: "draft" }]);
      } else expect(await prisma.testCase.count()).toBe(0);
      await button(dialog, "Close AI assistant").click();
      await expect(page.getByText(new RegExp((before + 1) + " of 25 attempts used"))).toBeVisible();
      await button(page, "Disable AI test drafts").click();
      await expect(enable).toBeVisible();
      await expect(button(page, "AI assistant")).toHaveCount(0);
      if (mobile) {
        await button(page, "Beta administration").click();
        await expect(page.getByText(/\$0\.10 of \$20 reserved/)).toBeVisible();
        await button(page, "Pause all workspaces").click();
        await expect(button(page, "Enable pilot")).toBeVisible();
      }
      await context.close();
    }
    expect(errors).toEqual([]);
    console.log("Hosted AI desktop and mobile passed for local masking, consent, previews, discard and explicit save.");
  } finally {
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
});
