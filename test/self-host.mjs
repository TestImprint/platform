// This opt-in check creates a workspace on a disposable, loopback-only Compose project.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const port = Number(process.env.SELF_HOST_TEST_PORT);
assert(Number.isInteger(port) && port > 0 && port <= 65535, "Set SELF_HOST_TEST_PORT to a disposable instance's localhost port.");
const baseURL = `http://localhost:${port}`;
const policy = await fetch(baseURL + "/api/auth/signup-policy", { redirect: "error" });
assert.equal(policy.status, 200);
assert.deepEqual(await policy.json(), { hosted: false, policy: "open", bootstrap: false });
const browser = await chromium.launch();
try {
  const email = `owner-${randomUUID()}@example.invalid`;
  const password = randomUUID();
  for (const [route, action] of [["/signup", "Create Account"], ["/signin", "Sign In"]]) {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    const outside = [];
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin === baseURL) return route.continue();
      if (["xhr", "fetch"].includes(route.request().resourceType())) outside.push(url.origin);
      return route.abort();
    });
    await page.goto(route);
    await page.getByRole("link", { name: "TestImprint source code" }).waitFor();
    assert.equal((await context.request.get("/license.txt")).status(), 200);
    await page.getByLabel("Work email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: action, exact: true }).click();
    await page.waitForURL(/\/dashboard(?:[/?#]|$)/);
    await page.getByRole("button", { name: "Help and preferences" }).first().waitFor();
    assert.equal((await context.request.get("/api/auth/me")).status(), 200);
    assert.deepEqual(outside, [], "Account setup and login should require only the local API");
    await context.close();
  }
  console.log("Local signup and a new sign-in reached the dashboard with external requests blocked.");
} finally {
  await browser.close();
}
