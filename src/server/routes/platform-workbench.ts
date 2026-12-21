import { readdir, open } from "node:fs/promises";
import { resolve } from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { readiness } from "../observability";
import { readJsonWithSchema } from "../validation";
import { recoverExpiredRunClaims } from "../run-queue";
import { isRunQueueWorkerEnabled } from "../run-launcher";
import { emitRunCompleted } from "../events/hooks";
import { expireMobileLeases } from "../device-lab";
import { recoverDataStreamJobs } from "../data-streams";
import { redactSnapshotText } from "../../lib/snapshots";

export const platformWorkbenchRoutes = new Hono<AppEnv>();
platformWorkbenchRoutes.use("*", requireAuth);
platformWorkbenchRoutes.use("*", async (c, next) => { c.header("Cache-Control", "private, no-store"); await next(); });
platformWorkbenchRoutes.get("/health", async (c) => {
  const workspaceId = c.get("workspaceId"), now = new Date();
  const [system, runs, connectors, devices, deliveries, latestFailures] = await Promise.all([
    readiness(),
    prisma.run.groupBy({ by: ["status"], where: { workspaceId }, _count: { id: true } }),
    prisma.privateLocation.findMany({ where: { workspaceId }, select: { id: true, name: true, active: true, status: true, lastSeenAt: true }, take: 100 }),
    prisma.mobileDevice.findMany({ where: { workspaceId }, select: { id: true, name: true, enabled: true, status: true }, take: 100 }),
    prisma.integrationOutbox.groupBy({ by: ["status"], where: { workspaceId }, _count: { id: true } }),
    prisma.run.findMany({ where: { workspaceId, status: "error" }, select: { id: true, targetUrl: true, finishedAt: true, flow: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 5 }),
  ]);
  const expiredClaims = await prisma.run.count({ where: { workspaceId, status: "running", workerLeaseExpiresAt: { lte: now } } });
  const stale = connectors.filter((item) => item.active && (!item.lastSeenAt || item.lastSeenAt.getTime() < now.getTime() - 90000));
  const items = [
    { id: "api", name: "API", state: "healthy", message: "Authenticated API request completed.", href: "/docs/operations" },
    { id: "database", name: "Database", state: system.checks.database ? "healthy" : "unavailable", message: system.checks.database ? "Database responds to a live query." : "Database query failed; inspect server configuration and storage.", href: "/docs/operations" },
    { id: "redis", name: "Redis handoffs", state: !system.checks.redis.configured ? "optional" : system.checks.redis.ready ? "healthy" : "unavailable", message: !system.checks.redis.configured ? "Local handoffs are active; Redis is not configured." : system.checks.redis.ready ? "Live Redis ping succeeded." : "Redis is unreachable; inspect connection settings.", href: "/docs/operations" },
    { id: "workers", name: "Execution claims", state: expiredClaims ? "attention" : "healthy", message: expiredClaims ? `${expiredClaims} expired execution claims need reconciliation.` : "No expired execution claims in this workspace.", href: "/dashboard/platform?tab=operations" },
    { id: "connectors", name: "Private connectors", state: stale.length ? "attention" : connectors.some((item) => item.active) ? "healthy" : "optional", message: stale.length ? `${stale.length} active connectors have stale heartbeats.` : connectors.some((item) => item.active) ? "Active connector heartbeats are current." : "No private connectors configured.", href: "/dashboard/locations" },
    { id: "delivery", name: "Integration delivery", state: deliveries.some((item) => ["dead", "dead_letter", "failed"].includes(item.status) && item._count.id) ? "attention" : "healthy", message: "Durable delivery status and replay are available in Operations.", href: "/dashboard/platform?tab=operations" },
  ];
  return c.json({ checkedAt: now, ready: items.every((item) => !["attention", "unavailable"].includes(item.state)), items, runs: Object.fromEntries(runs.map((item) => [item.status, item._count.id])), deliveries: Object.fromEntries(deliveries.map((item) => [item.status, item._count.id])), connectors, devices, latestFailures: latestFailures.map((item) => ({ ...item, targetUrl: redactSnapshotText(item.targetUrl) })), workerEnabled: isRunQueueWorkerEnabled() });
});
platformWorkbenchRoutes.post("/recover", requireWorkspacePermission("operations:manage"), async (c) => {
  const { action } = await readJsonWithSchema(c, z.object({ action: z.enum(["execution-claims", "data-jobs", "device-leases"]) }).strict());
  // Recovery reconciles expired claims; it never enables an unsafe device or approves a failed test.
  if (action === "execution-claims") await recoverExpiredRunClaims(prisma, new Date(), async (id) => { await emitRunCompleted(id); }, c.get("workspaceId"));
  if (action === "data-jobs") await recoverDataStreamJobs(c.get("workspaceId"));
  if (action === "device-leases") await expireMobileLeases(prisma, new Date(), c.get("workspaceId"));
  return c.json({ reconciled: true, action, checkedAt: new Date() });
});
const commands = [
  ["Documentation and user handbook", "/docs"],
  ["Projects", "/dashboard/projects"], ["Dashboard", "/dashboard"], ["Record a browser flow", "/dashboard/cloud-recorder"], ["Flows", "/dashboard/flows"], ["Test cases", "/dashboard/test-cases"], ["Requirements", "/dashboard/requirements"], ["Suites", "/dashboard/suites"], ["Runs", "/dashboard/runs"], ["Quality Center", "/dashboard/quality"], ["Testing Lab", "/dashboard/testing-lab"], ["Device Lab", "/dashboard/device-lab"], ["Platform health", "/dashboard/platform?tab=health"], ["Database assertions and streaming protocols", "/dashboard/platform?tab=data"], ["API fuzzing mutation coverage pairwise localization security upgrade", "/dashboard/platform?tab=quality"], ["Git delivery runners vault backup synthetic monitors", "/dashboard/platform?tab=operations"], ["BrowserStack cloud browsers", "/dashboard/platform?tab=cloud"], ["Pest JUnit reporters", "/dashboard/settings?tab=reporters"],
];
platformWorkbenchRoutes.get("/search", async (c) => {
  const q = (c.req.query("q") || "").trim().slice(0, 120), workspaceId = c.get("workspaceId"), term = q.toLowerCase();
  type Hit = { id: string; kind: string; title: string; detail?: string; href: string };
  const hits: Hit[] = commands.filter(([title]) => !term || title.toLowerCase().includes(term)).map(([title, href]) => ({ id: href, kind: "Navigate", title, href }));
  if (q.length >= 2) {
    const [flows, cases, requirements, runs, suites, devices, records, projects] = await Promise.all([
      prisma.flow.findMany({ where: { workspaceId, name: { contains: q } }, select: { id: true, name: true, source: true, project: { select: { name: true } } }, take: 12 }),
      prisma.testCase.findMany({ where: { workspaceId, OR: [{title:{contains:q}}, {id:q}, {externalId:q}, {externalId: q.replace(/^([A-Za-z0-9_]+)-(\d+)$/, "qase:$1:$2")}] }, select: { id: true, title: true, status: true, project: { select: { name: true } } }, take: 12 }),
      prisma.requirement.findMany({ where: { workspaceId, title: { contains: q } }, select: { id: true, title: true }, take: 8 }),
      prisma.run.findMany({ where: { workspaceId, OR: [{ id: { contains: q } }, { targetUrl: { contains: q } }, { flow: { name: { contains: q } } }] }, select: { id: true, status: true, flow: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 12 }),
      prisma.suite.findMany({ where: { workspaceId, name: { contains: q } }, select: { id: true, name: true, project: { select: { name: true } } }, take: 8 }),
      prisma.mobileDevice.findMany({ where: { workspaceId, name: { contains: q } }, select: { id: true, name: true, platform: true }, take: 8 }),
      prisma.labRecord.findMany({ where: { workspaceId, name: { contains: q }, OR: [{ kind: { startsWith: "data-stream." } }, { kind: { startsWith: "quality-lab" } }, { kind: { startsWith: "browser-cloud." } }, { kind: { startsWith: "platform-ops" } }, { kind: { startsWith: "ops-" } }] }, select: { id: true, kind: true, name: true, status: true }, take: 12 }),
      prisma.project.findMany({ where: { workspaceId, nameKey: { contains: term } }, select: { id: true, name: true }, take: 10 }),
    ]);
    hits.push(...projects.map(row => ({ id: row.id, kind: "Project", title: row.name, href: "/dashboard/flows?project=" + encodeURIComponent(row.id) })));
    hits.push(...flows.map((row) => ({ id: row.id, kind: "Flow", title: row.name, detail: row.source + " · " + (row.project?.name ?? "No project"), href: `/dashboard/flows/${row.id}` })), ...cases.map((row) => ({ id: row.id, kind: "Test case", title: row.title, detail: row.status + " · " + (row.project?.name ?? "No project"), href: `/dashboard/test-cases/${row.id}` })), ...requirements.map((row) => ({ id: row.id, kind: "Requirement", title: row.title, href: "/dashboard/requirements" })), ...runs.map((row) => ({ id: row.id, kind: "Run", title: row.flow.name, detail: `${row.status} · ${row.id}`, href: `/dashboard/runs/${row.id}` })), ...suites.map((row) => ({ id: row.id, kind: "Suite", title: row.name, detail: row.project?.name ?? "No project", href: `/dashboard/suites/${row.id}` })), ...devices.map((row) => ({ id: row.id, kind: "Device", title: row.name, detail: row.platform, href: "/dashboard/device-lab" })), ...records.map((row) => ({ id: row.id, kind: row.kind, title: row.name, detail: row.status, href: `/dashboard/platform?tab=${row.kind.startsWith("data-stream") ? "data" : row.kind.startsWith("quality") ? "quality" : row.kind.startsWith("browser-cloud") ? "cloud" : "operations"}` })));
    const filenames = await readdir(resolve("docs"));
    for (const file of filenames.filter((entry) => entry.endsWith(".md")).slice(0, 100)) { const handle = await open(resolve("docs", file), "r"); try { const buffer = Buffer.alloc(4096); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0); const content = buffer.subarray(0, bytesRead).toString("utf8"), title = content.match(/^#\s+(.+)$/m)?.[1] || file; if (`${title} ${content}`.toLowerCase().includes(term)) hits.push({ id: `doc:${file}`, kind: "Documentation", title, href: `/docs/${file.slice(0, -3)}` }); } finally { await handle.close(); } }
  }
  return c.json({ query: q, items: hits.sort((a, b) => Number(b.title.toLowerCase().startsWith(term)) - Number(a.title.toLowerCase().startsWith(term))).slice(0, 60).map((hit) => ({ ...hit, title: redactSnapshotText(hit.title), ...(hit.detail ? { detail: redactSnapshotText(hit.detail) } : {}) })) });
});
