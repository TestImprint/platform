import type { FlowStep } from "../../src/lib/runner/types";
import "dotenv/config";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { PrismaClient } from "@prisma/client";

const { values } = parseArgs({ options: { email: { type: "string", default: "local-tester@testimprint.test" }, workspace: { type: "string" }, help: { type: "boolean", default: false } } });
const readOperations = new Set(["findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy"]);

/** Reuse application readiness helpers while preventing their optional baseline writes. */
function readOnlyClient() {
  const raw = new PrismaClient();
  const blocked = () => { throw new Error("The sample verifier blocked a raw SQL operation; it is read-only."); };
  const client = raw.$extends({ name: "sample-data-read-only", query: {
    $allModels: { $allOperations({ model, operation, args, query }) {
      if (!readOperations.has(operation)) throw new Error(`Read-only sample verification blocked ${model}.${operation}; create any required definition baselines during seeding.`);
      return query(args);
    } },
    $executeRaw: blocked, $executeRawUnsafe: blocked, $queryRaw: blocked, $queryRawUnsafe: blocked,
  } });
  // db.ts reads this singleton on its first import. All dynamically imported
  // application helpers consequently use the same guarded client.
  (globalThis as unknown as { prisma: unknown }).prisma = client;
  return client;
}

async function main() {
  if (values.help) { console.log("Usage: node --import tsx scripts/sample-data/verify.ts --email <existing-account> [--workspace <id>]\nReads sample records and runs application quality/readiness evaluation. Database writes and raw SQL are blocked."); return; }
  const prisma = readOnlyClient();
  try {
    const [{ getQualityVerdict }, { getPlanDetail, getRequirementCoverage, getReleaseDetail }, { readExecutionDefinition }, { contextOptions }, { loadEnvironmentContext }] = await Promise.all([
      import("../../src/server/quality-verdict"), import("../../src/server/release-planning"), import("../../src/server/definitions"), import("../../src/server/device-profiles"), import("../../src/lib/runner/environment-context"),
    ]);
    const user = await prisma.user.findUnique({ where: { email: values.email }, select: { id: true } });
    assert.ok(user, "The target account does not exist.");
    const memberships = await prisma.workspaceMember.findMany({ where: { userId: user.id, role: { in: ["owner", "admin"] }, ...(values.workspace ? { workspaceId: values.workspace } : {}) }, include: { workspace: { select: { name: true } } } });
    assert.equal(memberships.length, 1, "Select exactly one managed workspace with --workspace.");
    const { workspaceId, workspace } = memberships[0];
    const id = (key: string) => `c${createHash("sha256").update(`testimprint-samples-v1:${workspaceId}:${key}`).digest("hex").slice(0, 24)}`;
    const marker = await prisma.auditEvent.findUnique({ where: { id: id("complete") } });
    assert.ok(marker && marker.workspaceId === workspaceId, "Sample completion marker is missing; run the seeder first.");
    const metadata = JSON.parse(marker.metadata) as { version: number; synthetic: boolean; counts: Record<string, number> };
    assert.equal(metadata.version, 1);
    assert.equal(metadata.synthetic, true);

    const flowKeys = ["login", "signup", "search", "checkout", "payment", "cart", "profile", "ordersApi", "inventoryApi", "hybrid"];
    const namedRunKeys = ["loginPass", "checkoutPass", "apiPass", "checkoutFailed", "checkoutVerified", "paymentFailed", "searchFlakyRoot", "searchFlakyRetry", "visualApproved", "visualPending", "accessibilityFailed", "performanceFailed", "quarantined"];
    const runKeys = [...Array.from({ length: 30 }, (_, day) => Array.from({ length: 6 }, (_, slot) => `history-${day + 1}-${slot}`)).flat(), ...namedRunKeys];
    const [flows, cases, suites, runs, releases, plans, requirements, profiles] = await Promise.all([
      prisma.flow.findMany({ where: { workspaceId, id: { in: flowKeys.map((key) => id(`flow:${key}`)) } } }),
      prisma.testCase.findMany({ where: { workspaceId, externalId: { startsWith: "testimprint-sample-v1:" } } }),
      prisma.suite.findMany({ where: { workspaceId, id: { in: ["smoke", "regression", "api", "mobile"].map((key) => id(`suite:${key}`)) } } }),
      prisma.run.findMany({ where: { workspaceId, id: { in: runKeys.map((key) => id(`run:${key}`)) } }, include: { stepResults: { orderBy: { stepIndex: "asc" } } } }),
      prisma.release.findMany({ where: { workspaceId, id: { in: ["checkout", "mobile", "accounts", "archive"].map((key) => id(`release:${key}`)) } } }),
      prisma.testPlan.findMany({ where: { workspaceId, name: { startsWith: "Sample · " } } }),
      prisma.requirement.findMany({ where: { workspaceId, key: { startsWith: "SAMPLE-REL-" } } }),
      prisma.deviceProfile.findMany({ where: { workspaceId, id: { in: ["phone", "android", "tablet", "desktop"].map((key) => id(`profile:${key}`)) } } }),
    ]);
    const counts = { flows: flows.length, testCases: cases.length, suites: suites.length, runs: runs.length, releases: releases.length, plans: plans.length, requirements: requirements.length, deviceProfiles: profiles.length };
    assert.equal(counts.flows, 10); assert.equal(counts.testCases, 19); assert.equal(counts.suites, 4); assert.equal(counts.runs, 193); assert.equal(counts.releases, 4); assert.equal(counts.plans, 6); assert.equal(counts.requirements, 14); assert.equal(counts.deviceProfiles, 4);
    for (const key of ["flows", "testCases", "suites", "runs", "deviceProfiles"] as const) assert.equal(counts[key], metadata.counts[key], `Completion summary ${key} does not match the sample records.`);

    const [schedules, locations, connections, notifications, integrations] = await Promise.all([
      prisma.suiteSchedule.findMany({ where: { workspaceId, id: { in: ["nightly", "weekly", "mobile"].map((key) => id(`schedule:${key}`)) } } }),
      prisma.privateLocation.findMany({ where: { workspaceId, id: id("location") } }),
      prisma.defectConnection.findMany({ where: { workspaceId, id: { in: ["github", "jira", "linear"].map((key) => id(`quality:connection:${key}`)) } } }),
      prisma.notificationPolicy.findMany({ where: { workspaceId, id: id("notification") } }),
      prisma.integration.findMany({ where: { workspaceId, name: { startsWith: "Sample" } } }),
    ]);
    assert.equal(schedules.length, 3); assert.ok(schedules.every((item) => !item.active), "Sample schedules must remain paused.");
    assert.equal(locations.length, 1); assert.ok(locations.every((item) => !item.active && item.status === "offline" && item.currentJobs === 0), "Sample private locations must remain inactive and offline.");
    assert.equal(connections.length, 3); assert.ok(connections.every((item) => !item.enabled), "Sample tracker connections must remain disabled.");
    assert.ok(notifications.every((item) => !item.enabled)); assert.ok(integrations.every((item) => !item.enabled), "Sample integration subscriptions must not deliver events.");

    let apiEvidence = 0, frozenCases = 0;
    const statusDistribution: Record<string, number> = {};
    for (const run of runs) {
      assert.ok(["passed", "failed", "error"].includes(run.status), `Nonterminal sample run ${run.id}.`);
      assert.ok(run.qualityFinalizedAt && run.finishedAt && run.createdAt <= run.finishedAt && run.finishedAt <= run.qualityFinalizedAt, `Run ${run.id} has incoherent completion times.`);
      assert.equal(run.workerClaimToken, null); assert.equal(run.dispatchAttempts, 0, "Synthetic runs must not have been dispatched.");
      const definition = readExecutionDefinition(run.executionDefinition);
      assert.ok(definition && definition.flow.id === run.flowId, `Run ${run.id} needs a matching frozen flow.`);
      assert.equal(run.stepResults.length, definition.steps.length, `Run ${run.id} has a snapshot/step count mismatch.`);
      assert.ok(run.environmentSnapshot, `Run ${run.id} needs a frozen environment.`);
      const environment = await loadEnvironmentContext(prisma as unknown as PrismaClient, run.environmentId, run.environmentSnapshot);
      assert.equal(environment.baseUrl, run.targetUrl, `Run ${run.id} environment and target differ.`);
      const device = contextOptions(run.deviceConfig);
      assert.ok(!(device.isMobile && run.browser === "firefox"), "Sample Firefox cannot use mobile emulation.");
      if (run.deviceProfileId) assert.ok(run.deviceProfileKey.startsWith(`profile:${run.deviceProfileId}:`));
      for (const [index, result] of run.stepResults.entries()) {
        const step: FlowStep = definition.steps[index];
        assert.equal(result.stepIndex, index); assert.equal(result.stepId, step.id); assert.equal(result.action, step.action);
        if (result.action !== "api") continue;
        if (result.status === "skipped") { assert.equal(result.apiResult, null, "Skipped API steps must not invent a response."); continue; }
        assert.ok(result.apiResult, "Completed API steps need synthetic response evidence.");
        const evidence = JSON.parse(result.apiResult);
        assert.equal(evidence.method, step.api?.method);
        const expectedUrl = step.api?.url.replaceAll("{{API_BASE_URL}}", environment.variables.API_BASE_URL).replaceAll("{{ORDER_ID}}", "sample-order-1042");
        assert.equal(evidence.url, expectedUrl, "API evidence must use the frozen request's endpoint.");
        assert.equal(typeof evidence.status, "number"); assert.equal(typeof evidence.response.body, "string"); assert.ok(Array.isArray(evidence.assertions));
        assert.ok(evidence.assertions.every((item: { passed?: unknown }) => typeof item.passed === "boolean"));
        if (result.status === "failed") assert.ok(evidence.assertions.some((item: { passed: boolean }) => !item.passed), "Failed API steps must include a failed API check.");
        if (result.status === "passed") assert.ok(evidence.assertions.every((item: { passed: boolean }) => item.passed));
        for (const secret of environment.secretValues) assert.ok(!result.apiResult.includes(secret), "API evidence contains an unredacted environment secret.");
        apiEvidence++;
      }
      if (definition.steps.every((step) => step.action === "api")) {
        assert.equal(JSON.parse(run.metrics).required, false, "API-only examples cannot claim browser performance evidence.");
        assert.equal(JSON.parse(run.accessibility).required, false, "API-only examples cannot claim browser accessibility evidence.");
      }
      frozenCases += definition.testCases.length;
      statusDistribution[run.status] = (statusDistribution[run.status] ?? 0) + 1;
    }
    assert.ok(apiEvidence > 0 && frozenCases > 0);
    assert.ok(statusDistribution.passed > 0 && statusDistribution.failed > 0 && statusDistribution.error > 0);

    const verdicts: Record<string, Awaited<ReturnType<typeof getQualityVerdict>>> = {};
    for (const key of namedRunKeys) verdicts[key] = await getQualityVerdict(workspaceId, id(`run:${key}`));
    for (const key of ["loginPass", "checkoutPass", "apiPass", "checkoutVerified", "visualApproved"]) assert.equal(verdicts[key]?.status, "passed", `${key} should demonstrate passing quality.`);
    assert.equal(verdicts.searchFlakyRoot?.status, "passed"); assert.equal(verdicts.searchFlakyRoot?.effectiveRunId, id("run:searchFlakyRetry")); assert.equal(verdicts.searchFlakyRoot?.attempts, 2);
    assert.equal(verdicts.visualPending?.status, "pending"); assert.equal(verdicts.visualPending?.terminal, false); assert.ok(verdicts.visualPending?.reasons.includes("visual_review_pending"));
    assert.equal(verdicts.checkoutFailed?.status, "failed"); assert.ok(verdicts.accessibilityFailed?.reasons.includes("accessibility_violations")); assert.ok(verdicts.performanceFailed?.reasons.includes("performance_budget_failed")); assert.equal(verdicts.quarantined?.quarantined, true);

    const planDetails = [];
    for (const plan of plans) planDetails.push(await getPlanDetail(workspaceId, plan.id));
    const caseDistribution: Record<string, number> = {};
    for (const plan of planDetails) for (const entry of plan.cases) caseDistribution[entry.effectiveStatus] = (caseDistribution[entry.effectiveStatus] ?? 0) + 1;
    for (const state of ["passed", "failed", "blocked", "skipped", "retest", "untested", "stale"]) assert.ok(caseDistribution[state] > 0, `Missing sample ${state} manual/plan evidence.`);
    assert.equal(planDetails.find((plan) => plan.id === id("plan:previous-signoff"))?.readiness.ready, true);
    const requirementDetails = [];
    for (const requirement of requirements) requirementDetails.push(await getRequirementCoverage(workspaceId, requirement.id));
    const coverageDistribution: Record<string, number> = {};
    for (const requirement of requirementDetails) coverageDistribution[requirement.coverage.status] = (coverageDistribution[requirement.coverage.status] ?? 0) + 1;
    for (const state of ["passed", "failed", "untested", "stale", "uncovered"]) assert.ok(coverageDistribution[state] > 0, `Missing sample ${state} requirement coverage.`);
    assert.equal(requirementDetails.find((item) => item.key === "SAMPLE-REL-011")?.coverage.status, "untested", "Another release's API pass must not satisfy the future release.");
    const releaseDetails = [];
    for (const release of releases) releaseDetails.push(await getReleaseDetail(workspaceId, release.id));
    assert.equal(releaseDetails.find((release) => release.id === id("release:accounts"))?.readiness.ready, true);
    assert.equal(releaseDetails.find((release) => release.id === id("release:checkout"))?.readiness.ready, false);
    assert.equal(releaseDetails.find((release) => release.id === id("release:mobile"))?.readiness.ready, false);
    const fingerprint = createHash("sha256").update(JSON.stringify({ counts, runs: runs.map((item) => [item.id, item.status, item.qualityFinalizedAt]).sort(), cases: cases.map((item) => [item.id, item.updatedAt]).sort(), plans: plans.map((item) => [item.id, item.updatedAt]).sort() })).digest("hex");
    console.log(JSON.stringify({ verified: true, readOnly: true, workspace: workspace.name, workspaceId, counts, runStatuses: statusDistribution, planCaseStatuses: caseDistribution, requirementCoverage: coverageDistribution, qualityExamples: Object.fromEntries(Object.entries(verdicts).map(([key, value]) => [key, { status: value?.status, reasons: value?.reasons, quarantined: value?.quarantined }])), releases: releaseDetails.map((release) => ({ name: release.name, status: release.status, ready: release.readiness.ready, uncoveredRequirements: release.readiness.uncoveredRequirements })), fingerprint }, null, 2));
  } finally { await prisma.$disconnect(); }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : "Sample verification failed."); process.exitCode = 1; });
