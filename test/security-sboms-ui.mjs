import assert from "node:assert/strict";
import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

await withHostedAuth("production", async ({ prisma }) => {
  const { createApp } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const owner = await prisma.user.create({ data: {
    name: "Inventory owner", email: "inventory-owner@example.test", password: "", workspace: "Inventory", emailVerified: new Date(),
  } });
  const viewer = await prisma.user.create({ data: {
    name: "Inventory viewer", email: "inventory-viewer@example.test", password: "", workspace: "Inventory", emailVerified: new Date(),
  } });
  const workspace = await prisma.workspace.create({ data: {
    name: "Inventory", slug: "inventory", ownerId: owner.id,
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
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(12_000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.context().addCookies([{ name: "session", value: await createSessionToken(owner.id, workspace.id), url: origin }]);
    const summary = { id: "sbom-1", name: "Checkout main", status: "reported", createdAt: "2026-12-20T12:00:00.000Z",
      commitSha: "a".repeat(40), format: "cyclonedx-json", specVersion: "1.6", total: 2, npmEligible: 1,
      ecosystems: { npm: 1, pypi: 1 } };
    const components = [
      { index: 0, id: "Component 1", ecosystem: "npm", advisoryAvailable: true },
      { index: 1, id: "Component 2", ecosystem: "pypi", advisoryAvailable: false },
    ];
    const records = [summary];
    let revealCalls = 0;
    let advisoryCalls = 0;
    const uploads = [];
    await page.route(url => url.pathname.startsWith("/api/quality/security-sboms"), async route => {
      const path = new URL(route.request().url()).pathname;
      const method = route.request().method();
      const respond = (data, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
      if (path === "/api/quality/security-sboms" && method === "GET") return respond({ sboms: records });
      if (path === "/api/quality/security-sboms" && method === "POST") {
        const body = route.request().postDataJSON();
        uploads.push(body);
        const saved = { ...summary, id: "sbom-2", name: body.name, commitSha: body.commitSha?.toLowerCase() ?? null,
          createdAt: "2026-12-20T13:00:00.000Z", total: 1, npmEligible: 1, ecosystems: { npm: 1 } };
        records.unshift(saved);
        return respond({ ...saved, components: [components[0]] }, 201);
      }
      if (path === "/api/quality/security-sboms/sbom-1" && method === "GET") return respond({ ...summary, components });
      if (path === "/api/quality/security-sboms/sbom-2" && method === "GET") return respond({ ...records[0], components: [components[0]] });
      if (path === "/api/quality/security-sboms/sbom-1/components/0" && method === "GET") {
        revealCalls++;
        return respond({ status: "available", index: 0, name: "example", version: "1.2.3" });
      }
      if (path === "/api/quality/security-sboms/sbom-1/advisories" && method === "POST") {
        advisoryCalls++;
        assert.deepEqual(route.request().postDataJSON(), { index: 0, authorized: true });
        return respond({ source: "OSV", status: "available", index: 0, fetchedAt: "2026-12-20T12:30:00.000Z",
          advisories: [{ id: "GHSA-2345-cfgh-789x", url: "https://osv.dev/vulnerability/GHSA-2345-cfgh-789x" }] });
      }
      return respond({ error: "Unexpected request" }, 404);
    });

    const main = page.getByRole("main");
    await page.goto(origin + "/dashboard/security");
    await expect(main.getByRole("button", { name: "Dependencies", exact: true })).toBeVisible();
    await expect(main.getByRole("button", { name: "Scans" })).toHaveCount(0);
    await main.getByRole("button", { name: "Dependencies", exact: true }).click();
    await expect(main.getByRole("heading", { name: "Dependency inventory" })).toBeVisible();
    await expect(main.getByRole("link", { name: /Download CI helper/ }))
      .toHaveAttribute("href", "/testimprint-security-sbom.mjs");
    await expect(main.getByText("Inventory only", { exact: true }).first()).toBeVisible();
    await expect(main.locator(".sc-dep-metrics div").first().locator("strong")).toHaveText("2");
    await expect(main.locator(".sc-dep-metrics div").first()).toContainText("components inventoried");
    assert.equal(revealCalls, 0);
    assert.equal(advisoryCalls, 0);

    await main.getByRole("button", { name: "Review package identity" }).click();
    await expect(main.getByText("example@1.2.3", { exact: true })).toBeVisible();
    assert.equal(revealCalls, 1);
    assert.equal(advisoryCalls, 0);
    await expect(main.getByRole("button", { name: "Check OSV" })).toBeDisabled();
    await main.getByRole("checkbox", { name: /Send example@1.2.3 to OSV/ }).check();
    await main.getByRole("button", { name: "Check OSV" }).click();
    await expect(main.getByRole("link", { name: /GHSA-2345-cfgh-789x/ }))
      .toHaveAttribute("href", "https://osv.dev/vulnerability/GHSA-2345-cfgh-789x");
    assert.equal(advisoryCalls, 1);

    await main.getByRole("button", { name: /Component 2/ }).click();
    await expect(main.getByText("no exact supported npm package and version")).toBeVisible();
    await expect(main.getByRole("button", { name: "Check OSV" })).toHaveCount(0);

    const bom = { bomFormat: "CycloneDX", specVersion: "1.6", version: 1,
      metadata: { author: "private-inventory-metadata" },
      components: [{ type: "library", name: "example", version: "1.2.3", purl: "pkg:npm/example@1.2.3" }] };
    const form = main.getByRole("form", { name: "Import dependency inventory" });
    await form.getByLabel("Inventory name").fill("Checkout next");
    await form.getByLabel("Commit SHA").fill("b".repeat(40));
    await form.getByLabel("SBOM file").setInputFiles({ name: "sbom.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(bom)) });
    await form.getByRole("button", { name: "Import inventory" }).click();
    await expect(main.getByText("Checkout next").first()).toBeVisible();
    assert.equal(uploads.length, 1);
    assert.deepEqual(uploads[0], { name: "Checkout next", commitSha: "b".repeat(40), report: bom });
    await expect(main.getByText("private-inventory-metadata")).toHaveCount(0);

    await page.setViewportSize({ width: 375, height: 812 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.context().addCookies([{ name: "session", value: await createSessionToken(viewer.id, workspace.id), url: origin }]);
    await page.reload();
    await main.getByRole("button", { name: "Dependencies", exact: true }).click();
    await expect(main.getByRole("form", { name: "Import dependency inventory" })).toHaveCount(0);
    await expect(main.getByText("Execute runs permission is required to review package identity and check advisories.")).toBeVisible();
    await expect(main.getByRole("button", { name: "Review package identity" })).toHaveCount(0);
    assert.deepEqual(errors, []);
    console.log("SBOM UI passed inventory import, private preflight, explicit OSV disclosure, viewer permissions and mobile layout.");
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
});
