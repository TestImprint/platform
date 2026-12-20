import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chromium, expect } from "playwright/test";

// All requests use reserved .test destinations. Only the disposable TestImprint
// instance can receive traffic, and no run worker or live provider is started.
const directory = await mkdtemp(join(tmpdir(), "testimprint-collections-"));
const database = join(directory, "collections.db");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, NODE_ENV: "test", CHECKPOINT_DISABLE: "1",
  AUTH_SECRET: "isolated-api-collection-auth-secret-fixture",
  ENVIRONMENT_SECRET_KEY: "isolated-api-collection-environment-fixture",
  RUN_QUEUE_WORKER_DISABLED: "1", SUITE_SCHEDULER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", ARTIFACT_RETENTION_DISABLED: "1",
  SCREENSHOT_DIR: join(directory, "screenshots"), SNAPSHOT_DIR: join(directory, "snapshots"), MOBILE_APP_DIR: join(directory, "apps"),
  REDIS_URL: "", OTEL_EXPORTER_OTLP_ENDPOINT: "", OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "", RESEND_API_KEY: "",
  AI_PROVIDER: "", ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "", OPENROUTER_API_KEY: "", DEEPSEEK_API_KEY: "", AI_API_KEY: "",
});
const output = process.env.UI_SCREENSHOT_DIR;
const example = "https://store.example.test";
const marker = "fixture-must-stay-private";
const postman = {
  info: { name: "Sample requests", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
  item: [
    { name: "Store", item: [{ name: "Orders", item: [
      { name: "List orders", request: { method: "GET", url: example + "/orders",
        header: [{ key: "Authorization", value: "Bearer " + marker }, { key: "Accept", value: "application/json" }] },
        event: [{ listen: "test", script: { type: "text/javascript", exec: ["throw Error('" + marker + "')"] } }] },
      { name: "Create order", request: { method: "POST", url: example + "/orders",
        body: { mode: "raw", raw: '{"sku":"A1"}' } },
        event: [{ listen: "test", script: { type: "text/javascript", exec: ["pm.response.to.have.status(201);"] } }] },
    ] }] },
    { name: "Read status", request: { method: "GET", url: example + "/status" } },
    { name: "Omitted request", request: { method: "GET", url: example + "/unused" } },
  ],
};
const insomnia4 = {
  _type: "export", __export_format: 4,
  resources: [
    { _type: "workspace", _id: "wrk_shop", name: "Shop" },
    { _type: "request_group", _id: "fld_stock", parentId: "wrk_shop", name: "Inventory" },
    { _type: "request", _id: "req_stock", parentId: "fld_stock", name: "Read stock", method: "GET", url: example + "/stock",
      headers: [{ name: "Cookie", value: marker }], preRequestScript: "throw Error('" + marker + "')" },
    { _type: "request", _id: "req_extra", parentId: "fld_stock", name: "Skip stock", method: "GET", url: example + "/skip" },
  ],
};
const insomnia5 = [
  "type: collection.insomnia.rest/5.0", "name: Store",
  "collection:", "  - name: Deliveries", "    children:",
  "      - name: Add parcel", "        method: POST", "        url: '{{ _.base_url }}/parcels'",
  "        body:", "          mimeType: application/json", "          text: '{\"sku\":\"A2\"}'",
  "        authentication:", "          type: bearer", "          token: " + marker,
  "        scripts:", "          afterResponse: 'insomnia.expect(insomnia.response.code).to.eql(202);'",
].join("\n");
let browser, child, childExited, prisma, logs = "";
try {
  if (output) await mkdir(output, { recursive: true });
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { encoding: "utf8" });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { createSessionToken } = await import("../src/server/auth.ts");
  const reservation = createServer();
  await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  child = spawn(process.execPath, ["--import", "tsx", "src/server/start.ts"], {
    env: { ...process.env, PORT: String(port), PUBLIC_APP_URL: origin, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  childExited = new Promise(resolve => child.once("exit", resolve));
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-1800); });
  await expect.poll(async () => {
    if (child.exitCode !== null) throw Error("Collection UI server exited");
    return fetch(origin + "/readyz").then(response => response.ok, () => false);
  }, { timeout: 30_000 }).toBe(true);
  const user = await prisma.user.create({ data: { name: "Tester", email: "qa@example.test", password: "unused", workspace: "QA" } });
  const workspace = await prisma.workspace.create({ data: { name: "QA", slug: "qa", ownerId: user.id } });
  await prisma.workspaceMember.create({ data: { userId: user.id, workspaceId: workspace.id, role: "owner" } });
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([{ name: "session", value: await createSessionToken(user.id, workspace.id), url: origin }]);
  const errors = [];
  await context.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.href.includes(marker) || request.postData()?.includes(marker)) {
      errors.push("A private field left the local preview");
      return route.abort();
    }
    if (url.origin === origin) return route.continue();
    if (url.hostname.endsWith(".test") || url.hostname === "schema.getpostman.com") errors.push("Importer contacted " + url.hostname);
    return route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  const button = name => page.getByRole("button", { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const checkbox = name => page.getByRole("checkbox", { name: "Select " + name, exact: true });
  const importRequests = page.getByText("Import API requests", { exact: true });
  const uploadJson = source => field("API collection JSON file").setInputFiles({
    name: "requests.json", mimeType: "application/json", buffer: Buffer.from(typeof source === "string" ? source : JSON.stringify(source)),
  });
  const capture = async name => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    if (output) await page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
  };

  await page.goto(origin + "/dashboard/flows");
  await button("New API test").click();
  const dialog = page.getByRole("dialog", { name: "New API test" });
  await field("Test name").fill("Store requests");
  await importRequests.click();
  await uploadJson('{"bad":');
  await expect(dialog.getByRole("alert")).toBeVisible();
  await uploadJson(postman);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(button("Create API test")).toBeDisabled();
  await expect(button("Add selected")).toBeDisabled();
  await expect(dialog).not.toContainText(marker);
  await button("Select all").click();
  await expect(dialog).toContainText("4 of 4 selected");
  await button("Clear selection").click();
  await field("Request folder").selectOption("Store / Orders");
  await expect(checkbox("Read status")).toHaveCount(0);
  await button("Select matches").click();
  await expect(dialog).toContainText("2 of 4 selected");
  await button("Clear filters").click();
  await field("Search requests").fill("missing request");
  await expect(dialog).toContainText("No requests match these filters.");
  await expect(button("Select matches")).toBeDisabled();
  await field("Search requests").fill("status");
  await button("Select matches").click();
  await field("Search requests").fill("");
  await expect(checkbox("List orders")).toBeChecked();
  await expect(checkbox("Create order")).toBeChecked();
  await expect(checkbox("Read status")).toBeChecked();
  await expect(checkbox("Omitted request")).not.toBeChecked();
  await expect(dialog).toContainText("3 of 4 selected");
  await capture("postman-preview");
  await page.setViewportSize({ width: 390, height: 844 });
  await field("Search requests").scrollIntoViewIfNeeded();
  await expect.poll(() => dialog.evaluate(node => node.firstElementChild.scrollWidth - node.firstElementChild.clientWidth)).toBeLessThanOrEqual(2);
  await capture("postman-selection-mobile");
  await button("Add selected").click();
  await expect(field("Request URL")).toHaveValue(example + "/orders");
  await field("Imported request").selectOption({ index: 1 });
  await expect(field("Expected status (comma separated)")).toHaveValue("201");
  await expect(field("Request body")).toHaveValue('{"sku":"A1"}');
  await field("Request body").fill('{"sku":"A2"}');
  await field("Imported request").selectOption({ index: 0 });
  assert.equal(await prisma.flow.count(), 0);
  await button("Create API test").click();
  await expect(page).toHaveURL(/\/dashboard\/flows\/[^/]+$/);
  const saved = async () => JSON.parse((await prisma.flow.findFirstOrThrow({
    where: { workspaceId: workspace.id, name: "Store requests" },
  })).steps);
  const steps = await saved();
  assert.deepEqual(steps.map(step => step.api.method), ["GET", "POST", "GET"]);
  assert.equal(steps[0].api.headers.Accept, "application/json");
  assert.equal(steps[1].api.body, '{"sku":"A2"}');
  assert.deepEqual([steps[1].api.assertions.status].flat(), [201]);
  assert.equal(steps[2].api.url, example + "/status");
  assert(!JSON.stringify(steps).includes(marker));

  await page.setViewportSize({ width: 1440, height: 1000 });
  await button("Edit").click();
  await importRequests.click();
  await uploadJson(insomnia4);
  await checkbox("Read stock").check();
  await button("Discard file").click();
  await expect(field("Request URL")).toHaveCount(3);
  await uploadJson(insomnia4);
  await expect(checkbox("Read stock")).not.toBeChecked();
  await checkbox("Read stock").check();
  await button("Add selected").click();
  await expect(page.getByText("Added 1 API request. Review and save the flow.", { exact: true })).toBeVisible();
  await expect(field("Request URL")).toHaveCount(4);
  await field("Imported API base URL").fill(example + "/staging");
  await field("API collection YAML file").setInputFiles({
    name: "parcels.yaml", mimeType: "application/yaml", buffer: Buffer.from(insomnia5),
  });
  await expect(checkbox("Add parcel")).toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  await checkbox("Add parcel").scrollIntoViewIfNeeded();
  await capture("insomnia-selection-mobile");
  await button("Add selected").click();
  await expect(field("Request URL")).toHaveCount(5);
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.deepEqual(await saved(), steps, "Appending requests should only change the draft until Save");
  const updated = page.waitForResponse(response => response.url().includes("/api/flows/") && response.request().method() === "PATCH");
  await button("Save").click();
  assert.equal((await updated).status(), 200);
  await page.reload();
  await button("Edit").click();
  await expect(field("Request URL")).toHaveCount(5);
  const final = await saved();
  assert.deepEqual(final.slice(0, 3), steps);
  assert.deepEqual(final.slice(3).map(step => step.api.url), [example + "/stock", example + "/staging/parcels"]);
  assert.deepEqual([final[4].api.assertions.status].flat(), [202]);
  assert.equal(final[4].api.body, '{"sku":"A2"}');
  assert(!JSON.stringify(final).includes(marker));
  assert.equal(await prisma.run.count(), 0);
  assert.deepEqual(errors, []);
  console.log("API collection UI passed for Postman, Insomnia v4 JSON and v5 YAML, selective imports, error recovery, edits, mobile layout and saved flows.");
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  await browser?.close();
  child?.kill("SIGTERM");
  await childExited;
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
