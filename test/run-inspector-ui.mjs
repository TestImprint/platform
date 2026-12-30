import { verifyRunReview } from "./workflow/run-review-ui.mjs";
import { verifyRunLayout } from "./workflow/run-layout-ui.mjs";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { PNG } from "pngjs";
import { chromium } from "playwright";
import { expect } from "playwright/test";

// Run after npm run build. Real Chromium captures and session video are stored
// through the isolated API/database; this suite needs no external services.
const directory = await mkdtemp(join(tmpdir(), "testimprint-run-inspector-ui-"));
const database = join(directory, "test.db");
Object.assign(process.env, { DATABASE_URL: `file:${database}`, AUTH_SECRET: "isolated-device-lab-auth-secret-at-least-32-characters", ENVIRONMENT_SECRET_KEY: "isolated-device-lab-environment-secret-at-least-32-characters", NODE_ENV: "test", ARTIFACT_STORAGE_PROVIDER: "local", SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots") });
await writeFile(database, "");
const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env: process.env, encoding: "utf8" });
assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const { freezeFlowDefinition } = await import("../src/server/definitions.ts");
const { capturePageSnapshot } = await import("../src/lib/runner/evidence-recorder.ts");
const { captureNativeSnapshot } = await import("../src/lib/snapshots.ts");
const { persistRunObservation } = await import("../src/server/run-observations.ts");
const { writeStepScreenshot } = await import("../src/server/screenshot-storage.ts");
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${reservation.address().port}`;
await new Promise((resolve) => reservation.close(resolve));
const child = spawn(process.execPath, ["--import", "tsx", "src/server/start.ts"], { env: {
  ...process.env, PORT: new URL(origin).port, PUBLIC_APP_URL: origin, NODE_ENV: "production",
  RUN_QUEUE_WORKER_DISABLED: "1", SUITE_SCHEDULER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", ARTIFACT_RETENTION_DISABLED: "1",
  MOBILE_APP_DIR: join(directory, "apps"), SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots"),
  REDIS_URL: "", ANTHROPIC_API_KEY: "", OTEL_EXPORTER_OTLP_ENDPOINT: "", OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "",
}, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
child.stdout.on("data", (chunk) => { logs += chunk; });
child.stderr.on("data", (chunk) => { logs += chunk; });
const childExited = new Promise((resolve) => child.once("exit", resolve));
let browser;
let page;
const errors = [];
const consoleErrors = [];
try {
  const deadline = Date.now() + 90_000;
  while (true) { try { if ((await fetch(`${origin}/readyz`)).ok) break; } catch {} if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Inspector UI server failed: ${logs}`); await new Promise((resolve) => setTimeout(resolve, 100)); }
  const owner = await prisma.user.create({ data: { name: "Inspector QA", email: "owner@inspector-ui.test", password: "unused", workspace: "Inspector" } });
  const workspace = await prisma.workspace.create({ data: { name: "Inspector", slug: "inspector-ui", ownerId: owner.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: owner.id, role: "owner" } });
  const viewer = await prisma.user.create({ data: { name: "Inspector viewer", email: "viewer@inspector-ui.test", password: "unused", workspace: "Inspector" } }); await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: viewer.id, role: "viewer" } });
  const steps = [{ id: "checkout", action: "click", selector: "#confirm", tag_name: "button", timestamp: 0, url: "https://staging.example.test/cart", source: "manual" }, { id: "receipt", action: "assert", selector: "#receipt", assertion_type: "visible", tag_name: "p", timestamp: 1, url: "https://staging.example.test/cart", source: "manual" }];
  const flow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Checkout failure investigation", steps: JSON.stringify(steps), stepCount: steps.length } });
  const frozen = await freezeFlowDefinition(prisma, workspace.id, flow.id, owner.id);
  const runBase = { workspaceId: workspace.id, userId: owner.id, flowId: flow.id, targetUrl: "https://staging.example.test/cart", environment: "staging", browser: "chromium", deviceProfileKey: "desktop", duration: 2100, qualityFinalizedAt: new Date(), finishedAt: new Date(), ...frozen };
  const passing = await prisma.run.create({ data: { ...runBase, status: "passed", createdAt: new Date(Date.now() - 60_000) } });
  const failing = await prisma.run.create({ data: { ...runBase, status: "failed", createdAt: new Date() } });
  for (const run of [passing, failing]) for (const [index, step] of steps.entries()) await prisma.stepResult.create({ data: { runId: run.id, stepIndex: index, stepId: step.id, action: step.action, selector: step.selector, status: run.id === passing.id ? "passed" : index === 0 ? "failed" : "skipped", duration: 100, ...(run.id === failing.id && index === 0 ? { errorMessage: "Payment declined" } : {}) } });
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const scratchContext = await browser.newContext({ viewport: { width: 800, height: 500 }, recordVideo: { dir: join(directory, "video"), size: { width: 800, height: 500 } } }); const scratch = await scratchContext.newPage();
  await scratch.setContent('<!doctype html><style>body{font:16px sans-serif;background:#eef2f5;margin:0;padding:24px}main{background:white;padding:24px;border-radius:12px;max-width:600px}button{padding:12px 24px;background:#06b6d4;border:0;border-radius:8px}p{padding:12px}input{padding:10px}</style><main id="checkout-panel"><h1>Checkout</h1><button id="confirm">Pay now</button><p id="receipt">Order confirmed</p><input id="email" value="fixture@example.test"></main>');
  async function capture(run, phase, index, receipt, malicious = false) {
    await scratch.locator("#receipt").evaluate((element, value) => { element.textContent = value; }, receipt);
    const snapshot = await capturePageSnapshot(scratch, { phase, stepIndex: index, stepId: steps[index].id, elapsedMs: index * 700 + (phase === "before" ? 50 : 500), secrets: [], selector: steps[index].selector });
    if (malicious) {
      const parent = snapshot.nodes.find((node) => node.selector === "#checkout-panel") || snapshot.nodes.find((node) => node.id === snapshot.rootId);
      const additions = [
        { id: "attack-image", tag: "img", attrs: { src: "https://capture-attacker.invalid/pixel", onerror: "parent.__capturedScriptExecuted=true", srcset: "https://capture-attacker.invalid/srcset 1x" }, style: { "background-image": "url(https://capture-attacker.invalid/background)" }, children: [], rect: { x: 0, y: 0, width: 0, height: 0 } },
        { id: "attack-script", tag: "script", attrs: {}, style: {}, children: ["parent.__capturedScriptExecuted=true;fetch('https://capture-attacker.invalid/script')"], rect: { x: 0, y: 0, width: 0, height: 0 } },
        { id: "attack-link", tag: "a", attrs: { href: "javascript:parent.__capturedScriptExecuted=true", onclick: "parent.__capturedScriptExecuted=true", target: "_top" }, style: {}, children: ["Passive captured link"], rect: { x: 0, y: 0, width: 0, height: 0 } },
        { id: "attack-frame", tag: "iframe", attrs: { src: "https://capture-attacker.invalid/frame", srcdoc: "<script>parent.__capturedScriptExecuted=true</script>" }, style: {}, children: [], rect: { x: 0, y: 0, width: 0, height: 0 } },
      ];
      for (const node of additions) { node.parentId = parent.id; snapshot.nodes.push(node); parent.children.push({ ref: node.id }); }
    }
    return persistRunObservation(run.id, workspace.id, "isolated-inspector-ui-claim", { category: "dom-snapshot", mimeType: "application/json", fileName: `${index}-${phase}.json`, encoding: "utf8", stepIndex: index, stepId: steps[index].id, data: JSON.stringify(snapshot), redacted: true }, [], (action) => prisma.$transaction(action));
  }
  await capture(passing, "before", 0, "Waiting for payment"); await capture(passing, "after", 0, "Order confirmed"); await capture(passing, "before", 1, "Order confirmed"); await capture(passing, "after", 1, "Receipt delivered");
  await capture(failing, "before", 0, "Waiting for payment"); await capture(failing, "after", 0, "Payment declined", true); await capture(failing, "before", 1, "Receipt pending"); await capture(failing, "after", 1, "No receipt");
  const events = [
    { id: "event-start", kind: "step", phase: "before", message: "Checkout action started", level: "info", stepIndex: 0, stepId: "checkout", elapsedMs: 50 },
    { id: "event-console", kind: "console", message: "Payment service returned a failure", level: "error", stepIndex: 0, stepId: "checkout", elapsedMs: 200 },
    { id: "event-request", kind: "request", message: "POST https://staging.example.test/orders", level: "error", stepIndex: 0, stepId: "checkout", elapsedMs: 300, data: { method: "POST", status: 502, durationMs: 84, resourceType: "xhr" } },
    { id: "event-error", kind: "error", message: "Payment request failed", level: "error", stepIndex: 0, stepId: "checkout", elapsedMs: 400 },
    { id: "event-skip", kind: "step", message: "Receipt lookup skipped", level: "warning", stepIndex: 1, stepId: "receipt", elapsedMs: 900 },
  ].map((event) => ({ ...event, timestamp: new Date().toISOString() }));
  await persistRunObservation(failing.id, workspace.id, "isolated-inspector-ui-claim", { category: "execution-events", mimeType: "application/json", fileName: "events.json", encoding: "utf8", data: JSON.stringify({ schemaVersion: 1, startedAt: new Date().toISOString(), events }), redacted: true }, [], (action) => prisma.$transaction(action));
  await scratch.waitForFunction(() => performance.now() >= 1500);
  const recordedVideo = scratch.video(); await scratchContext.close();
  const videoBytes = await readFile(await recordedVideo.path()); const videoKey = `${workspace.id}/${failing.id}/session.webm`;
  await mkdir(join(directory, "screenshots", workspace.id, failing.id), { recursive: true }); await writeFile(join(directory, "screenshots", videoKey), videoBytes);
  const videoArtifact = await prisma.artifact.create({ data: { workspaceId: workspace.id, runId: failing.id, key: videoKey, provider: "local", category: "video", mimeType: "video/webm", byteSize: videoBytes.length, metadata: JSON.stringify({ startElapsedMs: 100, endElapsedMs: 1500 }) } });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); await context.addCookies([{ name: "session", value: await createSessionToken(owner.id, workspace.id), url: origin }]);
  const videoRange = await context.request.get(`${origin}/api/runs/${failing.id}/artifacts/${videoArtifact.id}/download`, { headers: { Range: "bytes=0-31" } });
  assert.equal(videoRange.status(), 206); assert.equal(videoRange.headers()["content-range"], `bytes 0-31/${videoBytes.length}`); assert.equal(videoRange.headers()["accept-ranges"], "bytes"); assert.deepEqual(await videoRange.body(), videoBytes.subarray(0, 32));
  page = await context.newPage(); page.setDefaultTimeout(12_000);
  const external = []; page.on("request", (request) => { if (/capture-attacker\.invalid/.test(request.url())) external.push(request.url()); }); await page.route("https://capture-attacker.invalid/**", (route) => route.abort());
  page.on("pageerror", (error) => errors.push(error.message)); page.on("console", (message) => { if (message.type() === "error" && !message.text().includes("409")) consoleErrors.push(message.text()); });
  const screenshot = async (name) => { if (process.env.UI_SCREENSHOT_DIR) { await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, name), fullPage: true, animations: "disabled" }); } };
  async function mobileFits(name) { await page.setViewportSize({ width: 390, height: 844 }); await page.waitForFunction(() => !document.querySelector("aside") || document.querySelector("aside").getBoundingClientRect().right <= 1); const dimensions = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: innerWidth, overflowing: [...document.querySelectorAll("main *")].filter((element) => { const box = element.getBoundingClientRect(); return box.width && box.right > innerWidth + 1 && getComputedStyle(element).position !== "fixed"; }).slice(0, 8).map((element) => ({ tag: element.tagName, className: element.className, text: element.textContent.slice(0, 60) })) })); assert(dimensions.width <= dimensions.viewport + 1, `${name} overflow: ${JSON.stringify(dimensions)}`); await screenshot(`${name}-mobile.png`); await page.setViewportSize({ width: 1440, height: 1000 }); }
  await page.goto(`${origin}/dashboard/runs/${failing.id}`);
  const explorer = page.getByRole("region", { name: "Snapshot Explorer", exact: true }); await expect(explorer.getByRole("heading", { name: "Click confirm", exact: true })).toBeVisible(); await explorer.getByText("4 captures", { exact: true }).waitFor();
  const preview = explorer.locator('iframe[title="Captured DOM preview"]'); await preview.waitFor(); assert.equal(await preview.getAttribute("sandbox"), ""); assert.equal(await preview.getAttribute("referrerpolicy"), "no-referrer");
  await page.waitForFunction(() => document.querySelector('iframe[title="Captured DOM preview"]')?.srcdoc.includes("Payment declined"));
  const document = await preview.getAttribute("srcdoc"); assert(document.includes("script-src 'none'")); assert(document.includes("connect-src 'none'")); assert(!document.includes("https://capture-attacker.invalid")); assert(!document.includes("onerror=")); assert(!document.includes("onclick=")); assert(!document.includes("javascript:"));
  assert.equal(await preview.evaluate((frame) => { try { return !!frame.contentWindow.document; } catch (error) { return error.name !== "SecurityError"; } }), false, "captured document must have an opaque origin");
  await explorer.getByRole("button", { name: "Step 1 before snapshot", exact: true }).click(); await page.waitForFunction(() => document.querySelector('iframe[title="Captured DOM preview"]')?.srcdoc.includes("Waiting for payment"));
  await explorer.getByRole("button", { name: "Step 1 after snapshot", exact: true }).click(); await page.waitForFunction(() => document.querySelector('iframe[title="Captured DOM preview"]')?.srcdoc.includes("Payment declined"));
  await explorer.getByRole("button", { name: "Next step", exact: true }).click(); await page.waitForFunction(() => document.querySelector('iframe[title="Captured DOM preview"]')?.srcdoc.includes("No receipt")); await explorer.getByRole("button", { name: "Previous step", exact: true }).click();
  await expect(explorer.getByRole("button", { name: "Step 1 after snapshot", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(explorer.getByRole("button", { name: "Hide inspector", exact: true })).toBeVisible();
  await explorer.getByLabel("Find a captured element", { exact: true }).fill("#receipt"); await explorer.getByRole("list", { name: "Captured element tree", exact: true }).getByRole("button", { name: /#receipt.*Payment declined/ }).click(); await explorer.getByRole("heading", { name: "Element inspector", exact: true }).waitFor();
  await explorer.getByText("~1 changed", { exact: true }).waitFor();
  await explorer.getByLabel("Snapshot comparison", { exact: true }).selectOption("passing"); const baselineLink = explorer.getByRole("link", { name: "View matching passing run ↗", exact: true }); await baselineLink.waitFor(); assert.equal(await baselineLink.getAttribute("href"), `/dashboard/runs/${passing.id}`); await explorer.getByText("− Order confirmed", { exact: true }).waitFor(); await explorer.getByText("+ Payment declined", { exact: true }).waitFor();
  const capturedFrame = page.frameLocator('iframe[title="Captured DOM preview"]');
  await capturedFrame.getByText("Payment declined", { exact: true }).waitFor({ state: "visible" });
  assert.equal(await capturedFrame.locator("#receipt").textContent(), "Payment declined"); assert.equal(await capturedFrame.locator("#confirm").textContent(), "Pay now");
  for (const selector of ["#receipt", "#confirm"]) { const pixels = PNG.sync.read(await capturedFrame.locator(selector).screenshot()); let darkPixels = 0; for (let i = 0; i < pixels.data.length; i += 4) if (pixels.data[i] < 80 && pixels.data[i + 1] < 80 && pixels.data[i + 2] < 80 && pixels.data[i + 3] > 0) darkPixels++; assert(darkPixels > 20, `${selector} must paint readable text rather than a blank preview`); }
  if (process.env.UI_SCREENSHOT_DIR) { await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true }); await preview.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, "run-inspector-dom-preview.png") }); }
  await screenshot("run-inspector-dom-desktop.png"); await mobileFits("run-inspector-dom");
  // Inspect the actual painted studio at each layout boundary. Keep one selected
  // element and explicit zoom while toggling/reshaping the surrounding panels.
  const studioMeasurements = [];
  const studioCanvas = explorer.getByRole("region", { name: "Snapshot canvas", exact: true });
  const studioTools = explorer.getByRole("complementary", { name: "Snapshot inspection tools", exact: true });
  const selectedElement = () => studioTools.getByRole("heading", { name: "Element inspector", exact: true }).locator("..").getByText("#receipt", { exact: true });
  const verdict = page.getByRole("region", { name: "Run verdict and attempt", exact: true });
  await explorer.getByLabel("Snapshot zoom", { exact: true }).selectOption("75");
  for (const width of [1920, 1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
    await expect(explorer.getByRole("button", { name: "Step 1 after snapshot", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(explorer.getByLabel("Snapshot zoom", { exact: true })).toHaveValue("75");
    await expect(selectedElement()).toBeVisible();
    await expect(capturedFrame.getByText("Payment declined", { exact: true })).toBeVisible();
    const toolsBounds = await studioTools.boundingBox(), previewBounds = await studioCanvas.boundingBox();
    assert(toolsBounds && previewBounds);
    if (width >= 1440) {
      assert(toolsBounds.x >= previewBounds.x + previewBounds.width, "wide studio places inspection tools to the right of the canvas");
      const beforeWidth = previewBounds.width;
      await explorer.getByRole("button", { name: "Hide inspector", exact: true }).click();
      await expect(studioTools).toHaveCount(0);
      await expect.poll(async () => (await studioCanvas.boundingBox())?.width || 0).toBeGreaterThan(beforeWidth + 260);
      await expect(explorer.getByLabel("Snapshot zoom", { exact: true })).toHaveValue("75");
      await expect(explorer.getByRole("button", { name: "Step 1 after snapshot", exact: true })).toHaveAttribute("aria-pressed", "true");
      await explorer.getByRole("button", { name: "Show inspector", exact: true }).click();
      await expect(selectedElement()).toBeVisible();
      await expect.poll(async () => Math.abs(((await studioCanvas.boundingBox())?.width || 0) - beforeWidth)).toBeLessThan(2);
    } else {
      assert(toolsBounds.y >= previewBounds.y + previewBounds.height, "narrow studio stacks inspection tools beneath the canvas");
    }
    const nodePixels = PNG.sync.read(await capturedFrame.locator("#receipt").screenshot({ animations: "disabled" }));
    let darkPixels = 0;
    for (let index = 0; index < nodePixels.data.length; index += 4) if (nodePixels.data[index] < 80 && nodePixels.data[index + 1] < 80 && nodePixels.data[index + 2] < 80 && nodePixels.data[index + 3] > 0) darkPixels++;
    assert(darkPixels > 20, `${width}px captured checkout message must paint text rather than a blank canvas`);
    await expect(verdict).toHaveCSS("position", "sticky");
    if (width === 390) await verdict.evaluate((element) => window.scrollTo(0, window.scrollY + element.getBoundingClientRect().top + 180));
    else {
      // On a desktop viewport the evidence panes scroll, so the verdict never leaves.
      await page.evaluate(() => window.scrollTo(0, 0));
      const shell = await explorer.boundingBox(); assert(shell.y + shell.height <= 1080, `the evidence area fits at ${width}: ${JSON.stringify(shell)}`);
    }
    if (width === 390) await expect.poll(() => verdict.evaluate((element) => Math.abs(element.getBoundingClientRect().top - parseFloat(getComputedStyle(element).top)))).toBeLessThan(2);
    const context = await verdict.evaluate((element) => ({ top: element.getBoundingClientRect().top, offset: parseFloat(getComputedStyle(element).top), bottom: element.getBoundingClientRect().bottom, text: element.textContent }));
    assert.equal(context.offset, width === 390 ? 56 : 0, "verdict clears the actual mobile toolbar and uses the desktop top edge");
    assert(context.bottom < (width === 390 ? 844 : 1080), "verdict remains in the visible viewport while investigating");
    assert.match(context.text, /Release gate: failed/); assert.match(context.text, /Attempt\s+1\s+of\s+1/);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await studioCanvas.scrollIntoViewIfNeeded();
    const actualCanvas = await studioCanvas.boundingBox();
    studioMeasurements.push({ width, canvas: actualCanvas, tools: toolsBounds, verdict: context, paintedTextPixels: darkPixels });
    if (process.env.UI_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, `run-studio-${width}.png`), animations: "disabled" });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await explorer.getByLabel("Snapshot zoom", { exact: true }).selectOption("fit");
  await expect(selectedElement()).toBeVisible();
  if (process.env.UI_SCREENSHOT_DIR) await writeFile(join(process.env.UI_SCREENSHOT_DIR, "studio-measurements.json"), JSON.stringify(studioMeasurements, null, 2));
  await explorer.getByRole("button", { name: "Failure timeline", exact: true }).click(); const timeline = explorer.getByRole("list", { name: "Execution timeline", exact: true }); await timeline.getByText("Payment request failed", { exact: true }).waitFor();
  await explorer.locator("video").evaluate((video) => { window.__inspectorMediaEvents = []; for (const type of ["loadedmetadata", "loadeddata", "canplay", "seeking", "seeked"]) video.addEventListener(type, () => window.__inspectorMediaEvents.push({ type, time: video.currentTime, seekable: [...Array(video.seekable.length)].map((_, i) => [video.seekable.start(i), video.seekable.end(i)]) })); });
  await timeline.getByRole("button", { name: "Seek session video to 0.30s", exact: true }).click();
  await page.waitForFunction(() => { const video = document.querySelector('section[aria-label="Snapshot Explorer"] video'); return video?.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - .2) < .04; });
  assert.equal(await explorer.locator("video").count(), 1);
  await explorer.getByLabel("Timeline event filter", { exact: true }).selectOption("request"); assert.equal(await timeline.getByRole("listitem").count(), 1); await timeline.getByText("POST https://staging.example.test/orders", { exact: true }).waitFor();
  await explorer.getByLabel("Timeline event filter", { exact: true }).selectOption("errors"); await explorer.getByText("3 events", { exact: true }).waitFor(); assert.equal(await timeline.getByText("Receipt lookup skipped", { exact: true }).count(), 0);
  await explorer.getByLabel("Timeline event filter", { exact: true }).selectOption("all"); await explorer.getByLabel("Selected step only", { exact: true }).check(); await explorer.getByText("4 events", { exact: true }).waitFor(); assert.equal(await timeline.getByText("Receipt lookup skipped", { exact: true }).count(), 0);
  await screenshot("run-inspector-timeline-desktop.png"); await mobileFits("run-inspector-timeline");
  await explorer.getByRole("button", { name: "Inspect", exact: true }).click(); await explorer.getByLabel("Captured assertion type", { exact: true }).selectOption("text_equals"); await explorer.getByRole("button", { name: "Review assertion", exact: true }).click(); await explorer.getByRole("heading", { name: "Review captured assertion", exact: true }).waitFor(); assert.equal(JSON.parse((await prisma.flow.findUniqueOrThrow({ where: { id: flow.id } })).steps).length, 2, "review does not mutate a flow");
  await explorer.getByRole("button", { name: "Add assertion to flow", exact: true }).click(); await explorer.getByText("Assertion added beside its source step. Future runs use the new flow revision.", { exact: true }).waitFor(); const changed = JSON.parse((await prisma.flow.findUniqueOrThrow({ where: { id: flow.id } })).steps); assert.equal(changed.length, 3); assert.equal(changed[0].id, "checkout"); assert.equal(changed[1].selector, "#receipt"); assert.equal(changed[1].assertion_type, "text_equals"); assert.equal(changed[1].value, "Payment declined"); assert.equal(changed[2].id, "receipt");
  await explorer.getByRole("button", { name: "Review assertion", exact: true }).click(); await explorer.getByRole("button", { name: "Add assertion to flow", exact: true }).click(); await explorer.getByText("The flow changed since this capture. Review the assertion draft against the latest flow before adding it.", { exact: true }).waitFor(); assert.equal(JSON.parse((await prisma.flow.findUniqueOrThrow({ where: { id: flow.id } })).steps).length, 3);
  assert.deepEqual(external, [], "captured scripts/styles/resources must not make external requests"); assert.equal(await page.evaluate(() => window.__capturedScriptExecuted === true), false);
  await explorer.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(explorer.getByLabel("Compare against")).toHaveValue("states");
  await expect(explorer.getByRole("slider", {name:"Drag to compare evidence"})).toBeVisible();
  await expect(explorer.locator('iframe[title="Before"]')).toHaveAttribute("sandbox", "");
  await expect(explorer.locator('iframe[title="After"]')).toHaveAttribute("sandbox", "");
  await explorer.getByRole("button", {name:"AI investigation"}).click();
  const analysisPath = "**/api/runs/"+failing.id+"/analyze";
  await page.route(analysisPath, route => route.fulfill({json:{
    category:"environment", model:"fixture", confidence:0.75, summary:"Review the unavailable test service.",
    evidence:"The request failed.", suggestedAction:"Check the test service."
  }}));
  await explorer.getByRole("button", {name:"Analyze failure"}).click();
  await expect(explorer.getByText("Review the unavailable test service.")).toBeVisible();
  await page.unroute(analysisPath);
  await verifyRunLayout({page, prisma, workspace, owner, browser, runBase, origin, freezeFlowDefinition, capturePageSnapshot, persistRunObservation});
  await verifyRunReview({page, prisma, runBase, workspace, origin, writeStepScreenshot, PNG, screenshot});
  const nativeStep = { id: "native-confirm", action: "mobile", selector: "", tag_name: "", timestamp: 0, source: "mobile", url: "", mobile: { command: "tap", selector: { using: "id", value: "com.example:id/confirm" } } };
  const nativeFlow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Native capture investigation", source: "mobile", steps: JSON.stringify([nativeStep]), stepCount: 1 } }); const nativeFrozen = await freezeFlowDefinition(prisma, workspace.id, nativeFlow.id, owner.id);
  const nativeRun = await prisma.run.create({ data: { ...runBase, ...nativeFrozen, flowId: nativeFlow.id, status: "passed", targetUrl: "native://fixture", deviceProfileKey: "mobile:inspector-ui", mobileTarget: JSON.stringify({ schemaVersion: 1, deviceId: "archived-fixture", deviceKind: "physical", platform: "android", driver: "appium", mode: "native", deviceName: "Native fixture phone", platformVersion: "15", options: {}, cohortKey: "mobile:inspector-ui" }), mobileResult: JSON.stringify({ actualDevice: { platformName: "Android" } }) } });
  const nativePng = new PNG({ width: 390, height: 844 }); nativePng.data.fill(160); const stored = await writeStepScreenshot(workspace.id, nativeRun.id, 0, PNG.sync.write(nativePng)); await prisma.stepResult.create({ data: { runId: nativeRun.id, stepIndex: 0, stepId: nativeStep.id, action: "mobile", selector: "", status: "passed", duration: 100, screenshotPath: stored.relPath } });
  for (const phase of ["before", "after"]) { const snapshot = captureNativeSnapshot(`<hierarchy><android.widget.Button resource-id="com.example:id/confirm" text="${phase === "before" ? "Confirm" : "Confirmed"}" bounds="[20,30][350,90]"/></hierarchy>`, { stepIndex: 0, stepId: nativeStep.id, phase, elapsedMs: phase === "before" ? 10 : 100, viewport: { width: 390, height: 844 } }); await persistRunObservation(nativeRun.id, workspace.id, "native-ui-claim", { category: "dom-snapshot", mimeType: "application/json", fileName: `native-${phase}.json`, encoding: "utf8", stepIndex: 0, stepId: nativeStep.id, data: JSON.stringify(snapshot), redacted: true }, [], (action) => prisma.$transaction(action)); }
  await page.goto(`${origin}/dashboard/runs/${nativeRun.id}`); const nativeExplorer = page.getByRole("region", { name: "Snapshot Explorer", exact: true }); await nativeExplorer.getByText("2 captures", { exact: true }).waitFor(); const nativeImage = nativeExplorer.getByRole("img", { name: "Native step screenshot", exact: true }); await nativeImage.waitFor(); await nativeImage.evaluate((image) => image.decode()); await nativeExplorer.getByRole("button", { name:"Inspect",exact:true }).click(); await nativeExplorer.getByLabel("Find a captured element", { exact: true }).fill("com.example:id/confirm"); await nativeExplorer.getByRole("list", { name: "Captured element tree", exact: true }).getByRole("button", { name: /com.example:id\/confirm.*Confirmed/ }).click(); await nativeExplorer.getByLabel("Captured assertion type", { exact: true }).selectOption("visible"); await nativeExplorer.getByRole("button", { name: "Review assertion", exact: true }).click(); await nativeExplorer.getByRole("heading", { name: "Review captured assertion", exact: true }).waitFor(); await screenshot("run-inspector-native-desktop.png"); await mobileFits("run-inspector-native");
  const wideFlow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Wide desktop checkout investigation", steps: JSON.stringify([steps[0]]), stepCount: 1 } });
  const wideFrozen = await freezeFlowDefinition(prisma, workspace.id, wideFlow.id, owner.id);
  const wideRun = await prisma.run.create({ data: { ...runBase, ...wideFrozen, flowId: wideFlow.id, status: "passed" } });
  await prisma.stepResult.create({ data: { runId: wideRun.id, stepIndex: 0, stepId: steps[0].id, action: "click", selector: "#confirm", status: "passed", duration: 100 } });
  const wideContext = await browser.newContext({ viewport: { width: 1920, height: 1080 } }); const wideSource = await wideContext.newPage();
  await wideSource.setContent('<!doctype html><style>body{margin:0;font:18px sans-serif;background:#edf2f5}main{position:relative;width:1920px;height:1500px;padding:48px;box-sizing:border-box}h1{font-size:40px}button{padding:18px 28px;border:0;border-radius:8px;background:#06b6d4;color:#07131a;font-size:18px}p{padding:16px;background:white}#far-panel{position:absolute;left:1360px;top:720px;width:400px;padding:24px;background:white;border:1px solid #94a3b8;border-radius:12px}</style><main id="wide-app"><h1>Checkout at its captured desktop size</h1><button id="confirm">Pay now</button><p id="receipt">Ready for review</p><section id="far-panel"><h2>Delivery details</h2><button id="far-action">Inspect far element</button></section></main>');
  const wideSnapshot = await capturePageSnapshot(wideSource, { phase: "after", stepIndex: 0, stepId: steps[0].id, elapsedMs: 250, secrets: [], selector: "#confirm" });
  await persistRunObservation(wideRun.id, workspace.id, "wide-inspector-ui-claim", { category: "dom-snapshot", mimeType: "application/json", fileName: "wide-after.json", encoding: "utf8", stepIndex: 0, stepId: steps[0].id, data: JSON.stringify(wideSnapshot), redacted: true }, [], (action) => prisma.$transaction(action)); await wideContext.close();
  await page.setViewportSize({ width: 3840, height: 2160 }); await page.goto(`${origin}/dashboard/runs/${wideRun.id}`);
  const wideExplorer = page.getByRole("region", { name: "Snapshot Explorer", exact: true }); await wideExplorer.getByText("1 captures", { exact: true }).waitFor();
  const widePreview = wideExplorer.locator('iframe[title="Captured DOM preview"]'); const canvas = wideExplorer.getByRole("region", { name: "Snapshot canvas", exact: true });
  await page.frameLocator('iframe[title="Captured DOM preview"]').getByText("Ready for review", { exact: true }).waitFor({ state: "visible" });
  await page.waitForFunction(() => { const frame = document.querySelector('iframe[title="Captured DOM preview"]'); return frame && new DOMMatrixReadOnly(getComputedStyle(frame).transform).a >= .65; });
  const wideBounds = await wideExplorer.boundingBox(); const canvasBounds = await canvas.boundingBox();
  assert(wideBounds.width >= 1700, `wide desktop inspector should use available room: ${wideBounds.width}`); assert(canvasBounds.width >= 1200, `wide desktop canvas should stay readable: ${canvasBounds.width}`); assert(canvasBounds.height >= Math.floor(canvasBounds.width * 1080 / 1920), `wide desktop canvas should show the whole captured viewport: ${canvasBounds.width}x${canvasBounds.height}`);
  assert.equal(await wideExplorer.getByLabel("Snapshot zoom", { exact: true }).inputValue(), "fit"); await screenshot("run-inspector-wide-fit.png");
  await wideExplorer.getByLabel("Snapshot zoom", { exact: true }).selectOption("100");
  await page.waitForFunction(() => new DOMMatrixReadOnly(getComputedStyle(document.querySelector('iframe[title="Captured DOM preview"]')).transform).a === 1);
  assert((await canvas.evaluate((element) => element.scrollWidth)) >= 1920, "actual size retains the captured viewport and scrolls within the canvas");
  await wideExplorer.getByLabel("Snapshot zoom", { exact: true }).selectOption("150");
  await page.waitForFunction(() => new DOMMatrixReadOnly(getComputedStyle(document.querySelector('iframe[title="Captured DOM preview"]')).transform).a === 1.5);
  await canvas.evaluate((element) => { element.scrollLeft = 1200; element.scrollTop = 600; });
  const farButton = await page.frameLocator('iframe[title="Captured DOM preview"]').locator("#far-action").boundingBox(); const scrolledCanvas = await canvas.boundingBox();
  assert(farButton.x > scrolledCanvas.x && farButton.x + farButton.width < scrolledCanvas.x + scrolledCanvas.width); assert(farButton.y > scrolledCanvas.y && farButton.y + farButton.height < scrolledCanvas.y + scrolledCanvas.height);
  await page.mouse.click(farButton.x + farButton.width / 2, farButton.y + farButton.height / 2);
  await wideExplorer.getByText("#far-action", { exact: true }).waitFor();
  const preservedPan = await canvas.evaluate((element) => ({ x: element.scrollLeft, y: element.scrollTop })); assert(preservedPan.x >= 1000 && preservedPan.y >= 500, "picking an element must preserve the zoomed canvas pan position");
  await screenshot("run-inspector-wide-zoom-pick.png");
  await wideExplorer.getByRole("button", { name: "Expand preview", exact: true }).click(); const expanded = page.getByRole("dialog", { name: /^Snapshot preview/ }); await expanded.waitFor({ state: "visible" });
  const expandedCanvas = await expanded.getByRole("region", { name: "Snapshot canvas", exact: true }).boundingBox(); assert(expandedCanvas.width >= 2100 && expandedCanvas.height > canvasBounds.height, "expanded preview should provide a larger workspace");
  assert.equal(await page.evaluate(() => document.body.style.overflow), "hidden"); await screenshot("run-inspector-wide-expanded.png"); await page.keyboard.press("Escape"); await expanded.waitFor({ state: "hidden" });
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Expand preview" && document.activeElement === button)); assert.notEqual(await page.evaluate(() => document.body.style.overflow), "hidden");
  await wideExplorer.getByLabel("Snapshot zoom", { exact: true }).selectOption("100"); await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => !document.querySelector("aside") || document.querySelector("aside").getBoundingClientRect().right <= 1);
  const mobileCanvas = await canvas.evaluate((element) => ({ width: element.clientWidth, scrollWidth: element.scrollWidth })); assert(mobileCanvas.scrollWidth >= 1920 && mobileCanvas.scrollWidth > mobileCanvas.width + 1000, "mobile actual-size preview pans inside its own canvas");
  const layoutMeasurements = { desktopViewport: { width: 3840, height: 2160 }, inspector: { width: wideBounds.width, height: wideBounds.height }, canvas: { width: canvasBounds.width, height: canvasBounds.height, fitPercent: Math.round(canvasBounds.width / 1920 * 100) }, expandedCanvas: { width: expandedCanvas.width, height: expandedCanvas.height }, pickedPan: preservedPan, mobileCanvas };
  console.log("Inspector layout measurements:", JSON.stringify(layoutMeasurements)); if (process.env.UI_SCREENSHOT_DIR) await writeFile(join(process.env.UI_SCREENSHOT_DIR, "layout-measurements.json"), JSON.stringify(layoutMeasurements, null, 2));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "actual-size preview must not overflow the mobile page"); await screenshot("run-inspector-wide-actual-mobile.png");
  await wideExplorer.getByRole("button", { name: "Expand preview", exact: true }).click(); const mobileExpanded = page.getByRole("dialog", { name: /^Snapshot preview/ }); await mobileExpanded.getByRole("button", { name: "Exit expanded preview", exact: true }).waitFor(); assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "expanded preview must not overflow the mobile page"); await mobileExpanded.getByRole("button", { name: "Exit expanded preview", exact: true }).click(); await mobileExpanded.waitFor({ state: "hidden" }); await page.waitForFunction(() => [...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Expand preview" && document.activeElement === button)); assert.notEqual(await page.evaluate(() => document.body.style.overflow), "hidden"); await wideExplorer.getByLabel("Snapshot zoom", { exact: true }).selectOption("fit"); await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(await widePreview.getAttribute("sandbox"), "", "zoom and expansion preserve the opaque sandbox");
  const viewerContext = await browser.newContext(); await viewerContext.addCookies([{ name: "session", value: await createSessionToken(viewer.id, workspace.id), url: origin }]); const viewerPage = await viewerContext.newPage(); await viewerPage.goto(`${origin}/dashboard/runs/${failing.id}`); const viewerExplorer = viewerPage.getByRole("region", { name: "Snapshot Explorer", exact: true }); await viewerExplorer.getByText("4 captures", { exact: true }).waitFor(); await viewerExplorer.getByLabel("Find a captured element", { exact: true }).fill("#receipt"); await viewerExplorer.getByRole("list", { name: "Captured element tree", exact: true }).getByRole("button", { name: /#receipt.*Payment declined/ }).click(); assert.equal(await viewerExplorer.getByRole("button", { name: "Review assertion", exact: true }).count(), 0); await viewerContext.close();
  assert.deepEqual(errors, []); assert.deepEqual(consoleErrors, []);
  console.log("Run inspector UI passed: retained actual DOM captures per step/phase, element inspection, before/passing diffs, timeline filtering, reviewed adjacent assertion insertion and revision guard, real session video seek offsets, opaque sandbox/CSP with no captured scripts/network, native hierarchy/screenshot, viewer roles, wide desktop fit/zoom/pan/picking/expansion/focus, painted1920/1440/390 studio layouts, sticky verdict offsets, inspector collapse preserving selection/zoom, and responsive mobile scrolling.");
} catch (error) { console.error("Inspector UI diagnostics:", { url: page?.url(), errors, consoleErrors, mediaEvents: page ? await page.evaluate(() => window.__inspectorMediaEvents).catch(() => []) : [], server: logs.slice(-7000), video: page ? await page.locator("video").evaluateAll((videos) => videos.map((video) => ({ time: video.currentTime, duration: video.duration, readyState: video.readyState, networkState: video.networkState, error: video.error?.message, source: video.currentSrc }))).catch(() => []) : [] }); if (page && process.env.UI_SCREENSHOT_DIR) { await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, "inspector-failure.png"), fullPage: true }).catch(() => undefined); } throw error;
} finally { await browser?.close(); child.kill("SIGTERM"); await childExited; await prisma.$disconnect(); await rm(directory, { recursive: true, force: true }); }
