import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chromium, expect } from "playwright/test";

const directory = await mkdtemp(join(tmpdir(), "testimprint-documentation-ui-"));
Object.assign(process.env, { DATABASE_URL: `file:${join(directory, "test.db")}`, AUTH_SECRET: "documentation-ui-auth-more-than-thirty-two", ENVIRONMENT_SECRET_KEY: "documentation-ui-key-more-than-thirty-two", NODE_ENV: "test" });
await writeFile(join(directory, "test.db"), "");
const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { encoding: "utf8", env: process.env }); assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts"), { createSessionToken } = await import("../src/server/auth.ts");
const reservation = createServer(); await new Promise((done) => reservation.listen(0, "127.0.0.1", done)); const port = reservation.address().port; await new Promise((done) => reservation.close(done)); const origin = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ["--import", "tsx", "src/server/start.ts"], { env: { ...process.env, PORT: String(port), PUBLIC_APP_URL: origin, NODE_ENV: "production", RUN_QUEUE_WORKER_DISABLED: "1", SUITE_SCHEDULER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", QUALITY_LAB_WORKER_DISABLED: "1", DATA_STREAM_WORKER_DISABLED: "1", ARTIFACT_RETENTION_DISABLED: "1", REDIS_URL: "", OTEL_EXPORTER_OTLP_ENDPOINT: "", OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "", SENTRY_DSN: "", ANTHROPIC_API_KEY: "", RESEND_API_KEY: "", MOBILE_APP_DIR: join(directory, "mobile-apps"), TESTIMPRINT_GIT_DIR: join(directory, "git"), TESTIMPRINT_BACKUP_DIR: join(directory, "backups"), SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots") }, stdio: ["ignore", "pipe", "pipe"] });
let logs = "", browser; child.stdout.on("data", (chunk) => { logs += chunk; }); child.stderr.on("data", (chunk) => { logs += chunk; }); const exited = new Promise((done) => child.once("exit", done));
const errors = [];
const observe = (page) => { page.setDefaultTimeout(20000); page.on("pageerror", (error) => errors.push(error.message)); };
const fits = async (page, label) => assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), `${label} must not force horizontal page scrolling.`);
async function screenshot(page, name, fullPage = true) { if (!process.env.UI_SCREENSHOT_DIR) return; await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, name), fullPage }); }
async function checkToc(page) {
  const article = page.getByRole("article"); await expect(article.getByRole("heading", { level: 1 })).toBeVisible();
  const toc = page.getByRole("navigation", { name: "On this page", exact: true }), summary = page.locator("details > summary").filter({ hasText: "On this page" }); await expect.poll(async () => await toc.isVisible() || await summary.isVisible()).toBe(true); if (!await toc.isVisible()) await summary.click(); await expect(toc).toBeVisible();
  const links = toc.getByRole("link"); await expect.poll(() => links.count(), { message: "A long guide must provide usable section links." }).toBeGreaterThan(0);
  const hashes = await links.evaluateAll((items) => items.map((item) => new URL(item.href).hash));
  assert.equal(new Set(hashes).size, hashes.length, "TOC targets must not collide.");
  for (const hash of hashes) assert(await page.evaluate((hash) => { const node = document.getElementById(decodeURIComponent(hash.slice(1))); return !!node && /^H[23]$/.test(node.tagName); }, hash), `TOC heading ${hash} must exist in the actual article.`);
  const hash = hashes[0]; await links.first().click(); await expect(page).toHaveURL((url) => url.hash === hash);
  await expect.poll(() => page.evaluate((hash) => { const node = document.getElementById(decodeURIComponent(hash.slice(1))); if (!node) return false; const box = node.getBoundingClientRect(); return box.top >= 0 && box.top < innerHeight; }, hash)).toBe(true);
}
try {
  const deadline = Date.now() + 45000; while (true) { try { if ((await fetch(`${origin}/readyz`)).ok) break; } catch {} if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Documentation UI server failed: ${logs}`); await new Promise((done) => setTimeout(done, 100)); }
  browser = await chromium.launch();
  const publicContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); const page = await publicContext.newPage(); observe(page);
  await page.goto(`${origin}/docs`); await expect(page.getByRole("heading", { level: 1, name: "Application documentation", exact: true })).toBeVisible(); assert.equal((await publicContext.cookies()).some((cookie) => cookie.name === "session"), false, "Guides are public and do not require a session.");
  const guides = page.getByRole("navigation", { name: "Documentation guides", exact: true }); await expect(guides).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search documentation", exact: true }); await search.fill("iphone"); const results = page.getByRole("navigation", { name: "Documentation search results", exact: true }); await expect(results).toBeVisible(); await expect(results.locator('a[href="/docs/device-lab"]')).toBeVisible();
  await search.fill("Pest"); await expect(results.locator('a[href="/docs/junit-reporting"]')).toBeVisible(); await expect(results.locator('a[href="/docs/automation-codegen"]')).toBeVisible();
  await search.fill("zzzz-no-documentation-matches-fixture"); await expect(results.getByRole("link")).toHaveCount(0); await expect(page.getByText(/No (?:matching )?(?:guides|results|matches)/i).first()).toBeVisible(); await search.fill(""); await expect(guides).toBeVisible();
  await screenshot(page, "documentation-hub-desktop.png");
  await guides.locator('a[href="/docs/user-guide"]').click(); await expect(page).toHaveURL(/\/docs\/user-guide$/); await checkToc(page);
  const downloadPromise = page.waitForEvent("download"); await page.getByRole("button", { name: "Download guide", exact: true }).click(); const downloaded = await downloadPromise; assert.equal(downloaded.suggestedFilename(), "user-guide.md"); assert.equal(await downloaded.failure(), null); assert.equal(await readFile(await downloaded.path(), "utf8"), await readFile("docs/user-guide.md", "utf8"), "Downloaded content must match the published guide source.");
  await page.emulateMedia({ media: "print" }); await expect(page.getByRole("navigation", { name: "Documentation guides", exact: true })).not.toBeVisible(); await expect(page.getByRole("button", { name: "Download guide", exact: true })).not.toBeVisible(); await expect(page.getByRole("button", { name: "Print guide", exact: true })).not.toBeVisible(); await expect(page.getByRole("article")).toBeVisible(); await page.emulateMedia({ media: null });
  const original = new URL(page.url()).pathname, next = page.getByRole("main").getByRole("link", { name: /^Next\b/ }).first(); await expect(next).toBeVisible(); const nextHref = await next.getAttribute("href"); await next.click(); await expect(page).toHaveURL((url) => url.pathname === new URL(nextHref, origin).pathname); await expect(page.getByRole("article").getByRole("heading", { level: 1 })).toBeVisible();
  const previous = page.getByRole("navigation", { name: "Adjacent documentation guides" }).getByRole("link", { name: /Previous guide/ }).first(); await expect(previous).toBeVisible(); assert.equal(new URL(await previous.getAttribute("href"), origin).pathname, original); await previous.click(); await expect(page).toHaveURL((url) => url.pathname === original);
  // A real authored .md#fragment link must be normalized by the article router.
  await page.goto(`${origin}/docs/security`); await page.getByRole("article").getByRole("link", { name: "Secret lifecycle and rotation", exact: true }).click(); await expect(page).toHaveURL(/\/docs\/platform-ops#secret-key-versions-and-vault$/); await expect(page.getByRole("heading", { name: "Secret key versions and Vault", exact: true })).toBeVisible(); await fits(page, "Desktop documentation"); await screenshot(page, "documentation-article-desktop.png");
  for (const slug of ["reviewing-results", "troubleshooting", "platform-glossary"]) { await page.goto(`${origin}/docs/${slug}`); await expect(page.getByRole("article").getByRole("heading", { level: 1 })).toBeVisible(); await expect(page.getByRole("heading", { name: /not found/i })).toHaveCount(0); }
  for (const slug of ["a-guide-that-does-not-exist", "toString", "constructor"]) { await page.goto(`${origin}/docs/${slug}`); await expect(page.getByRole("main").getByRole("heading", { name: /not found/i })).toBeVisible(); }
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const phone = await phoneContext.newPage(); observe(phone); await phone.goto(`${origin}/docs`); await expect(phone.getByRole("heading", { name: "Application documentation", exact: true })).toBeVisible();
  const browse = phone.getByRole("button", { name: "Browse guides", exact: true }); await expect(browse).toHaveAttribute("aria-expanded", "false"); await browse.click(); await expect(browse).toHaveAttribute("aria-expanded", "true");
  const phoneSearch = phone.getByRole("searchbox", { name: "Search documentation", exact: true }); await phoneSearch.fill("Pest"); const phoneResults = phone.getByRole("navigation", { name: "Documentation search results", exact: true }); await phoneResults.locator('a[href="/docs/junit-reporting"]').click(); await expect(phone).toHaveURL(/\/docs\/junit-reporting$/); await expect(phone.getByRole("article").getByRole("heading", { level: 1 })).toBeVisible(); await expect(browse).toHaveAttribute("aria-expanded", "false"); await checkToc(phone); await fits(phone, "Phone guide"); await screenshot(phone, "documentation-mobile.png");
  await phone.goto(`${origin}/docs/user-guide`); await expect(phone.getByRole("article").getByRole("heading", { level: 1 })).toBeVisible(); await checkToc(phone); const handbookTable = phone.getByRole("region", { name: "Scrollable documentation table", exact: true }).first(); await expect(handbookTable).toBeVisible(); assert(await handbookTable.evaluate((element) => element.scrollWidth <= element.clientWidth + 2), "Two-column handbook tables should fit a phone."); await fits(phone, "Phone user handbook tables"); await screenshot(phone, "documentation-user-guide-mobile.png", false);
  await phone.goto(`${origin}/docs/platform-glossary`); await expect(phone.getByRole("article").getByRole("heading", { level: 1 })).toBeVisible(); await expect(phone.getByRole("navigation", { name: "On this page", exact: true })).toHaveCount(0); const table = phone.getByRole("region", { name: "Scrollable documentation table", exact: true }).first(); await expect(table).toBeVisible(); assert(await table.evaluate((element) => element.scrollWidth <= element.clientWidth + 2), "Glossary terms and definitions should fit a phone."); await fits(phone, "Phone glossary table"); await screenshot(phone, "documentation-glossary-mobile.png", false);
  const picturedGuides = ["getting-started", "reviewing-results", "platform-workbench", "browser-cloud", "device-setup", "junit-reporting", "automation-codegen"];
  const assets = new Set();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    for (const slug of picturedGuides) {
      await page.goto(`${origin}/docs/${slug}`); await expect(page.getByRole("article").getByRole("heading", { level: 1 })).toBeVisible();
      const figures = page.locator(".docs-screenshot"); await expect(figures.first()).toBeVisible();
      assert.equal(await page.locator("article p figure").count(), 0, "Screenshot figures must not be nested in paragraphs.");
      for (const figure of await figures.all()) {
        const image = figure.getByRole("img"); await image.scrollIntoViewIfNeeded();
        await expect.poll(() => image.evaluate(element => element.complete && element.naturalWidth > 0)).toBe(true);
        assert((await image.getAttribute("alt")).length > 20, "Each image needs a useful text alternative.");
        assert(Number(await image.getAttribute("width")) > 0 && Number(await image.getAttribute("height")) > 0, "Intrinsic dimensions reserve space before lazy image loading.");
        await expect(figure.locator("figcaption")).toContainText(/demo|example|fictional/i);
        const source = await image.getAttribute("src"), link = figure.getByRole("link", { name: "View full-size image", exact: true });
        assert.equal(await link.getAttribute("href"), source); assert.equal(await link.getAttribute("target"), "_blank"); assets.add(source);
        assert(await figure.evaluate(element => element.getBoundingClientRect().width <= element.closest("article").clientWidth + 2));
      }
      await fits(page, `${width}px illustrated ${slug} guide`);
    }
  }
  assert.equal(assets.size, 8, "All eight published screenshot assets must render in their guides.");
  for (const path of assets) { const image = await fetch(origin + path); assert.equal(image.status, 200); assert.match(image.headers.get("content-type"), /image\/png/); assert((await image.arrayBuffer()).byteLength > 1000); }
  await page.goto(`${origin}/docs/browser-cloud`); await page.locator(".docs-screenshot img").scrollIntoViewIfNeeded();
  const fullSizePath = await page.locator(".docs-screenshot img").getAttribute("src");
  const [fullSize] = await Promise.all([publicContext.waitForEvent("page"), page.getByRole("link", { name: "View full-size image", exact: true }).click()]);
  await fullSize.waitForLoadState(); assert.equal(new URL(fullSize.url()).pathname, fullSizePath); await fullSize.close();
  await page.emulateMedia({ media: "print" }); await expect(page.locator(".docs-screenshot img")).toBeVisible(); await expect(page.locator(".docs-screenshot figcaption")).toBeVisible(); await expect(page.getByRole("link", { name: "View full-size image", exact: true })).not.toBeVisible(); await page.emulateMedia({ media: null });
  await screenshot(page, "documentation-illustrated-phone.png", false);
  const owner = await prisma.user.create({ data: { email: "owner@documentation-ui.test", password: "unused", workspace: "Documentation", onboardingDismissedAt: new Date() } }), workspace = await prisma.workspace.create({ data: { name: "Documentation fixture", slug: "documentation-ui", ownerId: owner.id } }); await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: owner.id, role: "owner" } });
  const signedIn = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); await signedIn.addCookies([{ name: "session", value: await createSessionToken(owner.id, workspace.id), url: origin }]); const dashboard = await signedIn.newPage(); observe(dashboard); await dashboard.goto(`${origin}/dashboard`); const entry = dashboard.getByRole("link", { name: "Documentation", exact: true }); await expect(entry).toBeVisible(); assert.equal(new URL(await entry.getAttribute("href"), origin).pathname, "/docs"); let opened = dashboard; if (await entry.getAttribute("target") === "_blank") { [opened] = await Promise.all([signedIn.waitForEvent("page"), entry.click()]); observe(opened); } else await entry.click(); await expect(opened.getByRole("heading", { name: "Application documentation", exact: true })).toBeVisible();
  assert.deepEqual(errors, []); console.log("Documentation browser passed: public hub/search/navigation, rendered heading TOC and .md fragment links, previous/next guides, all new guides, missing-page guidance, dashboard entry, 390px navigation/layout, all eight captioned screenshots at both widths, public full-size images and print preservation.");
} finally { await browser?.close(); child.kill("SIGTERM"); const timer = setTimeout(() => child.kill("SIGKILL"), 5000); await exited; clearTimeout(timer); await prisma.$disconnect(); await rm(directory, { recursive: true, force: true }); }
