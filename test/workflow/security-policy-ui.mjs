import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect } from "playwright/test";
import { createSecurityCollector } from "../../src/lib/security-policy.ts";
import { observeSecurityDocuments } from "../../src/lib/runner/security-documents.ts";

// Use the same disposable server and database as workflow-ui.mjs.
export async function checkSecurityPolicy({ browser, origin, prisma, createSessionToken, output, errors }) {
  const { freezeFlowDefinition } = await import("../../src/server/definitions.ts");
  const owner = await prisma.user.create({ data: { email: "gates@policy.test", password: "", workspace: "Gates" } });
  const workspace = await prisma.workspace.create({
    data: { name: "Gates", slug: "quality-gates", ownerId: owner.id, members: { create: { userId: owner.id, role: "owner" } } },
  });
  const workspaceId = workspace.id;
  const flow = await prisma.flow.create({ data: {
    userId: owner.id, workspaceId, source: "web", name: "Welcome page contract", steps: "[]",
  } });

  const requests = [];
  const fixture = createServer((req, res) => {
    requests.push(req.url);
    if (req.url === "/start") {
      res.writeHead(302, { Location: "/welcome" });
      res.end();
    } else if (req.url === "/welcome") {
      res.writeHead(200, {
        "Content-Type": "text/html", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "frame-src 'self'", "Set-Cookie": "fixture=private-marker",
      });
      res.end('<!doctype html><link rel="icon" href="data:,"><h1>Welcome</h1><iframe src="/child"></iframe>');
    } else {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<p>Embedded</p>");
    }
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const visitor = await browser.newContext();
  try {
    await context.addCookies([{ name: "session", value: await createSessionToken(owner.id, workspaceId), url: origin }]);
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/dashboard/platform?tab=quality");
    await page.getByRole("tab", { name: /^Security/ }).click();
    const reports = page.getByRole("region", { name: "Vulnerability reports" });
    const threshold = reports.getByRole("combobox", { name: "Fail at severity" });
    await expect(threshold).toHaveValue("high");
    await threshold.selectOption("moderate");
    const savedThreshold = page.waitForResponse(response =>
      response.url() === origin + "/api/quality/policy" && response.request().method() === "PUT");
    await reports.getByRole("button", { name: "Save threshold" }).click();
    expect((await savedThreshold).status()).toBe(200);
    await reports.getByRole("combobox", { name: "Report format" }).selectOption("npm-audit");
    await reports.getByRole("textbox", { name: "Report name" }).fill("Build evidence");
    await reports.getByRole("textbox", { name: "Commit SHA" }).fill("abc0123");
    await reports.getByLabel("Report file").setInputFiles({
      name: "evidence.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({
        auditReportVersion: 2,
        vulnerabilities: { "demo-lib": { name: "demo-lib", severity: "moderate", via: [] } },
        metadata: { vulnerabilities: { critical: 0, high: 0, moderate: 1, low: 0, info: 0, total: 1 } },
      })),
    });
    await expect(reports.getByRole("textbox", { name: "Report JSON" })).toHaveValue("");
    await reports.getByRole("button", { name: "Import report" }).click();
    await expect(reports.getByText("Build evidence", { exact: true })).toBeVisible();
    await expect(reports).toContainText("Failed");
    if (output) await reports.screenshot({ path: join(output, "security-reports.png"), animations: "disabled" });
    await page.getByRole("link", { name: "Security policy" }).click();
    const policy = page.getByRole("region", { name: "Security policy" });
    const radio = name => policy.getByRole("radio", { name });
    await expect(radio("Off")).toBeChecked();
    await policy.getByText("Report only", { exact: true }).click();
    await expect(radio("Report only")).toBeChecked();
    await policy.getByText("Enforce", { exact: true }).click();
    await expect(radio("Enforce")).toBeChecked();
    await expect(policy.getByRole("checkbox", { checked: true })).toHaveCount(3);
    await page.getByRole("button", { name: "Publish policy" }).click();
    await expect(page.getByText("Policy saved", { exact: true })).toBeVisible();

    const frozen = await freezeFlowDefinition(prisma, workspaceId, flow.id, owner.id);
    const saved = JSON.parse(frozen.executionDefinition).qualityPolicy;
    assert.equal(saved.securityMode, "enforce");
    assert.equal(saved.vulnerabilityThreshold, "moderate");
    const collector = createSecurityCollector(saved);
    await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
    const targetUrl = "http://127.0.0.1:" + fixture.address().port + "/start";
    const stop = observeSecurityDocuments(visitor, collector);
    const sample = await visitor.newPage();
    await sample.goto(targetUrl);
    await expect(sample.getByRole("heading", { name: "Welcome" })).toBeVisible();
    await stop();
    assert.deepEqual(requests, ["/start", "/welcome", "/child"]);
    const security = collector.report();
    assert.equal(security.documents, 1, "ignore redirects and iframe responses");
    assert.equal(security.apiResponses, 0);
    assert.equal(security.status, "failed");
    assert.equal(security.checks.find(check => check.id === "https").failed, 1);
    assert.equal(security.checks.find(check => check.id === "csp").passed, 1);
    assert.doesNotMatch(JSON.stringify(security), /127\.0\.0\.1|private-marker|frame-src|welcome/);
    const run = await prisma.run.create({ data: {
      ...frozen, workspaceId, userId: owner.id, flowId: flow.id, targetUrl, status: "passed",
      metrics: JSON.stringify({ security }), qualityFinalizedAt: new Date(), finishedAt: new Date(),
    } });
    await page.reload();
    await expect(radio("Enforce")).toBeChecked();
    if (output) await policy.screenshot({ path: join(output, "security-policy.png"), animations: "disabled" });
    const history = page.getByRole("region", { name: "Recent security checks" });
    await history.getByRole("link", { name: /Welcome page contract/ }).click();
    await expect(page).toHaveURL(origin + "/dashboard/runs/" + run.id);
    const evidence = page.getByRole("region", { name: "Security checks" });
    await expect(evidence).toContainText(/failed/i);
    await expect(evidence).toContainText(/enforced/i);
    await expect(evidence).toContainText(/https/i);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(evidence).toBeVisible();
    expect(await evidence.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    if (output) await evidence.screenshot({ path: join(output, "security-checks-mobile.png"), animations: "disabled" });
    console.log("Security policy UI passed for publishing, main-document capture, recent results and mobile evidence.");
  } finally {
    await visitor.close();
    await context.close();
    if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
  }
}
