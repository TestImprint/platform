import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { expect } from "playwright/test";

const directory = await mkdtemp(join(tmpdir(), "testimprint-reporting-ui-"));
Object.assign(process.env, { DATABASE_URL: `file:${join(directory, "test.db")}`, AUTH_SECRET: "reporting-ui-isolated-auth-at-least-thirty-two", ENVIRONMENT_SECRET_KEY: "reporting-ui-isolated-encryption-at-least-thirty-two", NODE_ENV: "test" });
await writeFile(join(directory, "test.db"), "");
const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env: process.env, encoding: "utf8" }); assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts"), { createSessionToken } = await import("../src/server/auth.ts"), { encryptSecret } = await import("../src/server/secret-crypto.ts");
const reservation = createServer(); await new Promise((done) => reservation.listen(0, "127.0.0.1", done)); const port = reservation.address().port; await new Promise((done) => reservation.close(done)); const origin = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ["--import", "tsx", "src/server/start.ts"], { env: { ...process.env, PORT: String(port), PUBLIC_APP_URL: origin, NODE_ENV: "production", RUN_QUEUE_WORKER_DISABLED: "1", SUITE_SCHEDULER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", ARTIFACT_RETENTION_DISABLED: "1", REDIS_URL: "", ANTHROPIC_API_KEY: "", OTEL_EXPORTER_OTLP_ENDPOINT: "", OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "", SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots") }, stdio: ["ignore", "pipe", "pipe"] });
let logs = "", browser; child.stdout.on("data", (chunk) => { logs += chunk; }); child.stderr.on("data", (chunk) => { logs += chunk; }); const exited = new Promise((done) => child.once("exit", done));
try {
  const deadline = Date.now() + 30000; while (true) { try { if ((await fetch(`${origin}/readyz`)).ok) break; } catch {} if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Reporting UI server failed: ${logs}`); await new Promise((done) => setTimeout(done, 100)); }
  const owner = await prisma.user.create({ data: { email: "owner@report-ui.test", name: "Reporting Owner", password: "unused", workspace: "Reports" } }), viewer = await prisma.user.create({ data: { email: "viewer@report-ui.test", password: "unused", workspace: "Reports" } }), workspace = await prisma.workspace.create({ data: { name: "Reports", slug: "reporting-ui", ownerId: owner.id } }); await prisma.workspaceMember.createMany({ data: [{ workspaceId: workspace.id, userId: owner.id, role: "owner" }, { workspaceId: workspace.id, userId: viewer.id, role: "viewer" }] });
  const editor = await prisma.user.create({ data: { email: "editor@report-ui.test", password: "unused", workspace: "Reports" } }); await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: editor.id, role: "editor" } });
  const auth = await createSessionToken(owner.id, workspace.id), viewerAuth = await createSessionToken(viewer.id, workspace.id), editorAuth = await createSessionToken(editor.id, workspace.id);
  const request = async (path) => { const response = await fetch(`${origin}/api/${path}`, { headers: { Authorization: `Bearer ${auth}` } }); assert(response.ok, `${path}: ${response.status} ${await response.clone().text()}`); return response; };
  const step = (id, action, extra = {}) => ({ id, action, selector: "", tag_name: "", source: "test", timestamp: 0, url: "https://target.test", ...extra });
  const flow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Portable checkout", source: "web", steps: JSON.stringify([step("open", "navigate", { value: "https://target.test/checkout" }), step("password", "input", { selector: "#password", value: "{{PASSWORD}}", sensitive: true }), step("confirm", "assert", { selector: "#ready", assertion_type: "visible" })]) } });
  const unsupported = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Native checkout", source: "mobile", steps: JSON.stringify([step("tap-native", "mobile", { mobile: { command: "tap", selector: { using: "accessibility id", value: "Pay" } } })]) } });
  const apiFlow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Orders API", source: "web", steps: JSON.stringify([step("orders-api", "api", { api: { method: "GET", url: "https://target.test/api/orders", assertions: { status: 200 } } })]) } });
  const environment = await prisma.environment.create({ data: { workspaceId: workspace.id, name: "ci-preview", label: "CI preview", baseUrl: "https://target.test", variables: { create: { key: "PASSWORD", isSecret: true, value: encryptSecret("must-never-appear-in-export") } } } });
  const targetList = (await (await request("automation/targets")).json()).targets; assert.equal(targetList.length >= 4, true);
  browser = await chromium.launch(); const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true }); await context.addCookies([{ name: "session", value: auth, url: origin }]); const page = await context.newPage(); page.setDefaultTimeout(20000); const errors = []; page.on("pageerror", (error) => errors.push(error.message));
  const dialog = page.getByRole("dialog", { name: "Export automation", exact: true });
  const button = name => dialog.getByRole("button", { name, exact: true });
  const actionsOnly = dialog.getByRole("checkbox", { name: "Export actions and assertions only", exact: true });
  const shortcut = button("Export compatible steps");
  const blocked = dialog.getByText("This target cannot represent the complete flow", { exact: true });
  const previews = [], bundles = [];
  page.on("request", req => {
    if (req.method() !== "POST" || !req.url().startsWith(origin + "/api/automation/flows/")) return;
    if (req.url().endsWith("/preview")) previews.push(req.postDataJSON());
    if (req.url().endsWith("/bundle")) bundles.push(req.postDataJSON());
  });

  async function openExport(project) {
    await page.goto(origin + "/dashboard/flows/" + project.id);
    await page.getByRole("button", { name: "Export automation" }).click();
    await expect(dialog.getByRole("heading", { name: "Export automation", exact: true })).toBeVisible();
  }
  async function generate(project = flow, action = button("Generate project preview")) {
    const before = previews.length;
    const pending = page.waitForResponse(response =>
      response.url() === origin + "/api/automation/flows/" + project.id + "/preview" && response.request().method() === "POST");
    await action.click();
    const response = await pending;
    assert.equal(response.status(), 200, await response.text());
    const result = await response.json();
    await expect(button("Generate project preview")).toBeEnabled();
    assert.equal(previews.length, before + 1, "One click must submit exactly one preview");
    return result;
  }
  async function expectPolicies() {
    await expect(dialog.getByText("Visual approval", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Retry policy", { exact: true })).toBeVisible();
    await expect(shortcut).toBeEnabled();
  }
  async function expectNoProject() {
    await expect(dialog.getByRole("tab")).toHaveCount(0);
    await expect(button("Download project ZIP")).toHaveCount(0);
  }
  async function policyScreenshot(size) {
    if (!process.env.UI_SCREENSHOT_DIR) return;
    await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
    await shortcut.scrollIntoViewIfNeeded();
    await dialog.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, "automation-export-policies-" + size + ".png") });
  }

  await openExport(flow);
  await dialog.getByLabel("Browser", { exact: true }).selectOption("firefox");
  await dialog.getByLabel("Environment variables", { exact: true }).selectOption(environment.id);
  await dialog.getByLabel("Target URL (optional)", { exact: true }).fill("https://target.test/checkout");
  await expectPolicies();
  await expect(actionsOnly).not.toBeChecked();
  assert.equal(previews.length, 0);
  const strict = await generate();
  assert.equal(strict.canExport, false, "Platform policies must block strict export by default");
  assert.deepEqual(strict.issues.map(issue => issue.code), ["PLATFORM_POLICIES"]);
  assert.notEqual(previews[0].includePlatformPolicies, false);
  await expect(dialog.getByRole("heading", { name: "Full export needs TestImprint", exact: true })).toBeVisible();
  await expect(actionsOnly).not.toBeChecked();
  await expectPolicies();
  await expect(blocked).toHaveCount(0);
  await expectNoProject();
  await policyScreenshot("desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  await expectPolicies();
  assert(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 2), "Policy guidance must fit a phone viewport");
  await policyScreenshot("mobile");
  await page.setViewportSize({ width: 1440, height: 1000 });

  const initial = await generate(flow, shortcut);
  await expect(actionsOnly).toBeChecked();
  assert.deepEqual(previews[1], { ...previews[0], includePlatformPolicies: false });
  assert.equal(previews[1].browser, "firefox");
  assert.equal(previews[1].environmentId, environment.id);
  assert.equal(previews[1].targetUrl, "https://target.test/checkout");
  assert.equal(initial.canExport, true, JSON.stringify(initial.issues));
  assert(initial.generationId && initial.generationId !== strict.generationId);
  assert(!JSON.stringify(initial).includes("must-never-appear-in-export"));
  const editableFile = initial.files.find((file) => /\.(spec|test)\.ts$/.test(file.path)) || initial.files.find((file) => file.editable !== false && file.path.endsWith(".ts")); assert(editableFile, JSON.stringify(initial.files.map((file) => file.path)));
  await dialog.getByRole("button", { name: editableFile.path, exact: true }).click(); await dialog.getByLabel(`File content: ${editableFile.path}`, { exact: true }).fill(`${editableFile.content}\n// UI edited export marker\n`); assert.equal(await dialog.getByLabel(`File content: ${editableFile.path}`, { exact: true }).inputValue(), `${editableFile.content}\n// UI edited export marker\n`);
  const downloading = page.waitForEvent("download"); await dialog.getByRole("button", { name: "Download project ZIP", exact: true }).click(); const downloaded = await downloading; const zipPath = await downloaded.path(); assert(downloaded.suggestedFilename().endsWith(".zip"));
  assert.equal(previews.length, 2, "Editing and downloading must use the compatible preview");
  assert.equal(bundles.length, 1);
  const { files: sentFiles, ...bundleOptions } = bundles[0];
  assert.deepEqual(bundleOptions, { ...previews[1], generationId: initial.generationId, expectedDefinitionHash: initial.definitionHash });
  assert(sentFiles.some(file => file.path === editableFile.path && file.content.includes("UI edited export marker")));
  const zip = spawnSync("python3", ["-c", "import zipfile,json,sys; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({n:z.read(n).decode('utf-8') for n in z.namelist() if not n.endswith('/')}))", zipPath], { encoding: "utf8" }); assert.equal(zip.status, 0, zip.stderr); const project = JSON.parse(zip.stdout); assert(project[editableFile.path].includes("UI edited export marker")); assert(project["testimprint.json"]); const manifest = JSON.parse(project["testimprint.json"]); assert.equal(manifest.flowId, flow.id); assert.equal(manifest.policyMode, "actions-only"); assert.equal(manifest.definitionHash, initial.definitionHash); assert(Object.keys(project).some((path) => /env/i.test(path))); assert(!JSON.stringify(project).includes("must-never-appear-in-export"));
  if (process.env.UI_SCREENSHOT_DIR) { await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true }); await dialog.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, "automation-export-desktop.png") }); }
  await dialog.getByRole("tab", { name: "Manifest", exact: true }).click(); await dialog.getByText("environmentVariables", { exact: false }).waitFor(); await dialog.getByRole("tab", { name: "Run & report", exact: true }).click(); await dialog.getByRole("link", { name: "Settings → Reporters", exact: true }).waitFor();
  const java = targetList.find((target) => target.id === "playwright-java-junit"); await dialog.getByLabel("Framework", { exact: true }).selectOption(java.framework); await dialog.getByLabel("Language", { exact: true }).selectOption(java.language); await dialog.getByLabel("Build tool", { exact: true }).selectOption("gradle"); const javaPreview = await generate(); assert.equal(javaPreview.canExport, true, JSON.stringify(javaPreview.issues)); assert(javaPreview.files.some((file) => /gradle/.test(file.path)));
  const pest = targetList.find((target) => target.id === "pest-browser"); await dialog.getByLabel("Framework", { exact: true }).selectOption(pest.framework); await dialog.getByLabel("Project type", { exact: true }).selectOption("pest-browser"); const pestPreview = await generate(); assert.equal(pestPreview.canExport, true, JSON.stringify(pestPreview.issues)); assert(pestPreview.files.some((file) => file.path.endsWith(".php")));
  await page.keyboard.press("Escape"); await dialog.waitFor({ state: "detached" });
  // A real unsupported step remains blocking even with platform policies omitted.
  await openExport(unsupported);
  await expect(actionsOnly).not.toBeChecked();
  for (const omitPolicies of [false, true]) {
    if (omitPolicies) await actionsOnly.check();
    const native = await generate(unsupported);
    assert.equal(native.canExport, false);
    assert.equal(previews.at(-1).includePlatformPolicies === false, omitPolicies);
    assert.equal(native.issues.some(issue => issue.code === "PLATFORM_POLICIES"), !omitPolicies);
    const blockers = native.issues.filter(issue => issue.code === "ACTION_UNSUPPORTED");
    assert(blockers.length > 0, "Native steps must not be dropped");
    await expect(blocked).toBeVisible();
    for (const issue of blockers) await expect(dialog.getByText(issue.message, { exact: false })).toBeVisible();
    await expect(shortcut).toHaveCount(0);
    await expectNoProject();
  }
  await button("Close automation export").click();

  // The shortcut also works before any strict preview and retains the selected target.
  await openExport(apiFlow);
  await expect(actionsOnly).not.toBeChecked();
  await dialog.getByLabel("Framework", { exact: true }).selectOption(pest.framework);
  await dialog.getByLabel("Project type", { exact: true }).selectOption("pest-laravel-api");
  await dialog.getByLabel("Target URL (optional)", { exact: true }).fill("https://target.test");
  const apiProject = await generate(apiFlow, shortcut);
  await expect(actionsOnly).toBeChecked();
  assert.equal(previews.at(-1).target, "pest-laravel-api");
  assert.equal(previews.at(-1).includePlatformPolicies, false);
  assert.equal(apiProject.canExport, true, JSON.stringify(apiProject.issues));
  assert(apiProject.files.some(file => file.path.endsWith(".php")));
  await button("Close automation export").click();
  await page.goto(`${origin}/dashboard/settings?tab=reporters`); const panel = page.getByTestId("reporter-integration"); await panel.getByRole("heading", { name: "Pest, PHPUnit & JUnit reporting", exact: true }).waitFor(); await panel.getByRole("tab", { name: "Java / JUnit", exact: true }).click(); await panel.getByText("target/surefire-reports/TEST-*.xml", { exact: false }).waitFor();
  await panel.getByLabel("JUnit XML content", { exact: true }).fill('<!DOCTYPE testsuite [<!ENTITY secret SYSTEM "file:///etc/passwd">]><testsuite name="x"><testcase name="x"/></testsuite>'); await panel.getByRole("button", { name: "Import report", exact: true }).click(); await panel.getByRole("alert").filter({ hasText: /DTD|entit|DOCTYPE|invalid|unsupported/i }).waitFor();
  const xml = '<testsuites><testsuite name="UI suite" tests="3" failures="1" skipped="1"><testcase name="success" classname="Checkout" file="tests/CheckoutTest.php" dataset="synthetic-card" time="0.1"><flakyFailure message="Initial attempt">First attempt failed</flakyFailure><system-out>Sample checkout trace</system-out><system-err>Sample warning</system-err></testcase><testcase name="failure" classname="Checkout" time="0.2"><failure message="Expected confirmation"/></testcase><testcase name="not ready" classname="Checkout"><skipped message="Sandbox unavailable"/></testcase></testsuite></testsuites>';
  await panel.getByLabel("JUnit XML file", { exact: true }).setInputFiles({ name: "junit.xml", mimeType: "application/xml", buffer: Buffer.from(xml) }); await page.waitForFunction((expected) => document.querySelector('textarea[aria-label="JUnit XML content"]')?.value === expected, xml); await panel.getByLabel("Report framework", { exact: true }).selectOption("pest"); await panel.getByLabel("Suite name (optional)", { exact: true }).fill("UI imported Pest"); await panel.getByLabel("Report ID (optional)", { exact: true }).fill("ui-reporting-batch");
  const response = page.waitForResponse((response) => response.url().endsWith("/api/import/junit") && response.request().method() === "POST"); await panel.getByRole("button", { name: "Import report", exact: true }).click(); const importedResponse = await response; assert.equal(importedResponse.status(), 201, await importedResponse.text()); const imported = await importedResponse.json(); assert.equal(imported.imported, 3); assert(imported.runs.some((run) => run.status === "skipped")); await panel.getByText("3 results imported", { exact: true }).waitFor();
  const history = panel.locator("article").filter({ has: page.getByRole("heading", { name: "Report import history", exact: true }) }); await history.getByText("1 skipped", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "Import report", exact: true }).click(); await panel.getByText("Report already imported", { exact: true }).waitFor(); assert.equal(await prisma.run.count({ where: { workspaceId: workspace.id } }), 3);
  const passed = imported.runs.find((run) => run.status === "passed"); await panel.getByLabel("Run report", { exact: true }).selectOption(passed.id); const runLink = await panel.getByRole("link", { name: "Download run JUnit XML", exact: true }).getAttribute("href"); const runXml = await (await request(runLink.replace("/api/", ""))).text(); assert(runXml.includes("<testcase"));
  const importedSuite = (await (await request("suites")).json()).find((suite) => suite.name === "UI imported Pest"); await panel.getByLabel("Suite report", { exact: true }).selectOption(importedSuite.id); const batches = (await (await request(`reports/suites/${importedSuite.id}/batches`)).json()).items; assert(batches.length > 0); await panel.getByLabel("Suite launch batch", { exact: true }).selectOption(batches[0].id); const suiteLink = await panel.getByRole("link", { name: "Download suite JUnit XML", exact: true }).getAttribute("href"); const suiteXml = await (await request(suiteLink.replace("/api/", ""))).text(); assert(suiteXml.includes("<skipped"));
  const evidencePage = await context.newPage();
  evidencePage.on("pageerror", (error) => errors.push(error.message));
  await evidencePage.goto(`${origin}/dashboard/runs/${passed.id}`);
  assert.equal(await evidencePage.getByRole("button", { name: "Re-run", exact: true }).isDisabled(), true);
  await evidencePage.getByRole("link", { name: "Upload new results", exact: true }).waitFor();
  const externalEvidence = evidencePage.getByTestId("external-report-evidence");
  await externalEvidence.getByRole("heading", { name: "External test evidence", exact: true }).waitFor();
  await externalEvidence.getByText("synthetic-card", { exact: true }).waitFor();
  await externalEvidence.getByText("tests/CheckoutTest.php", { exact: true }).waitFor();
  await externalEvidence.getByText("Standard output", { exact: true }).click();
  await externalEvidence.getByText("Sample checkout trace", { exact: true }).waitFor();
  await externalEvidence.getByText("Reported retry history", { exact: false }).waitFor();
  await evidencePage.goto(`${origin}/dashboard/runs`);
  const skipped = imported.runs.find((run) => run.status === "skipped");
  const skippedFilter = evidencePage.getByRole("group", { name: "Filter runs by status" })
    .getByRole("button", { name: /^Skipped 1$/ });
  await skippedFilter.click();
  await evidencePage.waitForURL((url) => url.searchParams.get("status") === "skipped");
  await expect(skippedFilter).toHaveAttribute("aria-pressed", "true");
  const historyTable = evidencePage.getByRole("table", { name: "Run history" });
  await expect(historyTable.getByRole("button", { name: /^Inspect / })).toHaveCount(1);
  const skippedRow = historyTable.getByRole("row").filter({
    has: evidencePage.getByRole("button", { name: /Inspect .*not ready/ }),
  });
  await expect(skippedRow.getByRole("cell", { name: "Skipped", exact: true })).toBeVisible();
  await expect(skippedRow.getByRole("cell", { name: "External", exact: true })).toBeVisible();
  await skippedRow.getByRole("button", { name: /^Inspect / }).click();
  await expect(evidencePage.getByRole("link", { name: "Open full run" })).toHaveAttribute("href", "/dashboard/runs/" + skipped.id);
  await evidencePage.close();
  const externalPage = await context.newPage(); externalPage.on("pageerror", (error) => errors.push(error.message)); await externalPage.goto(`${origin}/dashboard/flows/${passed.flowId}`); assert.equal(await externalPage.getByRole("button", { name: "Run flow", exact: true }).isDisabled(), true); await externalPage.getByRole("link", { name: "Upload its results in Settings → Reporters", exact: true }).waitFor(); await externalPage.close();
  if (process.env.UI_SCREENSHOT_DIR) { await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, "reporter-settings-desktop.png"), fullPage: true }); }
  const generatedUpload = await fetch(`${origin}/api/import/junit`, { method: "POST", headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" }, body: JSON.stringify({ xml: '<testsuite name="Generated checkout"><testcase name="Portable checkout"/></testsuite>', framework: "playwright", generationId: initial.generationId, reportId: "ui-edited-generation" }) }); assert.equal(generatedUpload.status, 201, await generatedUpload.clone().text()); const generatedReport = await generatedUpload.json(); const provenancePage = await context.newPage(); provenancePage.on("pageerror", (error) => errors.push(error.message)); await provenancePage.goto(`${origin}/dashboard/runs/${generatedReport.runs[0].id}`); const provenance = provenancePage.getByTestId("external-report-evidence"); await provenance.getByText(initial.generationId, { exact: true }).waitFor(); await provenance.getByText("Generated files were edited before download; the captured definition identifies their original source.", { exact: true }).waitFor(); await provenancePage.close();
  const editorContext = await browser.newContext({ viewport: { width: 1280, height: 900 } }); await editorContext.addCookies([{ name: "session", value: editorAuth, url: origin }]); const editorPage = await editorContext.newPage(); editorPage.on("pageerror", (error) => errors.push(error.message)); await editorPage.goto(`${origin}/dashboard/settings?tab=reporters`); const editorPanel = editorPage.getByTestId("reporter-integration"); await editorPanel.waitFor(); await editorPanel.getByRole("button", { name: "Load sample XML", exact: true }).click(); assert.equal(await editorPanel.getByRole("button", { name: "Import report", exact: true }).isDisabled(), false); await editorContext.close();
  const readonly = await browser.newContext({ viewport: { width: 390, height: 844 } }); await readonly.addCookies([{ name: "session", value: viewerAuth, url: origin }]); const viewerPage = await readonly.newPage(); viewerPage.on("pageerror", (error) => errors.push(error.message)); await viewerPage.goto(`${origin}/dashboard/settings?tab=reporters`); const viewerPanel = viewerPage.getByTestId("reporter-integration"); await viewerPanel.waitFor(); await viewerPanel.getByText("ui-reporting-batch", { exact: true }).waitFor(); assert.equal(await viewerPanel.getByLabel("JUnit XML content", { exact: true }).isDisabled(), true); assert.equal(await viewerPanel.getByRole("button", { name: "Import report", exact: true }).isDisabled(), true); assert(await viewerPanel.evaluate((element) => element.scrollWidth <= element.clientWidth + 2), "reporter panel must fit a narrow viewport"); if (process.env.UI_SCREENSHOT_DIR) { await viewerPage.waitForFunction(() => [...document.querySelectorAll("main [style]")].filter((element) => element instanceof HTMLElement && element.style.opacity).every((element) => Number(getComputedStyle(element).opacity) >= 0.99)); await viewerPanel.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, "reporter-settings-mobile.png") }); } await viewerPage.goto(`${origin}/dashboard/flows/${flow.id}`); await viewerPage.getByRole("button", { name: "Export automation", exact: false }).click(); const viewerDialog = viewerPage.getByRole("dialog", { name: "Export automation", exact: true }); await viewerDialog.getByLabel("Framework", { exact: true }).locator('option[value="playwright"]').waitFor({ state: "attached" }); assert.equal(await viewerDialog.getByRole("button", { name: "Generate project preview", exact: true }).isDisabled(), true); assert(await viewerDialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 2), "export dialog must fit a narrow viewport"); if (process.env.UI_SCREENSHOT_DIR) await viewerDialog.screenshot({ path: join(process.env.UI_SCREENSHOT_DIR, "automation-export-mobile.png") });
  await expect(viewerDialog.getByRole("button", { name: "Export compatible steps", exact: true })).toHaveCount(0);
  await expect(viewerDialog.getByRole("checkbox", { name: "Export actions and assertions only", exact: true })).toBeDisabled();

  // No active platform checks means a strict preview should work on the first click.
  const inactive = { retryLimit: 0, requireVisualApproval: false };
  await prisma.qualityPolicy.upsert({
    where: { workspaceId: workspace.id }, create: { workspaceId: workspace.id, ...inactive }, update: inactive,
  });
  await openExport(flow);
  const portable = await generate();
  assert.equal(portable.canExport, true, JSON.stringify(portable.issues));
  assert.notEqual(previews.at(-1).includePlatformPolicies, false);
  await expect(button("Download project ZIP")).toBeEnabled();
  await expect(shortcut).toHaveCount(0);
  await expect(dialog.getByText("Visual approval", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("Retry policy", { exact: true })).toHaveCount(0);
  assert.deepEqual(errors, []); console.log("Reporting/codegen browser regressions passed: editable bound ZIP, Java/Pest targets, unsupported blocking, private XML imports/history/exports, skipped outcomes, duplicate protection, and viewer permissions.");
} finally { await browser?.close(); child.kill("SIGTERM"); const timer = setTimeout(() => child.kill("SIGKILL"), 5000); await exited; clearTimeout(timer); await prisma.$disconnect(); await rm(directory, { recursive: true, force: true }); }
