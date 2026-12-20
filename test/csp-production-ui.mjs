import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

// Run after npm run build. Exercise the shipped HTML and assets with a disposable database.
const directory = await mkdtemp(join(tmpdir(), "testimprint-csp-ui-"));
const database = join(directory, "test.db");
await writeFile(database, "");
const reservation = createServer();
await new Promise(resolveListen => reservation.listen(0, "127.0.0.1", resolveListen));
const origin = `http://127.0.0.1:${reservation.address().port}`;
await new Promise(resolveClose => reservation.close(resolveClose));
const env = {
  ...process.env,
  DATABASE_URL: `file:${database}`,
  AUTH_SECRET: "csp-ui-auth-secret-at-least-32-characters",
  ENVIRONMENT_SECRET_KEY: "csp-ui-environment-secret-at-least-32-characters",
  NODE_ENV: "production",
  PUBLIC_APP_URL: origin,
  PORT: new URL(origin).port,
  REDIS_URL: "",
  RUN_QUEUE_WORKER_DISABLED: "1",
  QUALITY_LAB_WORKER_DISABLED: "1",
  SUITE_SCHEDULER_DISABLED: "1",
  HEALTH_TICK_DISABLED: "1",
  ARTIFACT_RETENTION_DISABLED: "1",
};
const migration = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], {
  env, encoding: "utf8", timeout: 30_000,
});
assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const child = spawn(process.execPath, ["--import", "tsx", "src/server/start.ts"], {
  env, stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
child.stdout.on("data", chunk => { logs += chunk; });
child.stderr.on("data", chunk => { logs += chunk; });
let browser;
try {
  const deadline = Date.now() + 90_000;
  while (true) {
    try { if ((await fetch(origin + "/readyz")).ok) break; } catch { /* Starting. */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error(`CSP server failed: ${logs}`);
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", event => {
      window.__cspViolations.push({ directive: event.effectiveDirective, blocked: event.blockedURI });
    });
  });
  const violations = () => page.evaluate(() => window.__cspViolations);
  const pageErrors = [];
  const localVendorRequests = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("request", request => {
    if (request.url().includes("/vendor/swagger-ui-5.36.0/")) localVendorRequests.push(request.url());
  });

  const signinResponse = await page.goto(origin + "/signin");
  assert.equal(signinResponse?.status(), 200);
  const csp = signinResponse.headers()["content-security-policy"];
  assert(csp.includes("script-src 'self'") && !/script-src[^;]*'unsafe-inline'/.test(csp));
  await page.getByLabel("Work email").waitFor();
  assert.deepEqual(await violations(), [], "The shipped sign-in page must work under CSP.");
  await page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.id = "csp-srcdoc";
    frame.sandbox = "";
    frame.srcdoc = '<p id="csp-frame-content">Passive snapshot</p>';
    document.body.appendChild(frame);
  });
  await page.frameLocator("#csp-srcdoc").locator("#csp-frame-content").waitFor();
  assert.deepEqual(await violations(), [], "A passive srcdoc preview must remain available.");
  await page.evaluate(origin => new Promise(resolveDone => {
    const socket = new WebSocket(origin.replace(/^http/, "ws") + "/api/record-ws");
    socket.onopen = () => { socket.close(); resolveDone(); };
    socket.onerror = () => resolveDone();
    setTimeout(resolveDone, 1000);
  }), origin);
  assert(!((await violations()).some(item => item.directive === "connect-src")),
    "The same-origin recorder WebSocket must be allowed by CSP.");
  await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = "window.__cspInjected = true";
    document.body.appendChild(script);
  });
  await page.waitForFunction(() => window.__cspViolations.some(item => item.directive === "script-src-elem"));
  assert.equal(await page.evaluate(() => window.__cspInjected === true), false, "Inline script must be blocked.");

  const playgroundResponse = await page.goto(origin + "/api-playground.html");
  assert.equal(playgroundResponse?.status(), 200);
  assert.equal(playgroundResponse.headers()["content-security-policy"], csp);
  const html = await playgroundResponse.text();
  assert(!html.includes("unpkg.com") && !html.includes("<script>"), "Playground must not execute CDN or inline JavaScript.");
  await page.locator(".swagger-ui .info .title").waitFor({ timeout: 30_000 });
  assert.equal(localVendorRequests.length, 3, "Swagger UI CSS and two scripts must load from the app origin.");
  assert(localVendorRequests.every(url => new URL(url).origin === origin));
  assert.deepEqual(await violations(), [], "The self-hosted API playground must work under CSP.");

  await page.goto(origin + "/recorder-fixture.html");
  await page.locator('#search-form input[name="q"]').fill("fixture");
  await page.locator('#search-form input[name="q"]').press("Enter");
  await page.getByText("form submitted", { exact: false }).waitFor();
  assert.deepEqual(await violations(), [], "The recorder fixture must work under CSP.");

  await page.goto(origin + "/recorder-sample.html");
  await page.locator("#express-delivery").click();
  await page.locator("#place-order").click();
  await page.locator("#receipt").waitFor({ state: "visible" });
  assert.deepEqual(await violations(), [], "The recorder sample must work under CSP.");
  assert.deepEqual(pageErrors, [], "CSP must not break shipped page scripts.");
  console.log("Production CSP UI passed: sign-in, blocked inline script, pinned local Swagger UI, and recorder pages.");
} finally {
  await browser?.close();
  if (child.exitCode === null) {
    const exited = new Promise(resolveExit => child.once("exit", resolveExit));
    const escalation = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.kill("SIGTERM");
    await exited;
    clearTimeout(escalation);
  }
  await rm(directory, { recursive: true, force: true });
}
