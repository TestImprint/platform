import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

// Use the built dashboard and a disposable API. Capture the launch URI in
// memory instead of opening an installed desktop application on the host.
await withHostedAuth("production", async ({ prisma }) => {
  const { createApp } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const user = await prisma.user.create({ data: {
    email: "first@example.test", emailVerified: new Date(), password: "", workspace: "Atlas",
  } });
  const workspace = await prisma.workspace.create({ data: { name: "Atlas", slug: "atlas", ownerId: user.id } });
  const actor = { workspaceId: workspace.id, userId: user.id };
  const member = await prisma.workspaceMember.create({ data: { ...actor, role: "owner" } });
  const suite = await prisma.suite.create({ data: { ...actor, name: "Checkout" } });
  const app = createApp();
  let server, browser;
  try {
    const origin = await new Promise((resolve, reject) => {
      server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => resolve("http://127.0.0.1:" + port));
      server.once("error", reject);
    });
    process.env.PUBLIC_APP_URL = origin;
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.context().addCookies([{ name: "session", value: await createSessionToken(user.id, workspace.id), url: origin }]);
    await page.addInitScript(() => {
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.protocol === "testimprint:") window.launchUri = this.href;
        else click.call(this);
      };
    });
    await page.goto(origin + "/dashboard/suites/" + suite.id);
    const launch = page.getByRole("button", { name: "Open desktop recorder" });
    await expect(launch).toBeVisible();
    await expect(page.getByText(/Recorder 0\.1\.1 or later\. Cloud accepts browser flows only/)).toBeVisible();
    const target = "https://shop.example.test/start?cart=2&promo=3";
    await page.getByLabel("Suite target URL").fill(target);
    await page.route("**/api/auth/desktop-handoff", route => route.fulfill({
      status: 409, json: { error: "private diagnostic" },
    }), { times: 1 });
    await launch.click();
    await expect(page.getByRole("alert")).toHaveText("Reopen this suite in the correct workspace.");
    expect(await page.evaluate(() => window.launchUri)).toBeUndefined();

    const handoff = page.waitForResponse(response => response.url().endsWith("/api/auth/desktop-handoff"));
    await launch.click();
    const result = await handoff;
    expect(result.status()).toBe(200);
    expect(result.request().headers()["x-workspace"]).toBe(workspace.id);
    expect(result.request().headers()["x-recorder-user"]).toBe(user.id);
    expect(result.request().postDataJSON()).toEqual({ suiteId: suite.id });
    const refresh = page.getByRole("button", { name: "Refresh flows", exact: true });
    await expect(refresh).toBeVisible();
    const link = new URL(await page.evaluate(() => window.launchUri));
    expect(link.protocol).toBe("testimprint:");
    expect(link.hostname).toBe("record");
    expect(link.searchParams.get("platformUrl")).toBe(origin);
    expect(link.searchParams.get("suiteId")).toBe(suite.id);
    expect(link.searchParams.get("url")).toBe(target);
    const code = link.searchParams.get("code");
    expect(await page.evaluate(value => [document.documentElement.outerHTML, location.href,
      JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(text => text.includes(value)), code)).toBe(false);

    const exchange = await app.request("/api/auth/desktop-exchange", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, recorderVersion: "0.1.1" }),
    });
    expect(exchange.status).toBe(200);
    const { token } = await exchange.json();
    const publish = await app.request("/api/flows", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({
        suiteId: suite.id, source: "web", name: "Browse products",
        steps: [{ action: "navigate", value: target, url: target, source: "web", selector: "", tag_name: "", timestamp: Date.now(), id: "nav" }],
      }),
    });
    expect(publish.status).toBe(201);
    await refresh.click();
    await expect(page.getByText(/List refreshed/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Browse products", exact: true })).toBeVisible();
    await expect(page.getByLabel("Suite target URL")).toHaveValue(target);

    for (const denied of ["flows:write", "suites:write"]) {
      await prisma.workspaceMember.update({
        where: { id: member.id }, data: { role: "editor", permissionOverrides: JSON.stringify({ [denied]: false }) },
      });
      await page.reload();
      await expect(page.getByRole("heading", { name: "1 flow in this suite" })).toBeVisible();
      await expect(launch).toHaveCount(0);
    }
    console.log("Hosted suite recorder launch, publish, refresh and permission checks passed.");
  } finally {
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
  }
});
