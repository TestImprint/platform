import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, expect } from "playwright/test";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

function fixture(vulnerabilities) {
  const counts = { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 };
  const packages = {};
  for (const [name, severity] of Object.entries(vulnerabilities)) {
    packages[name] = { name, severity, via: ["redacted-private-fixture"] };
    counts[severity]++;
    counts.total++;
  }
  return { auditReportVersion: 2, vulnerabilities: packages, metadata: { vulnerabilities: counts } };
}

await withHostedAuth("production", async ({ prisma }) => {
  const { createApp } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { freezeFlowDefinition } = await import("../src/server/definitions.ts");
  const { createSecurityCollector } = await import("../src/lib/security-policy.ts");
  const output = process.env.UI_SCREENSHOT_DIR;
  const errors = [];
  let server, browser;
  try {
    const owner = await prisma.user.create({ data: {
      name: "Alex Chen", email: "qa@example.test", password: "", workspace: "Atlas", emailVerified: new Date(),
    } });
    const workspace = await prisma.workspace.create({ data: {
      name: "Atlas", slug: "atlas", ownerId: owner.id, members: { create: { userId: owner.id, role: "owner" } },
    } });
    const origin = await new Promise((resolve, reject) => {
      server = serve({ fetch: createApp().fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => resolve("http://127.0.0.1:" + port));
      server.once("error", reject);
    });
    process.env.PUBLIC_APP_URL = origin;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => errors.push(error.message));
    await page.context().addCookies([{ name: "session", value: await createSessionToken(owner.id, workspace.id), url: origin }]);
    const main = page.getByRole("main");
    const button = name => main.getByRole("button", { name, exact: typeof name === "string" });
    async function downloadEvidence(ext) {
      const download = page.waitForEvent("download");
      await button("Export " + ext.toUpperCase()).click();
      return readFile(await (await download).path(), "utf8");
    }
    async function capture(name) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (output) {
        await mkdir(output, { recursive: true });
        await page.screenshot({ path: join(output, "security-" + name + ".png"), animations: "disabled", fullPage: true });
      }
    }
    await page.goto(origin + "/dashboard/security");
    await expect(button("Scans")).toHaveCount(0);
    await expect(main.getByRole("heading", { name: "Bring in your first report" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Security", exact: true }).first()).toBeVisible();
    await capture("empty");
    await button("Policy").click();
    await main.getByRole("group", { name: "Security mode" }).getByText("Report only", { exact: true }).click();
    await button("Save run checks").click();
    await expect(main.getByText("Saved for future runs.")).toBeVisible();
    await main.getByLabel("Fail at severity").selectOption("moderate");
    await button("Save threshold").click();
    await expect(main.getByText("Threshold saved.")).toBeVisible();
    await capture("policy");
    const flow = await prisma.flow.create({ data: {
      workspaceId: workspace.id, userId: owner.id, name: "Recorded checkout", steps: "[]",
    } });
    const frozen = await freezeFlowDefinition(prisma, workspace.id, flow.id, owner.id);
    const collector = createSecurityCollector(JSON.parse(frozen.executionDefinition).qualityPolicy);
    const targetUrl = "https://checkout.example.test/private-fixture";
    // A completed API flow has no document observations for its default CSP check.
    collector.observe("api", targetUrl, {});
    const recorded = await prisma.run.create({ data: {
      ...frozen, workspaceId: workspace.id, userId: owner.id, flowId: flow.id, targetUrl,
      status: "passed", qualityFinalizedAt: new Date(), commitSha: "abcdef0123", metrics: JSON.stringify({ security: collector.report() }),
    } });
    const name = "Checkout dependencies";
    const sample = { "demo-network": "high", "demo-stream": "moderate", "demo-locale": "low" };
    const variants = [
      {}, { "demo-payload": "high" }, { "demo-router": "critical", "demo-loader": "low" },
      { "demo-events": "moderate" }, {}, { "demo-validator": "high" },
      { "demo-error": "high", "demo-date": "low" },
    ];
    for (const [i, extra] of variants.entries()) {
      const result = await page.request.post(origin + "/api/quality/security-reports", {
        data: { format: "npm-audit", name, commitSha: "12cdab1" + i, report: fixture({ ...sample, ...extra }) },
      });
      expect(result.status()).toBe(201);
    }
    await button("Import report").click();
    await expect(main.getByRole("link", { name: /Download source scanner/ }))
      .toHaveAttribute("href", "/testimprint-source-scan.mjs");
    await main.getByLabel("Report format").selectOption("npm-audit");
    await main.getByLabel("Report name").fill(name);
    await main.getByLabel("Commit SHA").fill("cafe0123456789abcdef0123456789abcdef1234");
    await main.getByLabel("Report JSON").fill(JSON.stringify(fixture({
      ...sample, "demo-parser": "critical", "demo-validator": "high",
    })));
    await button("Import report").click();
    await expect(main.getByText("Threshold failed")).toBeVisible();
    await expect(button(/^New 2$/i)).toBeVisible();
    await expect(button(/^Recurring 3$/i)).toBeVisible();
    await expect(button(/^Resolved 2$/i)).toBeVisible();
    await expect(button("Create defect")).toHaveCount(5);
    await capture("findings");
    await button(/^New 2$/i).click();
    await expect(main.getByText("demo-locale")).toHaveCount(0);
    await main.getByLabel("Filter findings").fill("demo-parser");
    await button("Remediation").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("critical severity", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Send to AI for review")).toHaveCount(0);
    await capture("guidance");
    await page.keyboard.press("Escape");
    await button("Create defect").click();
    await dialog.getByLabel("Assignee").selectOption(owner.id);
    await dialog.getByRole("button", { name: "Assign defect" }).click();
    await expect(button(/Open · Alex Chen/)).toBeVisible();
    await button(/Open · Alex Chen/).click();
    await dialog.getByLabel("Defect status").selectOption("in_progress");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(button(/In progress · Alex Chen/)).toBeVisible();
    await button("Evidence").click();
    await expect(main.getByText("Security evidence", { exact: true })).toBeVisible();
    for (const ext of ["json", "csv"]) {
      const raw = await downloadEvidence(ext);
      expect(raw).toContain("demo-parser");
      expect(raw).not.toMatch(/redacted-private-fixture|fingerprint|qa@example/);
      if (ext === "json") expect(JSON.parse(raw).findings).toHaveLength(7);
    }
    await capture("evidence");
    await button("Run checks").click();
    await expect(main.getByText("Recent security checks")).toBeVisible();
    await page.evaluate(id => localStorage.setItem("testimprint:workspace-theme:" + id, "light"), owner.id);
    await page.reload();
    await expect(button(/In progress · Alex Chen/)).toBeVisible();
    await capture("light");
    await page.setViewportSize({ width: 375, height: 812 });
    await capture("mobile");
    await button(/^Resolved 2$/i).click();
    await expect(main.getByText("Baseline only")).toHaveCount(2);
    await expect(button("Create defect")).toHaveCount(0);
    await main.getByLabel("Compare with").selectOption({ label: await main.getByLabel("Compare with").getByRole("option", { name: /^12cdab13/ }).innerText() });
    await expect(button(/^Resolved 1$/i)).toBeVisible();
    await button("Import report").click();
    await capture("import-mobile");
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await page.getByRole("link", { name: /Security defect assigned to you/ }).click();
    await expect(main.locator('li[aria-current="true"]')).toContainText("demo-parser");
    await expect(main.locator('li[aria-current="true"]')).toBeInViewport();

    const form = main.getByRole("form", { name: "New assessment" });
    const reportPicker = main.getByRole("combobox", { name: "Report", exact: true });
    async function assess(title) {
      await form.getByLabel("Assessment name").fill(title);
      const completed = page.waitForResponse(response =>
        response.url() === origin + "/api/quality/security-reports" && response.request().method() === "POST");
      await button("Run assessment").click();
      const response = await completed;
      expect(response.status()).toBe(201);
      const saved = await response.json();
      expect(saved.total).toBe(1);
      await expect(reportPicker).toHaveValue(saved.id);
      await expect(main.getByText("Threshold failed")).toBeVisible();
      await expect(main.getByText("1 failed response", { exact: true })).toBeVisible();
      return { saved, sent: response.request().postDataJSON() };
    }
    async function assessPrivateRequest(request) {
      await button("New assessment").click();
      await expect(button("Run assessment")).toBeDisabled();
      await form.getByLabel("HAR file", { exact: true }).setInputFiles({
        name: "private-checkout.har", mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ log: { version: "1.2", entries: [{
          _resourceType: "fetch", request,
          response: { status: 200, headers: [
            { name: "X-Content-Type-Options", value: "nosniff" }, { name: "Set-Cookie", value: "private-cookie" },
          ], content: { mimeType: "application/json", text: "private-body" } },
        }] } })),
      });
      await expect(form.getByLabel("Assessment profile")).toHaveValue("api");
      await expect(form.getByLabel("Origin")).toHaveValue("https://checkout.example.test");
      if (request.method === "GET") await capture("assessment");
      const har = await assess("Checkout API");
      expect(har.sent.format).toBe("har");
      expect(har.sent.report.scopeVersion).toBe(4);
      expect(har.sent.report.scopeKey).toBeNull();
      expect(har.saved.coverageKey).toBeUndefined();
      expect(JSON.stringify(har.sent)).not.toMatch(/private-|checkout\.example|cookie|headers|content-type-options/i);
      return har;
    }
    await assessPrivateRequest({ method: "GET", url: targetUrl + "?auth=private-value" });
    const har = await assessPrivateRequest({ method: "POST", url: targetUrl, postData: { text: "private-operation" } });
    await expect(main.getByText(/Response check · Strict transport security/)).toBeVisible();
    await button("Remediation").click();
    await expect(dialog.getByText(/Strict-Transport-Security/)).toBeVisible();
    await page.keyboard.press("Escape");
    await button("New assessment").click();
    await button("Test run").click();
    await form.getByRole("combobox", { name: "Test run" }).selectOption(recorded.id);
    await expect(form.getByLabel("Commit SHA")).toHaveCount(0);
    await expect(form.getByText("No pages", { exact: true })).toBeVisible();
    const run = await assess("Checkout recorded");
    expect(run.sent).toEqual({ name: "Checkout recorded", format: "run-checks", report: { runId: recorded.id } });
    expect(run.saved.commitSha).toBe(recorded.commitSha);
    expect(run.saved.assessment.checkedRules).toBe(2);
    await expect(main.getByText(/Response check · Content type protection/)).toBeVisible();
    await reportPicker.selectOption(har.saved.id);
    await expect(main.getByText(/Response check · Strict transport security/)).toBeVisible();
    await capture("assessment-result");
    const nessus = await page.request.post(origin + "/api/quality/security-reports", { data: {
      format: "nessus", name: "Infrastructure", report: `<NessusClientData_v2><Report name="fixture"><ReportHost name="example.test">
        <ReportItem pluginID="101" severity="3"><cve>CVE-2024-1234</cve></ReportItem>
      </ReportHost></Report></NessusClientData_v2>`,
    } });
    expect(nessus.status()).toBe(201);
    const nessusReport = await nessus.json();
    let advisoryRequests = 0;
    await page.route(url => url.pathname === `/api/security-advisories/${nessusReport.id}/0`, route => {
      advisoryRequests++;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        status: "available", source: "NVD CVE API 2.0", fetchedAt: "2026-12-20T12:00:00.000Z",
        cves: ["CVE-2024-1234"], cvesTruncated: false,
        advisories: [{ id: "CVE-2024-1234", status: "found",
          reference: { source: "NVD", url: "https://nvd.nist.gov/vuln/detail/CVE-2024-1234" },
          cvss: { version: "3.1", baseScore: 8.8, baseSeverity: "HIGH", source: "NVD" },
          kev: { status: "listed", dateAdded: "2025-01-01", dueDate: "2025-02-01",
            reference: { source: "CISA KEV", url: "https://www.cisa.gov/known-exploited-vulnerabilities-catalog" } },
        }],
      }) });
    });
    await page.goto(origin + "/dashboard/security?report=" + nessusReport.id);
    await expect(button("Advisories")).toBeVisible();
    expect(advisoryRequests).toBe(0, "Advisories should load only when opened");
    await button("Advisories").click();
    await expect(dialog.getByText(/NVD score: 8.8/)).toBeVisible();
    await expect(dialog.getByText(/CISA KEV: Listed/)).toBeVisible();
    await expect(dialog.getByText(/do not prove that this finding affects the local system/)).toBeVisible();
    await expect(dialog.getByRole("link", { name: "View on NVD" })).toHaveAttribute("href", "https://nvd.nist.gov/vuln/detail/CVE-2024-1234");
    await expect(dialog.getByRole("link", { name: "View KEV source" })).toHaveAttribute("href", "https://www.cisa.gov/known-exploited-vulnerabilities-catalog");
    expect(advisoryRequests).toBe(1);

    // Two locations for the same rule need separate assignment targets even
    // when their labels and severity match. A reordered import retains the link.
    const endpoint = origin + "/api/quality/security-reports";
    async function importLocations(files) {
      const response = await page.request.post(endpoint, { data: {
        format: "sarif", name: "Location references", report: { version: "2.1.0", runs: [{
          tool: { driver: { name: "Fixture" } }, automationDetails: { id: "locations/" },
          results: files.map(uri => ({ ruleId: "A123", level: "error", message: { text: "Demo" },
            locations: [{ physicalLocation: { artifactLocation: { uri } } }] })),
        }] },
      } });
      expect(response.status()).toBe(201);
      const report = await response.json();
      await page.goto(origin + "/dashboard/security?report=" + report.id);
      await expect(reportPicker).toHaveValue(report.id);
      return report.findings;
    }
    const files = ["redacted-one.ts", "redacted-two.ts"];
    const locations = await importLocations(files);
    const ref = locations[1].occurrence;
    expect(ref).toMatch(/^[a-f0-9]{12}$/);
    expect(ref).not.toBe(locations[0].occurrence);
    await main.getByLabel("Filter findings").fill(ref);
    await expect(main.getByText("Ref " + ref + " · Run 1, result 2")).toBeVisible();
    await button("Create defect").click();
    await dialog.getByLabel("Assignee").selectOption(owner.id);
    await dialog.getByRole("button", { name: "Assign defect" }).click();
    await expect(button(/Open · Alex Chen/)).toBeVisible();
    const reordered = await importLocations(files.reverse());
    expect(reordered[0].occurrence).toBe(ref);
    await main.getByLabel("Filter findings").fill(ref);
    await expect(main.getByText("Ref " + ref + " · Run 1, result 1")).toBeVisible();
    await expect(button(/Open · Alex Chen/)).toBeVisible();
    await expect(button("Create defect")).toHaveCount(0);

    // Select the oldest of 20 reports. A new import moves only the baseline
    // outside the recent page. Both export formats must keep the chosen pair.
    const ids = [];
    async function addBuild(n) {
      const response = await page.request.post(endpoint, { data: {
        format: "npm-audit", name: "Build history", commitSha: n.toString(16).padStart(8, "0"),
        report: fixture(n === 1 ? { widget: "high", example: "high" } : { widget: "high" }),
      } });
      expect(response.status()).toBe(201);
      ids[n] = (await response.json()).id;
    }
    for (let n = 1; n <= 20; n++) await addBuild(n);
    await page.clock.install();
    await page.goto(origin + "/dashboard/security");
    const baseline = main.getByLabel("Compare with");
    await expect(reportPicker).toHaveValue(ids[20]);
    await expect(baseline).toHaveValue(ids[19]);
    await baseline.selectOption(ids[1]);
    await expect(button(/^Resolved 1$/i)).toBeVisible();
    const filter = main.getByLabel("Filter findings");
    await filter.fill("widget");
    await button("Create defect").click();
    const assignee = dialog.getByLabel("Assignee");
    await assignee.selectOption(owner.id);
    await addBuild(21);
    const baselineUrl = endpoint + "?report=" + ids[1];
    const release = Promise.withResolvers();
    await page.route(baselineUrl, async route => {
      await release.promise;
      await route.continue();
    });
    try {
      await Promise.all([page.waitForRequest(baselineUrl), page.clock.fastForward(31_000)]);
      await expect(assignee).toHaveValue(owner.id);
    } finally {
      release.resolve();
    }
    await expect(reportPicker.getByRole("option")).toHaveCount(21);
    await expect(assignee).toHaveValue(owner.id);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(filter).toHaveValue("widget");
    await page.unroute(baselineUrl);
    // A full reload has no in-memory selection or cached reports to fall back on.
    await page.reload();
    await expect(reportPicker).toHaveValue(ids[20]);
    await expect(baseline).toHaveValue(ids[1]);
    await expect(button(/^Resolved 1$/i)).toBeVisible();
    await button("Evidence").click();
    const evidence = JSON.parse(await downloadEvidence("json"));
    expect(evidence.report.id).toBe(ids[20]);
    expect(evidence.baseline.id).toBe(ids[1]);
    expect(evidence.findings.map(f => f.change)).toEqual(["recurring", "resolved"]);
    const csv = await downloadEvidence("csv");
    expect(csv).toContain('"Report","' + ids[20] + '"');
    expect(csv).toContain('"Baseline","' + ids[1] + '"');

    // A pending refresh pauses downloads. A failed one must hide cached exports.
    const failLookup = Promise.withResolvers();
    await page.route(baselineUrl, async route => {
      await failLookup.promise;
      await route.fulfill({ status: 404, json: { error: "Unavailable" } });
    });
    try {
      await Promise.all([page.waitForRequest(baselineUrl), page.clock.fastForward(31_000)]);
      await expect(button("Export JSON")).toBeDisabled();
      await expect(button("Export CSV")).toBeDisabled();
    } finally {
      failLookup.resolve();
    }
    await expect(main.getByText(/The selected baseline is unavailable/)).toBeVisible();
    await expect(button(/^Export (CSV|JSON)$/)).toHaveCount(0);
    await button("Findings").click();
    await expect(baseline).toHaveValue("");
    await reportPicker.selectOption(ids[21]);
    await expect(baseline).toHaveValue(ids[20]);
    expect(new URL(page.url()).searchParams.has("baseline")).toBe(false);
    await page.unroute(baselineUrl);

    // Both reports can age out. A bookmarked comparison must keep their order.
    await addBuild(22);
    await page.goto(origin + "/dashboard/security?report=" + ids[2] + "&baseline=" + ids[1]);
    await expect(reportPicker).toHaveValue(ids[2]);
    await expect(baseline).toHaveValue(ids[1]);
    await expect(button(/^Resolved 1$/i)).toBeVisible();
    await page.goto(origin + "/dashboard/security?report=" + ids[1] + "&baseline=" + ids[2]);
    await expect(main.getByText(/The selected baseline is unavailable/)).toBeVisible();
    await button("Reset comparison").click();
    await expect(reportPicker).toHaveValue(ids[1]);
    await expect(main.getByText(/The selected baseline is unavailable/)).toHaveCount(0);
    expect(new URL(page.url()).searchParams.has("baseline")).toBe(false);

    // The latest incomplete report must not hide an older usable baseline or imply a drop in findings.
    const summary = {
      format: "network", name: "Sample service", status: "passed", threshold: "high", blocking: 0,
      counts: { critical: 0, high: 0, moderate: 0, low: 0, info: 0 }, findings: [], total: 0,
      truncated: false, coverageKey: "a".repeat(64), coverageComplete: true, commitSha: null,
    };
    const reports = [
      { id: "latest" },
      { id: "partial", coverageComplete: false },
      { id: "truncated", truncated: true },
      { id: "legacy", coverageKey: undefined },
      { id: "corrupt", total: 1, findings: [{ id: "sample", severity: "low" }] },
      { id: "previous" },
    ].map((r, i) => ({ ...summary, ...r, createdAt: new Date(Date.UTC(2026, 10, 20 - i)).toISOString() }));
    await page.route(url => url.pathname === "/api/quality/security-reports", route =>
      route.fulfill({ status: 200, json: { threshold: "high", reports } }));
    await page.goto(origin + "/dashboard/security");
    await expect(main.getByText("2 comparable reports")).toBeVisible();
    await expect(main.getByLabel("Compare with")).toHaveValue("previous");
    await expect(main.getByLabel("Compare with").getByRole("option")).toHaveCount(1);
    await reportPicker.selectOption("partial");
    await expect(main.getByText("Coverage incomplete", { exact: true })).toBeVisible();
    await expect(main.getByText("0 comparable reports")).toBeVisible();
    await expect(main.getByLabel("Compare with")).toBeDisabled();
    expect(errors).toEqual([]);
    console.log("Security dashboard passed assessments, imports, comparison, controls, assignment, lazy Nessus advisories, downloads and responsive layouts.");
  } catch (error) {
    if (output && browser?.contexts()[0]?.pages()[0]) await browser.contexts()[0].pages()[0].screenshot({ path: join(output, "security-error.png") });
    throw error;
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
});
