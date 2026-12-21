import { createHmac } from "node:crypto";
import { getAuthSecret } from "../config";
import { projectFilter, projectRuns, runProjectSql } from "../projects";
import { normalizeExecutionParameters } from "../../lib/product-namespace";
import { Prisma } from "@prisma/client";
import { Hono } from "hono";
import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import { createLabRecord } from "../lab-records";
import {
  isSecurityCheck, readSecurityReport, resolveSecurityChecks, securityForPolicy, SECURITY_CHECKS, SECURITY_MODES,
  HAR_SCOPE_VERSION, RESPONSE_SCOPE_VERSION, VULNERABILITY_THRESHOLDS, type SecurityCheck, type VulnerabilityThreshold,
} from "../../lib/security-policy";
import { parseSecurityReport, type SecurityReportSummary } from "../../lib/security-reports";
import { SARIF_PARSER_VERSION, SARIF_SCOPE_VERSION } from "../../lib/security-formats";
import { summarizeAssessment } from "../../lib/security-assessment-report";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import {
  compareRuns,
  getQualityPolicy,
  safeJson,
} from "../quality-intelligence";
import { readJsonWithSchema } from "../validation";
import { clusterUpdateSchema, sameRunTarget, updateFailureCluster } from "../failure-inbox";
import { launchRunWorker } from "../run-launcher";
import { emitRunCompleted } from "../events/hooks";
import { getQualityVerdict } from "../quality-verdict";
import { freezeFlowDefinition, freezeRunEnvironment } from "../definitions";
import { networkScanSchema } from "../../lib/quality-lab/types";
import { targetRevision } from "../security-target-approval";
import { cancelSecurityScan, createSecurityScan, getSecurityScan, listSecurityScans, securityScanCapabilities } from "../security-scans";

export const qualityRoutes = new Hono<AppEnv>();

const policySchema = z
  .object({
    retryLimit: z.number().int().min(0).max(5).optional(),
    retryOnlyFlaky: z.boolean().optional(),
    flakeThreshold: z.number().min(0).max(1).optional(),
    autoQuarantine: z.boolean().optional(),
    visualThreshold: z.number().min(0).max(1).optional(),
    requireVisualApproval: z.boolean().optional(),
    accessibilityEnabled: z.boolean().optional(),
    accessibilityStandard: z.enum(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).optional(),
    performanceEnabled: z.boolean().optional(),
    securityMode: z.enum(SECURITY_MODES).optional(),
    securityChecks: z.array(z.custom<SecurityCheck>(isSecurityCheck, "Unknown security check."))
      .min(1).max(SECURITY_CHECKS.length)
      .refine(checks => new Set(checks).size === checks.length, "Select each check only once.").optional(),
    vulnerabilityThreshold: z.enum(VULNERABILITY_THRESHOLDS).optional(),
    performanceBudgets: z
      .object({
        lcp: z.number().positive().optional(),
        cls: z.number().nonnegative().optional(),
        ttfb: z.number().positive().optional(),
        loadTime: z.number().positive().optional(),
        totalBytes: z.number().int().positive().optional(),
      })
      .optional(),
    retentionDays: z.number().int().min(7).max(3650).optional(),
  })
  .strict();

function publicPolicy(policy: Awaited<ReturnType<typeof getQualityPolicy>>) {
  return {
    ...policy,
    performanceBudgets: safeJson(policy.performanceBudgets, {}),
    securityChecks: resolveSecurityChecks(policy.securityChecks),
  };
}

qualityRoutes.get("/overview", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const scopes = c.get("apiKeyScopes");
  const canAudit = c.get("workspacePermissions").includes("workspace:manage")
    && (scopes.includes("*") || scopes.includes("admin"));
  const [runs, pendingVisual, clusters, flakyCases, recentAudits, agents, policy] =
    await Promise.all([
      prisma.run.findMany({
        where: { workspaceId, createdAt: { gte: since } },
        select: {
          status: true,
          duration: true,
          quarantined: true,
          metrics: true,
          accessibility: true,
        },
      }),
      prisma.run.count({ where: { workspaceId, visualReviewStatus: "pending" } }),
      prisma.failureCluster.findMany({
        where: { workspaceId, status: { in: ["open", "acknowledged"] } },
        orderBy: { lastSeenAt: "desc" },
        take: 8,
        include: {
          runs: {
            orderBy: { createdAt: "desc" },
            take: 3,
            select: { id: true, status: true, createdAt: true },
          },
        },
      }),
      prisma.testCase.count({ where: { workspaceId, isFlaky: true, status: "active" } }),
      canAudit ? prisma.auditEvent.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" },
        take: 8,
      }) : [],
      prisma.privateLocation.findMany({
        where: { workspaceId, active: true },
        select: {
          id: true,
          name: true,
          status: true,
          lastSeenAt: true,
          capabilities: true,
          version: true,
          maxConcurrency: true,
          currentJobs: true,
        },
      }),
      getQualityPolicy(workspaceId),
    ]);

  const passed = runs.filter((run) => run.status === "passed").length;
  const failed = runs.filter((run) => ["failed", "error"].includes(run.status)).length;
  const durations = runs.flatMap((run) => (run.duration === null ? [] : [run.duration]));
  const accessibilityViolations = runs.reduce((total, run) => {
    const report = safeJson<{ violationCount?: number }>(run.accessibility, {});
    return total + (report.violationCount ?? 0);
  }, 0);
  const budgetFailures = runs.filter((run) => {
    const metrics = safeJson<{ budgetPassed?: boolean }>(run.metrics, {});
    return metrics.budgetPassed === false;
  }).length;

  return c.json({
    periodDays: 30,
    scorecard: {
      totalRuns: runs.length,
      passed,
      failed,
      passRate: runs.length ? passed / runs.length : 0,
      averageDuration: durations.length
        ? Math.round(durations.reduce((sum, duration) => sum + duration, 0) / durations.length)
        : 0,
      pendingVisual,
      flakyCases,
      quarantinedRuns: runs.filter((run) => run.quarantined).length,
      accessibilityViolations,
      budgetFailures,
    },
    clusters,
    recentAudits: recentAudits.map((event) => ({
      ...event,
      metadata: safeJson(event.metadata, {}),
    })),
    agents: agents.map((agent) => ({
      ...agent,
      capabilities: safeJson(agent.capabilities, []),
    })),
    policy: publicPolicy(policy),
  });
});

qualityRoutes.get("/policy", requireAuth, async (c) => {
  const policy = await getQualityPolicy(c.get("workspaceId"));
  return c.json(publicPolicy(policy));
});

qualityRoutes.get("/security-runs", requireAuth, async c => {
  const rows = await prisma.run.findMany({
    where: {
      workspaceId: c.get("workspaceId"), qualityFinalizedAt: { not: null },
      metrics: { contains: '"security":{' },
    },
    select: { id: true, createdAt: true, metrics: true, status: true, targetUrl: true,
      importedReportId: true, externalTestId: true, mobileTarget: true, executionDefinition: true,
      flow: { select: { name: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 10,
  });
  return c.json({ runs: rows.flatMap(row => {
    const security = readSecurityReport(safeJson<{ security?: unknown }>(row.metrics, {})?.security);
    const definition = safeJson<{
      qualityPolicy?: { securityMode?: string; securityChecks?: string };
      flow?: { definitionHash?: string };
    } | null>(
      row.executionDefinition, {},
    );
    const verified = definition?.qualityPolicy && securityForPolicy(definition.qualityPolicy, security);
    const eligible = row.status === "passed" && !row.importedReportId && !row.externalTestId &&
      !row.mobileTarget && /^https?:\/\//i.test(row.targetUrl) && URL.canParse(row.targetUrl) &&
      /^[a-f0-9]{64}$/.test(definition?.flow?.definitionHash ?? "") && verified &&
      verified.status !== "unavailable" && verified.checks.every(check => !check.unavailable) &&
      verified.checks.some(check => check.passed + check.failed > 0);
    return security ? [{ id: row.id, createdAt: row.createdAt, flowName: row.flow.name, security, eligible: !!eligible }] : [];
  }) });
});

qualityRoutes.get("/security-scans/capabilities", requireAuth, c => {
  c.header("Cache-Control", "private, no-store");
  return c.json(securityScanCapabilities(c.get("workspaceId")));
});

qualityRoutes.get("/security-scans", requireAuth, async c => {
  c.header("Cache-Control", "private, no-store");
  return c.json(await listSecurityScans(c.get("workspaceId")));
});

qualityRoutes.get("/security-scans/:id", requireAuth, async c => {
  c.header("Cache-Control", "private, no-store");
  return c.json(await getSecurityScan(c.get("workspaceId"), c.req.param("id")));
});

qualityRoutes.post("/security-scans", requireAuth, requireWorkspacePermission("runs:execute"), async c => {
  if (!c.get("workspacePermissions").includes("quality:manage")) {
    return c.json({ error: "Network scans require quality:manage permission." }, 403);
  }
  const input = await readJsonWithSchema(c, networkScanSchema.extend({ targetConfigHash: targetRevision }));
  c.header("Cache-Control", "private, no-store");
  return c.json(await createSecurityScan(c.get("workspaceId"), c.get("userId"), input.targetId, input.targetConfigHash), 201);
});

qualityRoutes.post("/security-scans/:id/cancel", requireAuth,
  requireWorkspacePermission("runs:execute", "quality:manage"), async c => {
    const input = await readJsonWithSchema(c, z.object({ version: z.number().int().positive() }).strict());
    c.header("Cache-Control", "private, no-store");
    return c.json(await cancelSecurityScan(c.get("workspaceId"), c.get("userId"), c.req.param("id"), input.version));
  });

const reportKind = "security-report";
const reportMetadata = z.object({
  name: z.string().trim().min(1).max(100),
  commitSha: z.string().regex(/^[a-f0-9]{7,64}$/i).optional(),
}).strict();
const reportInput = z.discriminatedUnion("format", [
  reportMetadata.extend({ format: z.enum(["npm-audit", "sarif"]), report: z.record(z.string(), z.unknown()) }),
  reportMetadata.extend({ format: z.literal("nessus"), report: z.string().min(1) }),
  reportMetadata.extend({ format: z.literal("har"), report: z.object({
    profile: z.enum(["web", "api", "sensitive"]),
    scopeKey: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    scopeVersion: z.union([z.literal(2), z.literal(3), z.literal(HAR_SCOPE_VERSION)]).optional(),
    documents: z.number().int().min(0).max(20_000),
    apiResponses: z.number().int().min(0).max(20_000),
    checks: z.array(z.object({
      id: z.custom<SecurityCheck>(isSecurityCheck, "Unknown security check."),
      passed: z.number().int().min(0).max(20_000),
      failed: z.number().int().min(0).max(20_000),
      unavailable: z.number().int().min(0).max(20_000),
    }).strict()).min(1).max(SECURITY_CHECKS.length),
  }).strict() }),
  reportMetadata.extend({ format: z.literal("run-checks"), report: z.object({
    runId: z.string().min(1).max(160),
  }).strict() }),
]);

async function thresholdFor(workspaceId: string): Promise<VulnerabilityThreshold> {
  const policy = await getQualityPolicy(workspaceId);
  return VULNERABILITY_THRESHOLDS.find(value => value === policy.vulnerabilityThreshold) ?? "high";
}

qualityRoutes.get("/security-reports", requireAuth, async c => {
  const workspaceId = c.get("workspaceId");
  const pinned = c.req.query("report");
  if (pinned !== undefined && !/^[\w-]{1,160}$/.test(pinned)) return c.json({ error: "Invalid report." }, 400);
  const [threshold, rows] = await Promise.all([
    thresholdFor(workspaceId),
    prisma.labRecord.findMany({
      where: { workspaceId, kind: reportKind }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 20,
      select: { id: true, name: true, status: true, createdAt: true, data: true },
    }),
  ]);
  // A release can pin evidence older than the latest 20 imports. Never substitute
  // the newest report when a bookmarked ID is stale or from another workspace.
  if (pinned && !rows.some(r => r.id === pinned)) {
    const row = await prisma.labRecord.findFirst({
      where: { workspaceId, kind: reportKind, id: pinned },
      select: { id: true, name: true, status: true, createdAt: true, data: true },
    });
    if (!row) return c.json({ error: "Report unavailable in this workspace." }, 404);
    rows.push(row);
  }
  c.header("Cache-Control", "private, no-store");
  return c.json({ threshold, reports: rows.map(({ data, ...row }) => {
    const summary = JSON.parse(data) as SecurityReportSummary;
    if ((summary.format === "run-checks" && summary.runScopeVersion !== RESPONSE_SCOPE_VERSION) ||
        (summary.format === "har" && summary.harScopeVersion !== HAR_SCOPE_VERSION) ||
        (summary.format === "sarif" && (summary.sarifParserVersion !== SARIF_PARSER_VERSION || summary.sarifScopeVersion !== SARIF_SCOPE_VERSION))) {
      delete summary.coverageKey;
    }
    return { ...summary, ...row };
  }) });
});

qualityRoutes.post("/security-reports", requireAuth, requireWorkspacePermission("runs:execute"), async c => {
  const workspaceId = c.get("workspaceId");
  const input = await readJsonWithSchema(c, reportInput);
  if (input.format === "run-checks" && input.commitSha !== undefined) {
    throw new HTTPException(400, { message: "Omit commitSha for run-checks. The commit comes from the recorded run." });
  }
  // Keep database errors out of the parser's invalid-input response.
  const run = input.format === "run-checks" ? await prisma.run.findFirst({
    where: { id: input.report.runId, workspaceId, qualityFinalizedAt: { not: null }, status: "passed",
      importedReportId: null, externalTestId: null, mobileTarget: null },
    select: { flowId: true, targetUrl: true, metrics: true, executionDefinition: true, commitSha: true },
  }) : null;
  // Raw package, driver and host names stay in memory only. Key rotation
  // starts a new comparison series.
  const key = createHmac("sha256", getAuthSecret()).update("security-reports/v1/" + workspaceId).digest();
  const identify = (...parts: string[]) => createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
  let summary: SecurityReportSummary;
  let commitSha = input.commitSha?.toLowerCase() ?? null;
  try {
    if (input.format === "har") {
      const { profile, scopeKey, scopeVersion, ...checks } = input.report;
      summary = summarizeAssessment("har", { ...checks, mode: "report" }, profile,
        scopeVersion === HAR_SCOPE_VERSION ? scopeKey : null, identify);
    } else if (input.format === "run-checks") {
      if (!run) throw new Error("Completed run unavailable.");
      const definition = safeJson<{
        qualityPolicy?: { securityMode?: string; securityChecks?: string };
        flow?: { definitionHash?: string };
      } | null>(
        run.executionDefinition, {},
      );
      const security = definition?.qualityPolicy &&
        securityForPolicy(definition.qualityPolicy, safeJson<{ security?: unknown }>(run.metrics, {})?.security);
      const flowHash = definition?.flow?.definitionHash;
      if (!security || !flowHash || !/^[a-f0-9]{64}$/.test(flowHash)) {
        throw new Error("Run has no recorded security checks or scope.");
      }
      if (!/^https?:\/\//i.test(run.targetUrl)) throw new Error("Run has no HTTP target.");
      const target = new URL(run.targetUrl);
      const scopeKey = target.search ? null : identify("run-scope-v2", run.flowId, flowHash,
        target.origin, target.pathname);
      summary = summarizeAssessment("run-checks", security, "run", scopeKey, identify);
      commitSha = run.commitSha?.toLowerCase() ?? null;
    } else {
      summary = parseSecurityReport(input.format, input.report, identify);
    }
  } catch {
    const message = input.format === "nessus"
      ? "Expected a Nessus v2 XML report with at least one item per host, up to 20,000 items and 4 MiB."
      : input.format === "har" ? "Expected complete browser-reviewed response checks for one assessment profile."
      : input.format === "run-checks" ? "Expected a completed workspace run with full recorded response checks."
      : "Expected a complete npm audit v2 or SARIF 2.1.0 report up to 4 MiB.";
    throw new HTTPException(400, { message });
  }
  // Evaluate the exact submission. A later report or policy change cannot
  // overwrite its gate. Never persist the uploaded document or tool messages.
  const threshold = await thresholdFor(workspaceId);
  const blocking = VULNERABILITY_THRESHOLDS.slice(1, VULNERABILITY_THRESHOLDS.indexOf(threshold) + 1)
    .reduce((n, level) => level === "report" ? n : n + summary.counts[level], 0);
  const status = threshold === "report" ? "reported" : blocking ? "failed" : "passed";
  const data = { ...summary, commitSha, threshold, blocking };
  const row = await createLabRecord({
    workspaceId, kind: reportKind, name: input.name, status, data, createdById: c.get("userId"),
  });
  c.header("Cache-Control", "private, no-store");
  return c.json({ ...data, id: row.id, name: row.name, status, createdAt: row.createdAt }, 201);
});

// Cloud can manage just these settings without enabling the general quality editor.
const securityPolicySchema = policySchema.pick({
  securityMode: true, securityChecks: true, vulnerabilityThreshold: true,
}).strict().refine(body => Object.keys(body).length > 0, "Select a security setting.");

qualityRoutes.put("/security-policy", requireAuth, requireWorkspacePermission("quality:manage"), async c => {
  const workspaceId = c.get("workspaceId");
  const { securityChecks, ...body } = await readJsonWithSchema(c, securityPolicySchema);
  const patch = { ...body, ...(securityChecks && { securityChecks: JSON.stringify(securityChecks) }) };
  const policy = await prisma.qualityPolicy.upsert({ where: { workspaceId }, update: patch, create: { workspaceId, ...patch } });
  return c.json(publicPolicy(policy));
});

qualityRoutes.put(
  "/policy",
  requireAuth,
  requireWorkspacePermission("quality:manage"),
  async (c) => {
    const workspaceId = c.get("workspaceId");
    const body = await readJsonWithSchema(c, policySchema);
    const { performanceBudgets, securityChecks, ...fields } = body;
    const patch = {
      ...fields,
      ...(performanceBudgets ? { performanceBudgets: JSON.stringify(performanceBudgets) } : {}),
      ...(securityChecks ? { securityChecks: JSON.stringify(securityChecks) } : {}),
    };
    const policy = await prisma.qualityPolicy.upsert({
      where: { workspaceId },
      update: patch,
      create: { workspaceId, ...patch },
    });
    return c.json(publicPolicy(policy));
  },
);

qualityRoutes.get("/clusters", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const { cursor, status, priority, mine, unassigned, search, counts } = c.req.query();
  const limit = Math.min(Math.max(Math.trunc(Number(c.req.query("limit")) || 25), 1), 100);
  if (mine === "true" && unassigned === "true") {
    return c.json({ error: "Choose either assigned to me or unassigned." }, 400);
  }
  if (priority && !["critical", "high", "medium", "low"].includes(priority)) {
    return c.json({ error: "Invalid failure priority." }, 400);
  }

  const filters = [Prisma.sql`workspaceId = ${workspaceId}`];
  const projectId = await projectFilter(c);
  const project = runProjectSql(projectId);
  if (projectId !== undefined) filters.push(Prisma.sql`id IN (
    SELECT r.failureClusterId FROM "Run" r JOIN "Flow" f ON f.id = r.flowId AND f.workspaceId = r.workspaceId
    WHERE r.workspaceId = ${workspaceId} AND r.failureClusterId IS NOT NULL AND ${project}
  )`);
  if (mine === "true") filters.push(Prisma.sql`assigneeId = ${c.get("userId")}`);
  if (unassigned === "true") filters.push(Prisma.sql`assigneeId IS NULL`);
  if (priority) filters.push(Prisma.sql`priority = ${priority}`);
  const term = search?.trim();
  if (term) {
    // Match literal punctuation and search the full history, including runs outside the preview.
    filters.push(Prisma.sql`(instr(lower(title), lower(${term})) OR id IN (
      SELECT r.failureClusterId FROM "Run" r JOIN "Flow" f ON f.id = r.flowId AND f.workspaceId = r.workspaceId
      WHERE r.workspaceId = ${workspaceId} AND r.failureClusterId IS NOT NULL AND ${project} AND instr(lower(f.name), lower(${term}))
    ))`);
  }
  const scope = Prisma.join(filters, " AND ");
  const page = [scope];
  if (status === "unresolved") page.push(Prisma.sql`status IN ('open', 'acknowledged')`);
  else if (status) page.push(Prisma.sql`status = ${status}`);
  if (cursor) page.push(Prisma.sql`(lastSeenAt, id) < (
    SELECT lastSeenAt, id FROM "FailureCluster" WHERE workspaceId = ${workspaceId} AND id = ${cursor}
  )`);

  const result = await prisma.$transaction(async (tx) => {
    const totals = counts === "true" ? { open: 0, acknowledged: 0, resolved: 0, ignored: 0 } : undefined;
    if (totals) {
      const groups = await tx.$queryRaw<Array<{ status: keyof typeof totals; amount: bigint }>>`
        SELECT status, COUNT(*) AS amount FROM "FailureCluster" WHERE ${scope} GROUP BY status`;
      for (const group of groups) if (Object.hasOwn(totals, group.status)) totals[group.status] = Number(group.amount);
    }
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "FailureCluster" WHERE ${Prisma.join(page, " AND ")}
      ORDER BY lastSeenAt DESC, id DESC LIMIT ${limit + 1}`;
    const ids = rows.slice(0, limit).map(row => row.id);
    const items = await tx.failureCluster.findMany({
      where: { workspaceId, id: { in: ids } },
      orderBy: [{ lastSeenAt: "desc" }, { id: "desc" }],
      include: {
        _count: { select: { runs: { where: { workspaceId, AND: projectRuns(projectId) } } } },
        runs: {
          where: { workspaceId, flow: { workspaceId }, AND: projectRuns(projectId) },
          orderBy: { createdAt: "desc" },
          take: 5,
          select: {
            id: true,
            status: true,
            environment: true,
            browser: true,
            deviceProfileKey: true,
            environmentId: true,
            targetUrl: true,
            createdAt: true,
            flow: { select: { id: true, name: true } },
          },
        },
      },
    });
    return {
      items: items.map(({ _count, ...item }) => ({ ...item, occurrences: projectId === undefined ? item.occurrences : _count.runs, resolutionEvidence: safeJson(item.resolutionEvidence, []) })),
      nextCursor: rows.length > limit ? ids.at(-1) : null,
      counts: totals,
    };
  });
  return c.json(result);
});

qualityRoutes.patch(
  "/clusters/:id",
  requireAuth,
  requireWorkspacePermission("runs:review"),
  async (c) => {
    const workspaceId = c.get("workspaceId");
    const id = c.req.param("id");
    const body = await readJsonWithSchema(c, clusterUpdateSchema);
    const result = await updateFailureCluster(workspaceId, id, body);
    return "error" in result ? c.json({ error: result.error }, result.status) : c.json(result.cluster);
  },
);

qualityRoutes.get("/assignees", requireAuth, async (c) => {
  const members = await prisma.workspaceMember.findMany({ where: { workspaceId: c.get("workspaceId") }, select: { user: { select: { id: true, name: true, email: true } } } });
  return c.json(members.map((member) => member.user));
});

qualityRoutes.post("/clusters/:id/rerun", requireAuth, requireWorkspacePermission("runs:execute"), async (c) => {
  const workspaceId = c.get("workspaceId");
  const source = await prisma.run.findFirst({ where: { workspaceId, failureClusterId: c.req.param("id") }, orderBy: { createdAt: "desc" } });
  if (!source) return c.json({ error: "Failure cluster not found." }, 404);
  if (source.executionMode === "external") return c.json({ error: "Run external tests in their framework and upload a new report." }, 422);
  if (source.executionMode === "private") {
    const location = source.privateLocationId ? await prisma.privateLocation.findFirst({ where: { id: source.privateLocationId, workspaceId, active: true } }) : null;
    if (!location) return c.json({ error: "The original private location is no longer available." }, 409);
  }
  const policy = await getQualityPolicy(workspaceId);
  const parameters = normalizeExecutionParameters(safeJson(source.parameters, {}));
  // This is independent verification, not a continuation of the source CI run.
  for (const key of ["githubApp", "__githubChecks", "githubDeliveryId", "githubDispatchRecovered"]) delete parameters[key];
  const run = await prisma.$transaction(async (tx) => tx.run.create({ data: {
    ...await freezeFlowDefinition(tx, workspaceId, source.flowId, c.get("userId")),
    environmentSnapshot: await freezeRunEnvironment(tx, workspaceId, source.environmentId, source.targetUrl),
    deviceProfileId: source.deviceProfileId, deviceProfileKey: source.deviceProfileKey, deviceConfig: source.deviceConfig,
    mobileTarget: source.mobileTarget, mobileDeviceId: source.mobileDeviceId, appBuildId: source.appBuildId,
    browserCloudTarget: source.browserCloudTarget,
    workspaceId, userId: c.get("userId"), flowId: source.flowId,
    targetUrl: source.targetUrl, environment: source.environment, browser: source.browser,
    environmentId: source.environmentId, executionMode: source.executionMode,
    privateLocationId: source.privateLocationId, parameters: JSON.stringify(parameters),
    maxAttempts: policy.retryLimit + 1, triggerSource: "triage", matrixKey: source.matrixKey,
  } }), { timeout: 15_000 });
  if (run.executionMode === "cloud") launchRunWorker(run.id);
  return c.json({ id: run.id }, 201);
});

qualityRoutes.get("/compare/last-passing/:runId", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const candidate = await prisma.run.findFirst({ where: { id: c.req.param("runId"), workspaceId } });
  if (!candidate) return c.json({ error: "Run not found." }, 404);
  const candidates = await prisma.run.findMany({
    where: { workspaceId, flowId: candidate.flowId, environment: candidate.environment, browser: candidate.browser, deviceProfileKey: candidate.deviceProfileKey, status: "passed", qualityFinalizedAt: { not: null }, quarantined: false, visualReviewStatus: { in: ["not_required", "approved"] }, createdAt: { lt: candidate.createdAt } },
    orderBy: { createdAt: "desc" },
  });
  let baseline: (typeof candidates)[number] | undefined;
  for (const run of candidates) {
    if (!sameRunTarget(candidate, run)) continue;
    const verdict = await getQualityVerdict(workspaceId, run.id);
    if (verdict?.status === "passed" && !verdict.quarantined) { baseline = run; break; }
  }
  if (!baseline) return c.json({ error: "No earlier passing run exists in this browser and environment." }, 404);
  return c.json(await compareRuns(workspaceId, baseline.id, candidate.id));
});

qualityRoutes.get("/compare", requireAuth, async (c) => {
  const left = c.req.query("left") ?? "";
  const right = c.req.query("right") ?? "";
  if (!left || !right) return c.json({ error: "left and right run ids are required." }, 400);
  const comparison = await compareRuns(c.get("workspaceId"), left, right);
  return comparison ? c.json(comparison) : c.json({ error: "Run not found." }, 404);
});

qualityRoutes.get("/visual-reviews", requireAuth, async (c) => {
  const workspaceId = c.get("workspaceId");
  const cursor = c.req.query("cursor");
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 20, 1), 50);
  const runs = await prisma.run.findMany({
    where: { workspaceId, visualReviewStatus: "pending", AND: projectRuns(await projectFilter(c)) },
    omit: { alertWebhookUrl: true, browserCloudTarget: true, environmentSnapshot: true, executionDefinition: true, mobileTarget: true, mobileResult: true, deviceSessionToken: true, workerClaimToken: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    include: {
      flow: { select: { id: true, name: true } },
      stepResults: {
        where: { visualStatus: "pending" },
        orderBy: { stepIndex: "asc" },
      },
    },
  });
  const hasMore = runs.length > limit;
  const items = hasMore ? runs.slice(0, limit) : runs;
  return c.json({ items, nextCursor: hasMore ? items.at(-1)?.id ?? null : null });
});

qualityRoutes.post(
  "/visual-reviews/:runId/steps/:stepId",
  requireAuth,
  requireWorkspacePermission("runs:review"),
  async (c) => {
    const workspaceId = c.get("workspaceId");
    const runId = c.req.param("runId");
    const stepId = c.req.param("stepId");
    const body = await readJsonWithSchema(
      c,
      z.object({
        decision: z.enum(["approved", "rejected"]),
        promoteBaseline: z.boolean().default(false),
        ignoreRegions: z
          .array(
            z.object({
              x: z.number().nonnegative(),
              y: z.number().nonnegative(),
              width: z.number().positive(),
              height: z.number().positive(),
            }),
          )
          .default([]),
      }),
    );
    const step = await prisma.stepResult.findFirst({
      where: { runId, stepId, run: { workspaceId } },
      include: { run: true },
    });
    if (!step) return c.json({ error: "Visual result not found." }, 404);
    if (body.promoteBaseline && !step.screenshotPath) {
      return c.json({ error: "This step has no screenshot to promote." }, 400);
    }

    await prisma.$transaction(async (tx) => {
      await tx.stepResult.update({
        where: { id: step.id },
        data: {
          visualStatus: body.decision,
          visualReviewedAt: new Date(),
          visualReviewedById: c.get("userId"),
        },
      });
      if (body.decision === "approved" && body.promoteBaseline && step.screenshotPath) {
        await tx.visualBaseline.upsert({
          where: {
            flowId_stepId_environment_browser_deviceProfileKey: {
              flowId: step.run.flowId,
              stepId,
              environment: step.run.environment,
              browser: step.run.browser,
              deviceProfileKey: step.run.deviceProfileKey,
            },
          },
          update: {
            artifactPath: step.screenshotPath,
            stepIndex: step.stepIndex,
            ignoreRegions: JSON.stringify(body.ignoreRegions),
            status: "approved",
            approvedById: c.get("userId"),
            approvedAt: new Date(),
          },
          create: {
            workspaceId,
            flowId: step.run.flowId,
            stepId,
            stepIndex: step.stepIndex,
            environment: step.run.environment,
            browser: step.run.browser,
            deviceProfileKey: step.run.deviceProfileKey,
            artifactPath: step.screenshotPath,
            ignoreRegions: JSON.stringify(body.ignoreRegions),
            approvedById: c.get("userId"),
          },
        });
        const s3Prefix = step.screenshotPath.startsWith("s3://")
          ? step.screenshotPath.slice(5).split("/").slice(1).join("/")
          : step.screenshotPath;
        await tx.artifact.updateMany({
          where: {
            workspaceId,
            OR: [{ key: step.screenshotPath }, { key: s3Prefix }],
          },
          data: { expiresAt: null },
        });
      }
      const pending = await tx.stepResult.count({
        where: { runId, visualStatus: "pending" },
      });
      const rejected = await tx.stepResult.count({
        where: { runId, visualStatus: "rejected" },
      });
      if (pending === 0) {
        await tx.run.update({
          where: { id: runId },
          data: { visualReviewStatus: rejected > 0 ? "rejected" : "approved" },
        });
      }
    });

    await emitRunCompleted(runId);
    return c.json({ ok: true });
  },
);
