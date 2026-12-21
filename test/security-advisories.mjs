import assert from "node:assert/strict";
import { Hono } from "hono";
import { withHostedAuth } from "./fixtures/hosted-auth-fixture.mjs";

await withHostedAuth("test", async ({ prisma }) => {
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { securityAdvisoryRoutes } = await import("../src/server/routes/security-advisories.ts");
  const app = new Hono().route("/api/security-advisories", securityAdvisoryRoutes);
  const owner = await prisma.user.create({ data: {
    email: "advisory-owner@example.test", emailVerified: new Date(), password: "unused", workspace: "Advisory",
  } });
  const outsider = await prisma.user.create({ data: {
    email: "advisory-outsider@example.test", emailVerified: new Date(), password: "unused", workspace: "Other",
  } });
  const owned = await prisma.workspace.create({ data: {
    name: "Advisory", slug: "advisory", ownerId: owner.id,
    members: { create: { userId: owner.id, role: "owner" } },
  } });
  const foreign = await prisma.workspace.create({ data: {
    name: "Other", slug: "other", ownerId: outsider.id,
    members: { create: { userId: outsider.id, role: "owner" } },
  } });
  const ownerToken = await createSessionToken(owner.id, owned.id);
  const foreignToken = await createSessionToken(outsider.id, foreign.id);
  const report = await prisma.labRecord.create({ data: {
    workspaceId: owned.id, kind: "security-report", status: "failed", name: "Nessus fixture",
    data: JSON.stringify({ format: "nessus", findings: [
      { id: "101", severity: "high", cves: ["CVE-2024-1234", "CVE-2025-2222"], cvesTruncated: true },
      { id: "102", severity: "low" },
      { id: "103", severity: "high", cves: ["CVE-2024-3333"] },
      { id: "104", severity: "high", cves: ["CVE-2024-4444"] },
      { id: "105", severity: "high", cves: ["CVE-2024-5555"] },
      { id: "106", severity: "high", cves: ["CVE-2024-6666"] },
    ] }),
  } });
  const nonNessus = await prisma.labRecord.create({ data: {
    workspaceId: owned.id, kind: "security-report", status: "failed", name: "Other source",
    data: JSON.stringify({ format: "sarif", findings: [{ id: "CVE-2024-1234", severity: "high" }] }),
  } });
  const overLimit = await prisma.labRecord.create({ data: {
    workspaceId: owned.id, kind: "security-report", status: "failed", name: "Invalid CVE count",
    data: JSON.stringify({ format: "nessus", findings: [{ id: "107", severity: "high",
      cves: Array.from({ length: 31 }, (_, index) => `CVE-2024-${1000 + index}`) }] }),
  } });
  const originalData = report.data;
  const path = (id, index) => `/api/security-advisories/${id}/${index}`;
  const send = (route, token = ownerToken) => app.request(route, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const calls = [];
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.NVD_API_KEY;
  const realNow = Date.now;
  let responseMode = "valid";
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (responseMode === "unavailable") throw new Error("internal-provider-secret-should-never-appear");
    if (responseMode === "malformed") return Response.json({ unexpected: "raw vendor" });
    if (responseMode === "rate_limited") return new Response("private-provider-message", { status: 429 });
    if (responseMode === "empty") return Response.json({ format: "NVD_CVE", version: "2.0", totalResults: 0, vulnerabilities: [] });
    return Response.json({ format: "NVD_CVE", version: "2.0", totalResults: 1,
      vulnerabilities: [{ cve: {
        id: "CVE-2024-1234", published: "2024-01-02T03:04:05.000", lastModified: "2025-02-03T04:05:06.000",
        vulnStatus: "Analyzed", cisaExploitAdd: "2025-01-07", cisaActionDue: "2025-02-07",
        cisaVulnerabilityName: "raw vendor and version must not be exposed",
        descriptions: [{ lang: "en", value: "private product details" }],
        metrics: { cvssMetricV31: [{ source: "nvd@nist.gov", type: "Primary",
          cvssData: { baseScore: 9.8, baseSeverity: "CRITICAL", vectorString: "hidden vector" } }] },
      } }],
    });
  };
  try {
    process.env.NVD_API_KEY = "test-nvd-secret-key";
    assert.equal((await send(path(report.id, 0), null)).status, 401);
    assert.equal((await send(path(report.id, 0), foreignToken)).status, 404);
    assert.equal((await send(path(nonNessus.id, 0))).status, 400);
    assert.equal((await send(path(overLimit.id, 0))).status, 400);
    assert.equal((await send(path(report.id, -1))).status, 400);
    assert.equal((await send(path(report.id, 99))).status, 404);
    const withoutCves = await (await send(path(report.id, 1))).json();
    assert.equal(withoutCves.status, "no_cves");
    assert.equal(calls.length, 0);

    const first = await send(path(report.id, 0));
    assert.equal(first.status, 200);
    assert.match(first.headers.get("cache-control"), /no-store/);
    const result = await first.json();
    assert.equal(result.status, "available");
    assert.equal(result.source, "NVD CVE API 2.0");
    assert.deepEqual(result.cves, ["CVE-2024-1234", "CVE-2025-2222"]);
    assert.equal(result.cvesTruncated, true);
    assert.equal(result.advisories[0].status, "found");
    assert.equal(result.advisories[0].cvss.baseScore, 9.8);
    assert.equal(result.advisories[0].cvss.source, "NVD");
    assert.equal(result.advisories[0].kev.status, "listed");
    assert.equal(result.advisories[0].kev.dateAdded, "2025-01-07");
    assert.equal(result.advisories[0].lastModified, "2025-02-03T04:05:06.000Z");
    assert.equal(result.advisories[1].status, "not_found");
    assert.equal(result.advisories[0].reference.url, "https://nvd.nist.gov/vuln/detail/CVE-2024-1234");
    assert.equal(calls.length, 1);
    const outbound = new URL(calls[0].url);
    assert.equal(outbound.origin, "https://services.nvd.nist.gov");
    assert.equal(outbound.pathname, "/rest/json/cves/2.0");
    assert.equal(outbound.searchParams.get("cveIds"), "CVE-2024-1234,CVE-2025-2222");
    assert.equal(calls[0].init.redirect, "error");
    assert.equal(calls[0].init.headers.apiKey, "test-nvd-secret-key");
    assert(!JSON.stringify(result).includes("test-nvd-secret-key"));
    assert(!JSON.stringify(result).includes("raw vendor"));
    assert(!JSON.stringify(result).includes("private product details"));
    assert.deepEqual(await (await send(path(report.id, 0))).json(), result);
    assert.equal(calls.length, 1, "repeat lookup must use the bounded cache");

    responseMode = "unavailable";
    const down = await (await send(path(report.id, 2))).json();
    assert.equal(down.status, "unavailable");
    assert.match(down.message, /temporarily unavailable/);
    assert(!JSON.stringify(down).includes("internal-provider-secret"));
    responseMode = "malformed";
    assert.equal((await (await send(path(report.id, 3))).json()).status, "unavailable");
    responseMode = "rate_limited";
    const throttled = await (await send(path(report.id, 4))).json();
    assert.equal(throttled.status, "rate_limited");
    assert.equal(throttled.retryAfterSeconds, undefined, "provider throttle must be distinct from local throttling");

    // All three workspaces have the same public IDs but independent request budgets.
    const third = await prisma.workspace.create({ data: {
      name: "Third", slug: "third", ownerId: owner.id,
      members: { create: { userId: owner.id, role: "owner" } },
    } });
    async function workspaceLookup(workspaceId, token) {
      const row = await prisma.labRecord.create({ data: {
        workspaceId, kind: "security-report", name: "Budget fixture", status: "failed",
        data: JSON.stringify({ format: "nessus", findings: Array.from({ length: 30 }, (_, i) => ({
          id: String(i), severity: "low", cves: ["CVE-2024-" + (9000 + i)],
        })) }),
      } });
      return async index => (await send(path(row.id, index), token)).json();
    }
    const own = await workspaceLookup(owned.id, ownerToken);
    const other = await workspaceLookup(foreign.id, foreignToken);
    const fresh = await workspaceLookup(third.id, await createSessionToken(owner.id, third.id));
    let time = realNow() + 30_000;
    Date.now = () => time;
    delete process.env.NVD_API_KEY;
    responseMode = "empty";
    const beforeLimit = calls.length;
    const pair = await Promise.all([own(0), own(0)]);
    assert(pair.every(result => result.status === "available"));
    assert.equal((await own(1)).status, "available");
    const limited = await own(2);
    assert.equal(limited.status, "rate_limited");
    assert.equal(limited.retryAfterSeconds, 30);
    assert.equal(calls.length, beforeLimit + 2);
    time += 10_000;
    assert.equal((await other(2)).status, "available", "one workspace's throttle must not poison the shared cache");
    assert.equal((await own(2)).status, "available", "a shared cache hit must bypass the limit");
    assert.equal((await other(3)).status, "available");
    assert.equal((await fresh(4)).retryAfterSeconds, 20, "the original global budget still applies");
    assert.equal((await fresh(0)).status, "available", "a shared hit still works under global throttling");
    time += 19_000;
    assert.equal((await fresh(4)).retryAfterSeconds, 1);
    assert.equal((await other(4)).retryAfterSeconds, 11, "wait for both budgets to reopen");
    assert.equal(calls.length, beforeLimit + 4);
    time += 1_000;
    assert.equal((await own(4)).status, "available");
    assert.equal(calls.length, beforeLimit + 5);

    time += 30_000;
    process.env.NVD_API_KEY = "test-nvd-secret-key";
    for (let i = 5; i < 15; i++) assert.equal((await own(i)).status, "available");
    time += 5_000;
    for (let i = 15; i < 25; i++) assert.equal((await own(i)).status, "available");
    assert.equal((await own(25)).retryAfterSeconds, 25);
    assert.equal((await other(25)).status, "available");
    delete process.env.NVD_API_KEY;
    assert.equal((await fresh(26)).retryAfterSeconds, 30, "a lowered limit requires enough calls to expire");
    assert.equal(calls.length, beforeLimit + 26);
    const saved = await prisma.labRecord.findUniqueOrThrow({ where: { id: report.id } });
    assert.equal(saved.data, originalData);
    assert.equal(saved.status, "failed");
    console.log("Security advisory lookup passed: workspace scope, exact CVE batch, NVD projection, CVSS/KEV, cache, limits and unavailable source.");
  } finally {
    Date.now = realNow;
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.NVD_API_KEY;
    else process.env.NVD_API_KEY = originalKey;
  }
});
