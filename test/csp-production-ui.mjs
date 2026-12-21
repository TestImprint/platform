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
  SNAPSHOT_DIR: join(directory, "snapshots"),
  ARTIFACT_STORAGE_PROVIDER: "local",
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
let trapServer;
let prisma;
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
      window.__cspViolations.push({
        directive: event.effectiveDirective, blocked: event.blockedURI,
        source: event.sourceFile, line: event.lineNumber,
      });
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
  const servers = page.locator(".swagger-ui .servers select");
  assert.equal(await servers.inputValue(), origin, "Try it out must default to the page origin.");
  assert.equal(await servers.locator("option").count(), 1);
  await page.locator("#operations-tag-Auth").getByRole("button").click();
  const currentUser = page.locator("#operations-Auth-authMe");
  await currentUser.locator(".opblock-summary-control").click();
  await currentUser.getByText("No parameters", { exact: true }).waitFor();
  const [me] = await Promise.all([
    page.waitForResponse(origin + "/api/auth/me"),
    currentUser.getByRole("button", { name: "Execute", exact: true }).click(),
  ]);
  assert.equal(me.status(), 401, "An anonymous request must reach the local session endpoint.");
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

  // Replay an actual rrweb capture through the authenticated production flow UI.
  // Poison the stored snapshot after capture to model an untrusted target page.
  let trapRequests = 0;
  trapServer = createServer((_request, response) => {
    trapRequests++;
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end("unexpected off-origin replay request");
  });
  await new Promise(resolveListen => trapServer.listen(0, "127.0.0.1", resolveListen));
  const trapOrigin = `http://127.0.0.1:${trapServer.address().port}`;
  const { attachRrwebRecorder } = await import("../src/server/rrweb.ts");
  const scratch = await browser.newPage();
  const events = [];
  await attachRrwebRecorder(scratch, event => events.push(event));
  await scratch.goto("data:text/html," + encodeURIComponent(
    '<!doctype html><html><body><main id="replay-fixture"><p id="visible">Replay visible</p></main></body></html>',
  ));
  for (let attempt = 0; attempt < 30 && !events.some(event => event.type === 2); attempt++) {
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  await scratch.close();
  const full = events.find(event => event.type === 2);
  assert(full, "The real rrweb recorder did not produce a full snapshot.");
  const find = (node, tag) => node.tagName === tag ? node
    : node.childNodes?.map(child => find(child, tag)).find(Boolean);
  const body = find(full.data.node, "body");
  assert(body, "Recorded body is missing.");
  let nextId = 1000;
  const element = (tagName, attributes, text) => ({
    type: 2, tagName, attributes,
    childNodes: text ? [{ type: 3, textContent: text, id: nextId++ }] : [], id: nextId++,
  });
  body.childNodes.push(
    element("script", {}, `parent.__rrwebExecuted=true;fetch('${trapOrigin}/script')`),
    element("img", { src: trapOrigin + "/pixel", onerror: "parent.__rrwebExecuted=true" }),
    element("a", { id: "hostile-link", href: "javascript:parent.__rrwebExecuted=true", onclick: "parent.__rrwebExecuted=true" }, "Hostile link"),
    element("iframe", { src: trapOrigin + "/frame", srcdoc: "<script>parent.__rrwebExecuted=true</script>" }),
  );
  Object.assign(process.env, {
    DATABASE_URL: env.DATABASE_URL, AUTH_SECRET: env.AUTH_SECRET,
    ENVIRONMENT_SECRET_KEY: env.ENVIRONMENT_SECRET_KEY,
    SNAPSHOT_DIR: env.SNAPSHOT_DIR, ARTIFACT_STORAGE_PROVIDER: "local", NODE_ENV: "test",
  });
  ({ prisma } = await import("../src/server/db.ts"));
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { writeSnapshot } = await import("../src/server/snapshot-storage.ts");
  const owner = await prisma.user.create({ data: {
    email: "csp-replay@example.test", password: "unused", workspace: "Replay",
  } });
  const workspace = await prisma.workspace.create({ data: {
    name: "CSP Replay", slug: "csp-replay", ownerId: owner.id,
  } });
  await prisma.workspaceMember.create({ data: {
    workspaceId: workspace.id, userId: owner.id, role: "owner",
  } });
  const step = { id: "replay-step", action: "click", selector: "#visible", tag_name: "p",
    timestamp: Date.now(), url: "https://staging.example.test/replay", source: "manual" };
  const flow = await prisma.flow.create({ data: {
    workspaceId: workspace.id, userId: owner.id, name: "Passive replay CSP check",
    steps: JSON.stringify([step]), stepCount: 1,
  } });
  const stored = await writeSnapshot(workspace.id, flow.id, JSON.stringify(events));
  await prisma.flowSnapshot.create({ data: {
    flowId: flow.id, blobPath: stored.blobPath, byteSize: stored.byteSize,
    durationMs: 0, viewportWidth: 1280, viewportHeight: 720,
    stepCheckpoints: JSON.stringify([{ stepId: step.id, stepIndex: 0, eventOffset: 1 }]),
  } });
  const token = await createSessionToken(owner.id, workspace.id);
  await page.context().addCookies([{ name: "session", value: token, url: origin }]);
  await page.goto(origin + "/dashboard/flows/" + flow.id);
  const flowPageViolations = await violations();
  assert.deepEqual(flowPageViolations, [], "The flow page must not probe blocked eval under CSP.");
  await page.locator(".ed-tabs").getByRole("button", { name: "Replay", exact: true }).click();
  const replayFrame = page.frameLocator(".testimprint-rrweb-player iframe");
  await replayFrame.locator("#visible").waitFor({ state: "visible" });
  assert.equal(await replayFrame.locator("#visible").textContent(), "Replay visible");
  const hostileLink = replayFrame.locator("#hostile-link");
  await hostileLink.waitFor({ state: "attached" });
  const readReplayViolations = async () => [
    ...(await violations()),
    ...(await replayFrame.locator("body").evaluate(() => window.__cspViolations || [])),
  ];
  assert.deepEqual(await readReplayViolations(), flowPageViolations,
    "Replay rendering must not introduce CSP violations.");
  await hostileLink.evaluate(link => link.click());
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__rrwebExecuted === true), false,
    "Recorded scripts and event handlers must not execute in the application.");
  assert.equal(await replayFrame.locator("body").evaluate(() => window.__rrwebExecuted === true), false,
    "Recorded frame scripts must not execute inside the replay document.");
  assert.equal(trapRequests, 0, "Replay must not request an off-origin asset or frame.");
  const replayViolations = await readReplayViolations();
  assert.deepEqual(replayViolations, flowPageViolations,
    "A hostile replay link must not introduce CSP violations or execute JavaScript.");
  console.log("Replay CSP violations:", JSON.stringify(replayViolations));
  assert.deepEqual(pageErrors, [], "CSP must not break shipped page scripts.");
  console.log("Production CSP UI passed: sign-in, blocked inline script, pinned local Swagger UI, recorder pages, and passive rrweb replay.");
} finally {
  await browser?.close();
  trapServer?.closeAllConnections();
  if (trapServer) await new Promise(resolveClose => trapServer.close(resolveClose));
  await prisma?.$disconnect();
  if (child.exitCode === null) {
    const exited = new Promise(resolveExit => child.once("exit", resolveExit));
    const escalation = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.kill("SIGTERM");
    await exited;
    clearTimeout(escalation);
  }
  await rm(directory, { recursive: true, force: true });
}
