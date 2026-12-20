import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { PNG } from "pngjs";
import { chromium } from "playwright";

// Run after npm run build. Inventory is isolated fixture data; execution/provider
// verification is never called, so this suite needs no hardware or paid services.
const directory = await mkdtemp(join(tmpdir(), "testimprint-device-studio-ui-"));
const database = join(directory, "test.db");
Object.assign(process.env, { DATABASE_URL: `file:${database}`, AUTH_SECRET: "isolated-device-lab-auth-secret-at-least-32-characters", ENVIRONMENT_SECRET_KEY: "isolated-device-lab-environment-secret-at-least-32-characters", NODE_ENV: "test" });
await writeFile(database, "");
const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env: process.env, encoding: "utf8" });
assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");
const { encodeManagedValue } = await import("../src/server/managed-data.ts");
const { executeStudioJob } = await import("../src/lib/mobile/studio-driver.ts");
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
let stopWorker = false, worker;
try {
  const deadline = Date.now() + 30_000;
  while (true) { try { if ((await fetch(`${origin}/readyz`)).ok) break; } catch {} if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Studio UI server failed to start: ${logs}`); await new Promise((resolve) => setTimeout(resolve, 100)); }
  const owner = await prisma.user.create({ data: { name: "Studio QA", email: "owner@studio-ui.test", password: "unused", workspace: "Studio" } });
  const workspace = await prisma.workspace.create({ data: { name: "Studio", slug: "studio-ui", ownerId: owner.id } });
  await prisma.workspaceMember.create({ data: { userId: owner.id, workspaceId: workspace.id, role: "owner" } });
  const viewer = await prisma.user.create({ data: { name: "Studio viewer", email: "viewer@studio-ui.test", password: "unused", workspace: "Studio" } });
  await prisma.workspaceMember.create({ data: { userId: viewer.id, workspaceId: workspace.id, role: "viewer" } });
  const connectorToken = "isolated-studio-ui-connector-token";
  const location = await prisma.privateLocation.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Fixture connector", enrollmentTokenHash: "unused", connectorTokenHash: hashOpaqueToken(connectorToken), status: "online", lastSeenAt: new Date(), capabilities: JSON.stringify({ mobile: true }) } });
  const provider = await prisma.mobileProvider.create({ data: { workspaceId: workspace.id, privateLocationId: location.id, name: "Fixture Appium", provider: "appium", enabled: true, config: JSON.stringify({ serverUrl: "http://127.0.0.1:4723" }) } });
  const device = await prisma.mobileDevice.create({ data: { workspaceId: workspace.id, privateLocationId: location.id, providerId: provider.id, name: "Studio fixture phone", platform: "android", kind: "physical", driver: "appium", udid: "studio-ui-device", platformVersion: "15", browserName: "Chrome", capabilities: JSON.stringify({ web: true, native: true, browsers: ["Chrome"] }), status: "available", lastSeenAt: new Date() } });
  const build = await prisma.mobileAppBuild.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Installed UI fixture", platform: "android", appPackage: "com.example" } });
  const environment = await prisma.environment.create({ data: { workspaceId: workspace.id, name: "staging", label: "Staging", baseUrl: "https://staging.example.test", isDefault: true } });
  const factory = await prisma.dataFactory.create({ data: { workspaceId: workspace.id, name: "Unique customer factory", definition: encodeManagedValue({ variables: { CUSTOMER_EMAIL: { kind: "email", domain: "example.test" } }, setupActions: [], cleanupActions: [] }) } });
  const pool = await prisma.accountPool.create({ data: { workspaceId: workspace.id, name: "Customer accounts", resetActions: encodeManagedValue([]) } });
  await prisma.testAccount.create({ data: { workspaceId: workspace.id, poolId: pool.id, name: "Clean account", encryptedVariables: encodeManagedValue({ TEST_USER: "fixture@example.test" }) } });
  const profile = await prisma.sessionProfile.create({ data: { workspaceId: workspace.id, name: "Staging login", origins: JSON.stringify(["https://staging.example.test"]), encryptedStorageState: encodeManagedValue({ cookies: [], origins: [] }) } });
  const png = new PNG({ width: 390, height: 844 });
  for (let y = 0; y < 844; y++) for (let x = 0; x < 390; x++) { const offset = (y * 390 + x) * 4, button = x > 20 && x < 370 && y > 40 && y < 100; png.data[offset] = button ? 20 : 12; png.data[offset + 1] = button ? 200 : 16; png.data[offset + 2] = button ? 220 : 24; png.data[offset + 3] = 255; }
  const screen = PNG.sync.write(png).toString("base64"); let typed = "", taps = 0, closed = 0;
  const appium = async (input, init = {}) => { const path = new URL(String(input)).pathname, method = init.method || "GET"; let value = null;
    if (method === "POST" && path === "/session") value = { sessionId: "studio-ui-session", capabilities: { platformName: "Android", "appium:platformVersion": "15", "appium:udid": device.udid } };
    else if (path.endsWith("/source")) value = `<hierarchy><android.widget.Button resource-id="com.example:id/submit" content-desc="Submit order" text="Submit" bounds="[20,40][370,100]"/><android.widget.EditText resource-id="com.example:id/password" text="${typed}" value="${typed}" password="${!!typed}" bounds="[20,120][370,180]"/></hierarchy>`;
    else if (path.endsWith("/screenshot")) value = screen;
    else if (path.endsWith("/window/rect")) value = { width: 390, height: 844 };
    else if (path.endsWith("/orientation")) value = "PORTRAIT";
    else if (path.endsWith("/context")) value = "NATIVE_APP";
    else if (path.endsWith("/element")) value = { "element-6066-11e4-a52e-4f735466cecf": "element" };
    else if (path.endsWith("/attribute/password")) value = "false";
    else if (path.endsWith("/name")) value = "android.widget.EditText";
    else if (path.endsWith("/click")) taps++;
    else if (path.endsWith("/value")) typed = JSON.parse(init.body).text;
    else if (method === "DELETE" && path === "/session/studio-ui-session") closed++;
    return new Response(JSON.stringify({ value }), { headers: { "Content-Type": "application/json" } });
  };
  const connectorRequest = async (path, body) => { const response = await fetch(`${origin}/api/connectors/studio/${path}`, { method: "POST", headers: { Authorization: `Bearer ${connectorToken}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }); if (!response.ok) throw new Error(`Mock connector ${path}: ${response.status} ${await response.text()}`); return response.json(); };
  worker = (async () => { while (!stopWorker) { const { job } = await connectorRequest("claim", {}); if (job) { const result = await executeStudioJob(job, { fetcher: appium }); await connectorRequest(`commands/${job.commandId}/complete`, { claimToken: job.claimToken, sessionToken: job.sessionToken, result }); } const setup = await connectorRequest("setup/claim", {}); if (setup.job) { const checkedAt = new Date().toISOString(); await connectorRequest(`setup/${setup.job.id}/complete`, { claimToken: setup.job.claimToken, report: { platform: "darwin", checkedAt, verifiedSession: false, devices: [], checks: [{ key: "WebDriverAgent session", status: "not_checked", summary: "Physical iPhone session not verified", fix: "Connect a trusted iPhone and verify WebDriverAgent signing in a real session.", checkedAt }, { key: "Appium server", status: "passed", summary: "Fixture connector reports server ready", checkedAt }] } }); } await new Promise((resolve) => setTimeout(resolve, 150)); } })();
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([{ name: "session", value: await createSessionToken(owner.id, workspace.id), url: origin }]);
  page = await context.newPage(); page.setDefaultTimeout(12_000);
  page.on("pageerror", (error) => errors.push(error.message)); page.on("console", (message) => { if (message.type() === "error" && !message.text().includes("503")) consoleErrors.push(message.text()); });
  const screenshot = async (name) => { if (process.env.UI_SCREENSHOT_DIR) { await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, name), fullPage: true }); } };
  async function mobileFits(name) { await page.setViewportSize({ width: 390, height: 844 }); await page.waitForFunction(() => !document.querySelector("aside") || document.querySelector("aside").getBoundingClientRect().right <= 1); const dimensions = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: innerWidth, overflowing: [...document.querySelectorAll("main *")].filter((element) => { const box = element.getBoundingClientRect(); return box.width && box.right > innerWidth + 1 && getComputedStyle(element).position !== "fixed"; }).slice(0, 6).map((element) => ({ tag: element.tagName, className: element.className, text: element.textContent.slice(0, 60) })) })); assert(dimensions.width <= dimensions.viewport + 1, `${name} mobile overflow: ${JSON.stringify(dimensions)}`); await screenshot(`${name}-mobile.png`); await page.setViewportSize({ width: 1440, height: 1000 }); }
  await page.goto(`${origin}/dashboard/device-lab`); await page.getByRole("heading", { name: "Device Lab", exact: true }).waitFor();
  const sections = page.getByRole("navigation", { name: "Device Lab sections", exact: true });
  await sections.getByRole("button", { name: "Setup wizard", exact: true }).click();
  await page.getByLabel("Diagnostic private runner", { exact: true }).selectOption(location.id); await page.getByLabel("Diagnostic Appium provider", { exact: true }).selectOption(provider.id);
  await page.getByRole("button", { name: "Run real setup checks", exact: true }).click();
  await page.getByText("Physical iPhone session not verified", { exact: true }).waitFor(); await page.getByText("not checked", { exact: true }).waitFor();
  await screenshot("device-setup-wizard-desktop.png"); await mobileFits("device-setup-wizard");
  await sections.getByRole("button", { name: "Live Studio", exact: true }).click();
  await page.getByLabel("Studio device", { exact: true }).selectOption(device.id); await page.getByLabel("App build", { exact: true }).selectOption(build.id);
  await page.getByRole("button", { name: "Open Studio session", exact: true }).click();
  await page.getByRole("img", { name: /Live Studio fixture phone screen/ }).waitFor();
  await page.getByLabel("Live refresh", { exact: true }).uncheck();
  await page.getByRole("button", { name: /android.widget.Button.*com.example:id\/submit/ }).click();
  assert.equal(await page.getByLabel("Studio selector", { exact: true }).inputValue(), "com.example:id/submit");
  await page.getByRole("button", { name: "Tap selected", exact: true }).click(); await page.getByRole("heading", { name: "Recorded actions · 1", exact: true }).waitFor(); assert.equal(taps, 1);
  await screenshot("device-studio-live-desktop.png"); await mobileFits("device-studio-live");
  await page.getByRole("button", { name: /android.widget.EditText.*com.example:id\/password/ }).click();
  await page.getByLabel("Sensitive Studio input", { exact: true }).check(); await page.getByLabel("Recorded secret variable", { exact: true }).fill("TEST_PASSWORD"); await page.getByLabel("Studio text to type", { exact: true }).fill("never-show-studio-secret");
  await page.getByRole("button", { name: "Type into selected", exact: true }).click(); await page.getByRole("heading", { name: "Recorded actions · 2", exact: true }).waitFor(); await page.getByText("{{TEST_PASSWORD}}", { exact: true }).waitFor();
  assert(!(await page.locator("main").innerText()).includes("never-show-studio-secret"));
  await page.getByRole("button", { name: "Swipe up", exact: true }).click(); await page.getByRole("heading", { name: "Recorded actions · 3", exact: true }).waitFor();
  await page.getByRole("button", { name: "Remove recorded step 3", exact: true }).click(); await page.getByRole("heading", { name: "Recorded actions · 2", exact: true }).waitFor();
  await page.getByRole("button", { name: "Close device session", exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll("p")].some((item) => item.textContent.includes("native · closed")));
  assert.equal(closed, 1); assert.equal((await prisma.mobileDevice.findUniqueOrThrow({ where: { id: device.id } })).status, "available");
  await page.getByLabel("Recorded flow name", { exact: true }).fill("Recorded mobile checkout"); await page.getByRole("button", { name: "Save recorded flow", exact: true }).click(); await page.getByRole("heading", { name: "Recorded mobile checkout", exact: true }).waitFor();
  const recorded = await prisma.flow.findFirstOrThrow({ where: { workspaceId: workspace.id, name: "Recorded mobile checkout" } }); assert.equal(JSON.parse(recorded.steps).length, 2); assert(!recorded.steps.includes("never-show-studio-secret"));
  const browserFlow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Managed browser fixture", steps: JSON.stringify([{ id: "navigate", action: "navigate", selector: "", value: "https://staging.example.test", timestamp: 0, tag_name: "", url: "", source: "manual" }]) } });
  await page.goto(`${origin}/dashboard/flows/${browserFlow.id}`); await page.getByRole("button", { name: "Run flow", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Run flow", exact: true }); await dialog.getByText("Managed test data & authentication", { exact: true }).click();
  await dialog.getByRole("checkbox", { name: factory.name, exact: true }).check(); await dialog.getByRole("checkbox", { name: /Customer accounts/ }).check(); await dialog.getByLabel("Reusable authentication session", { exact: true }).selectOption(profile.id);
  let payload; await page.route(`**/api/flows/${browserFlow.id}/run`, async (route) => { payload = route.request().postDataJSON(); await route.fulfill({ status: 503, json: { error: "Managed UI fixture: dispatch intercepted." } }); });
  await dialog.getByRole("button", { name: "Start run", exact: true }).click(); await dialog.getByText("Managed UI fixture: dispatch intercepted.", { exact: true }).waitFor(); assert.deepEqual(payload.parameters.__testimprint.managedData, { factoryIds: [factory.id], accountPoolIds: [pool.id], sessionProfileId: profile.id }); assert.equal(payload.environmentId, environment.id);
  await screenshot("managed-data-flow-target-desktop.png"); await mobileFits("managed-data-flow-target"); await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  const suite = await prisma.suite.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Managed data matrix", executionConfig: JSON.stringify({ parameters: { region: "eu", __testimprint: { accessibility: true } } }) } }); await prisma.suiteFlow.create({ data: { suiteId: suite.id, flowId: browserFlow.id } });
  await page.goto(`${origin}/dashboard/suites/${suite.id}`); await page.getByText("Managed test data & authentication", { exact: true }).click(); await page.getByRole("checkbox", { name: factory.name, exact: true }).check(); await page.getByRole("checkbox", { name: /Customer accounts/ }).check();
  const save = page.waitForResponse((response) => response.url().endsWith(`/api/quality/suites/${suite.id}/execution`) && response.request().method() === "PUT"); await page.getByRole("button", { name: "Save profile", exact: true }).click(); assert.equal((await save).status(), 200); const config = JSON.parse((await prisma.suite.findUniqueOrThrow({ where: { id: suite.id } })).executionConfig); assert.equal(config.parameters.region, "eu"); assert.equal(config.parameters.__testimprint.accessibility, true); assert.deepEqual(config.parameters.__testimprint.managedData.factoryIds, [factory.id]);
  await screenshot("managed-data-suite-desktop.png"); await mobileFits("managed-data-suite");
  const viewerContext = await browser.newContext({ viewport: { width: 390, height: 844 } }); await viewerContext.addCookies([{ name: "session", value: await createSessionToken(viewer.id, workspace.id), url: origin }]); const viewerPage = await viewerContext.newPage(); viewerPage.on("pageerror", (error) => errors.push(error.message)); await viewerPage.goto(`${origin}/dashboard/device-lab`); await viewerPage.getByRole("navigation", { name: "Device Lab sections", exact: true }).getByRole("button", { name: "Live Studio", exact: true }).click(); await viewerPage.getByRole("heading", { name: "Start a device session", exact: true }).waitFor(); assert.equal(await viewerPage.getByRole("button", { name: "Open Studio session", exact: true }).isDisabled(), true); await viewerContext.close();
  assert.equal(await prisma.run.count({ where: { workspaceId: workspace.id } }), 0); assert.deepEqual(errors, []); assert.deepEqual(consoleErrors, []);
  console.log("Device Studio UI passed: actual setup queue/report, browser→command queue→mocked W3C connector screen/inspection/recording/secret handling/stop/save, managed data dispatch/matrix preservation, viewer restrictions, responsive desktop/mobile. No physical hardware or external provider calls.");
} catch (error) { console.error("Studio UI diagnostics:", { url: page?.url(), errors, consoleErrors, server: logs.slice(-7000) }); if (page && process.env.UI_SCREENSHOT_DIR) { await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, "studio-failure.png"), fullPage: true }).catch(() => undefined); } throw error;
} finally { stopWorker = true; await worker?.catch(() => undefined); await browser?.close(); child.kill("SIGTERM"); await childExited; await prisma.$disconnect(); await rm(directory, { recursive: true, force: true }); }
