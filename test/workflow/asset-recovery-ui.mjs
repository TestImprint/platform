import { join } from "node:path";
import { expect } from "playwright/test";

export async function checkAssetRecovery({ context, origin, output }) {
  const url = `${origin}/dashboard/cloud-recorder?from=upgrade#recorder`;
  const chunk = "**/assets/CloudRecorderClient-*.js";
  for (const scenario of ["updated", "unchanged", "inconsistent"]) {
    const page = await context.newPage();
    let documents = 0;
    let checks = 0;
    let failures = 0;
    try {
      page.on("request", request => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
      });
      await page.route(chunk, route => {
        if (scenario === "updated" && failures) return route.continue();
        failures++;
        return route.fulfill({ status: 404, json: { error: "Not found" } });
      });
      await page.route("**/index.html", async route => {
        const response = await route.fetch();
        const html = await response.text();
        checks++;
        // Model a deployment between loading the entry point and selecting the recorder.
        const body = scenario === "unchanged" ? html : html.replace(/src="\/assets\/index-[^"]+\.js"/, 'src="/assets/index-NEWBUILD.js"');
        await route.fulfill({ response, body });
      });
      await page.goto(url, { waitUntil: "commit" });
      const start = page.getByRole("button", { name: "Start recording", exact: true });
      if (scenario !== "updated") {
        const expected = scenario === "unchanged" ? 1 : 2;
        await expect.poll(() => checks).toBe(expected);
        await expect(page.getByRole("heading", { name: "This page couldn’t load" })).toBeVisible();
        expect(documents).toBe(expected);
        expect(failures).toBe(expected);
        if (output && scenario === "unchanged") await page.screenshot({ path: join(output, "asset-recovery.png") });
        await page.unroute(chunk);
        await page.getByRole("button", { name: "Reload page" }).click();
      }
      await expect(start).toBeVisible({ timeout: 15_000 });
      await expect(page).toHaveURL(url);
      expect(documents).toBe(scenario === "inconsistent" ? 3 : 2);
      expect(checks).toBe(scenario === "inconsistent" ? 2 : 1);
    } finally {
      await page.close();
    }
  }
  await checkUpdateNotice(context, origin, output);
}

async function checkUpdateNotice(context, origin, output) {
  // The Playwright clock is shared by a context. Keep the rest of the workflow on real time.
  const isolated = await context.browser().newContext({
    storageState: await context.storageState(), viewport: { width: 1440, height: 900 },
  });
  try {
    const page = await isolated.newPage();
    await isolated.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.clock.install();
    const url = `${origin}/dashboard/test-cases?from=upgrade#cases`;
    const probe = `${origin}/index.html?check=update`;
    const button = name => page.getByRole("button", { name, exact: true });
    const notice = page.getByRole("region", { name: "App update" });
    const draft = page.getByPlaceholder("New test case title");
    const title = "Unsaved checkout draft";
    let version = "current", documents = 0;
    page.on("request", request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
    });
    await page.route(probe, async route => {
      if (version === "outage") return route.fulfill({ status: 503, body: "Restart in progress" });
      if (version === "invalid") return route.fulfill({ contentType: "text/html", body: "<html>Sign in</html>" });
      const response = await route.fetch();
      let body = await response.text();
      // The entry script's name changes with the app's code and its main stylesheet.
      if (version === "next") body = body.replace(/src="\/assets\/index-[^"]+\.js"/, 'src="/assets/index-NEWBUILD.js"');
      if (version === "later") body = body.replace(/src="\/assets\/index-[^"]+\.js"/, 'src="/assets/index-LATERBUILD.js"');
      await route.fulfill({ response, body });
    });
    await Promise.all([page.waitForResponse(probe), page.goto(url)]);
    await expect(draft).toBeVisible();
    await expect(notice).toBeHidden();

    for (const state of ["outage", "invalid", "current"]) {
      version = state;
      await button("Help and preferences").click();
      await Promise.all([page.waitForResponse(probe), button("Check for updates").click()]);
      await expect(page.getByText(state === "current" ? "You’re up to date." : "Couldn’t check for updates.", { exact: true })).toBeVisible();
      await expect(notice).toBeHidden();
      await page.keyboard.press("Escape");
    }

    await draft.fill(title);
    version = "next";
    await page.clock.fastForward(121_000);
    await expect(notice).toContainText("A new version is ready");
    await expect(draft).toBeFocused();
    await expect(draft).toHaveValue(title);
    if (output) await page.screenshot({ path: join(output, "app-update.png"), animations: "disabled" });
    await button("Remind me later").click();
    await expect(notice).toBeHidden();
    // Wait for the snoozed poll to finish before advancing the clock again.
    const [snoozed] = await Promise.all([page.waitForResponse(probe), page.clock.fastForward(121_000)]);
    await snoozed.finished();
    await expect(notice).toBeHidden();
    await expect(draft).toHaveValue(title);

    // Expiry restores the prompt. A failed recheck must not replace a usable page.
    await page.clock.fastForward(30 * 60_000);
    await expect(notice).toBeVisible();
    version = "outage";
    await button("Refresh now").click();
    await expect(notice.getByRole("alert")).toContainText("Couldn’t reach");
    await expect(draft).toHaveValue(title);
    expect(documents).toBe(1);
    version = "current";
    await page.clock.fastForward(121_000);
    await expect(notice).toBeHidden();
    version = "next";
    await page.clock.fastForward(121_000);
    await expect(notice).toBeVisible();
    await button("Remind me later").click();

    // A deliberate check can reopen a snoozed notice. A different build also bypasses that snooze.
    await button("Help and preferences").click();
    await button("Check for updates").click();
    await expect(notice).toBeVisible();
    await button("Remind me later").click();
    await page.setViewportSize({ width: 320, height: 568 });
    version = "later";
    await page.clock.fastForward(6_000);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(notice).toBeVisible();
    await expect(button("Refresh now")).toBeInViewport({ ratio: 1 });
    await expect(button("Remind me later")).toBeInViewport({ ratio: 1 });
    if (output) await page.screenshot({ path: join(output, "app-update-mobile.png"), animations: "disabled" });
    await expect(draft).toHaveValue(title);
    expect(documents).toBe(1);

    // Simulate the tab receiving the current shell after its explicit refresh.
    page.on("request", request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) version = "current";
    });
    await button("Refresh now").click();
    await expect.poll(() => documents).toBe(2);
    await expect(draft).toHaveValue("");
    await expect(page).toHaveURL(url);
    await expect(notice).toBeHidden();
    console.log("App update UI passed for polling, manual checks, successive builds, snooze, outage recovery, unsaved drafts, mobile layout and explicit reload.");
  } finally {
    await isolated.close();
  }
}
