import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { encryptSecret } from "../../src/server/secret-crypto";
import type { SampleContext } from "./types";

/** Synthetic quality records only. The caller owns the transaction and DB. */
export async function seedQualitySamples(tx: Prisma.TransactionClient, ctx: SampleContext) {
  const records = await tx.run.findMany({
    where: { workspaceId: ctx.workspaceId, id: { in: [...new Set(Object.values(ctx.runs))] } },
    include: { stepResults: { orderBy: { stepIndex: "asc" } } },
  });
  const byId = new Map(records.map((run) => [run.id, run]));
  const ids = { clusters: {} as Record<string, string>, connections: {} as Record<string, string>, links: [] as string[], heals: [] as string[], analyses: [] as string[], baselines: [] as string[] };
  const members = [...new Set(Object.values(ctx.members))];
  if (await tx.workspaceMember.count({ where: { workspaceId: ctx.workspaceId, userId: { in: members } } }) !== members.length) throw new Error("Sample quality assignees must belong to the sample workspace.");
  const run = (key: string) => {
    const id = ctx.runs[key];
    if (!id) return null;
    const found = byId.get(id);
    if (!found) throw new Error(`Sample quality run ${key} is missing or outside the sample workspace.`);
    return found;
  };
  const time = (item: NonNullable<ReturnType<typeof run>>) => item.finishedAt || item.createdAt;
  const at = (item: NonNullable<ReturnType<typeof run>>, offsetMs = 0) => new Date(Math.min(ctx.now.getTime(), time(item).getTime() + offsetMs));
  const signature = (key: string) => createHash("sha256").update(`${ctx.workspaceId}:sample-quality:${key}`).digest("hex");
  const clusterSpecs = [
    { key: "checkout", runKey: "checkoutFailed", flowKey: "checkout", title: "Sample: mobile checkout confirmation is missing", status: "open", priority: "high", category: "real_regression", owner: ctx.members.qa, notes: "Sample failure awaiting triage. A later sample verification run is available to exercise evidence-based resolution." },
    { key: "payment", runKey: "paymentFailed", flowKey: "payment", title: "Sample: payment authorization returns a server error", status: "acknowledged", priority: "critical", category: "real_regression", owner: ctx.members.engineer, notes: "Sample acknowledged defect. Engineering is investigating the synthetic payment sandbox; no live payment or customer data is involved." },
    { key: "search", runKey: "searchFlakyRoot", flowKey: "search", title: "Sample: search results appeared after a delayed response", status: "resolved", priority: "medium", category: "flake", owner: ctx.members.qa, notes: "Sample resolved flake. The linked retry is the passing verification evidence for the same browser, target, environment, and device cohort." },
    { key: "accessibility", runKey: "accessibilityFailed", flowKey: "checkout", title: "Sample: recurring checkout form accessibility regression", status: "open", priority: "high", category: "real_regression", owner: ctx.members.engineer, notes: "Sample recurrence after an earlier synthetic fix. The tracker is closed while QA triage is open, demonstrating that tracker closure cannot establish verified quality." },
    { key: "performance", runKey: "performanceFailed", flowKey: "search", title: "Sample: search largest-contentful-paint budget exceeded", status: "acknowledged", priority: "medium", category: "environment", owner: ctx.members.viewer, notes: "Sample performance investigation assigned to the sample stakeholder. The sample viewer can inspect evidence; a QA editor must verify and resolve the failure." },
  ];

  for (const spec of clusterSpecs) {
    const failed = run(spec.runKey);
    if (!failed) continue;
    // Use the run's actual flow when available; fixture names remain hints,
    // while cross-workspace/cross-run associations are never inferred.
    const expected = ctx.flows[spec.flowKey];
    if (expected && failed.flowId !== expected.id) throw new Error(`Sample ${spec.runKey} does not use its declared sample flow.`);
    const verified = spec.key === "search" ? run("searchFlakyRetry") : null;
    if (verified && (verified.flowId !== failed.flowId || verified.browser !== failed.browser || verified.environmentId !== failed.environmentId || verified.environment !== failed.environment || verified.deviceProfileKey !== failed.deviceProfileKey || verified.targetUrl !== failed.targetUrl || verified.status !== "passed" || time(verified) < time(failed))) throw new Error("The sample search verification must pass in the same context after its failure.");
    const resolved = spec.status === "resolved" && verified;
    const clusterId = ctx.id(`quality:cluster:${spec.key}`);
    const data = {
      id: clusterId, workspaceId: ctx.workspaceId, signature: signature(spec.key), title: spec.title,
      category: spec.category, status: resolved ? "resolved" : spec.status === "resolved" ? "acknowledged" : spec.status,
      priority: spec.priority, assigneeId: spec.owner, occurrences: 1,
      firstSeenAt: failed.createdAt, lastSeenAt: time(failed), notes: spec.notes,
      ...(resolved ? { resolutionRunId: verified.id, resolvedAt: time(verified), resolutionEvidence: JSON.stringify([{ runId: verified.id, browser: verified.browser, environment: verified.environment, environmentId: verified.environmentId, targetUrl: verified.targetUrl, deviceProfileKey: verified.deviceProfileKey }]) } : {}),
      ...(spec.key === "accessibility" ? { reopenedAt: time(failed) } : {}),
    };
    const saved = await tx.failureCluster.upsert({ where: { id: clusterId }, update: {}, create: data });
    if (saved.workspaceId !== ctx.workspaceId || saved.signature !== data.signature) throw new Error("Sample cluster ID collides with another record.");
    ids.clusters[spec.key] = saved.id;
    // Only the explicitly provided fixture run can be associated, and an
    // existing human-selected cluster is preserved on a repeat seed.
    await tx.run.updateMany({ where: { id: failed.id, workspaceId: ctx.workspaceId, flowId: failed.flowId, failureClusterId: null }, data: { failureClusterId: saved.id, failureSignature: data.signature } });
  }

  const connectionSpecs = [
    { key: "github", name: "Sample GitHub Issues — disabled", config: { repo: "testimprint-samples/storefront" } },
    { key: "jira", name: "Sample Jira Cloud — disabled", config: { siteUrl: "https://testimprint-sample.atlassian.net", projectKey: "SAMPLE", email: "sample@example.invalid", issueType: "Bug", reopenTransitionId: "" } },
    { key: "linear", name: "Sample Linear — disabled", config: { teamId: "00000000-0000-4000-8000-000000000001", reopenStateId: "00000000-0000-4000-8000-000000000002" } },
  ];
  for (const spec of connectionSpecs) {
    const connectionId = ctx.id(`quality:connection:${spec.key}`);
    const saved = await tx.defectConnection.upsert({ where: { id: connectionId }, update: {}, create: {
      id: connectionId, workspaceId: ctx.workspaceId, name: spec.name, provider: spec.key, enabled: false,
      config: JSON.stringify(spec.config), encryptedToken: encryptSecret(`SAMPLE-FAKE-NOT-A-REAL-${spec.key.toUpperCase()}-CREDENTIAL`), createdAt: ctx.now,
    } });
    if (saved.workspaceId !== ctx.workspaceId || saved.provider !== spec.key || saved.enabled) throw new Error("Sample tracker connections must be scoped to this workspace and remain disabled.");
    ids.connections[spec.key] = saved.id;
  }
  const linkSpecs = [
    { cluster: "checkout", provider: "github", issueId: "101", issueKey: "testimprint-samples/storefront#101", issueUrl: "https://github.com/testimprint-samples/storefront/issues/101", remoteState: "open", remoteStatus: "Sample · Open" },
    { cluster: "payment", provider: "jira", issueId: "10202", issueKey: "SAMPLE-202", issueUrl: "https://testimprint-sample.atlassian.net/browse/SAMPLE-202", remoteState: "open", remoteStatus: "Sample · In progress" },
    { cluster: "search", provider: "github", issueId: "102", issueKey: "testimprint-samples/storefront#102", issueUrl: "https://github.com/testimprint-samples/storefront/issues/102", remoteState: "closed", remoteStatus: "Sample · Closed" },
    { cluster: "accessibility", provider: "linear", issueId: "00000000-0000-4000-8000-000000000303", issueKey: "SAMPLE-303", issueUrl: "https://linear.app/testimprint-samples/issue/SAMPLE-303/sample-checkout-accessibility", remoteState: "closed", remoteStatus: "Sample · Done" },
    { cluster: "performance", provider: "jira", issueId: "10204", issueKey: "SAMPLE-204", issueUrl: "https://testimprint-sample.atlassian.net/browse/SAMPLE-204", remoteState: "open", remoteStatus: "Sample · Investigation" },
  ];
  for (const spec of linkSpecs) {
    const clusterId = ids.clusters[spec.cluster];
    if (!clusterId) continue;
    const { cluster: _cluster, provider: _provider, ...issue } = spec;
    const linkId = ctx.id(`quality:defect-link:${spec.cluster}:${spec.provider}`);
    const saved = await tx.defectLink.upsert({ where: { id: linkId }, update: {}, create: {
      id: linkId, workspaceId: ctx.workspaceId, clusterId, connectionId: ids.connections[spec.provider], ...issue,
      syncState: "linked", lastSyncedAt: ctx.now, createdAt: ctx.now,
    } });
    if (saved.workspaceId !== ctx.workspaceId || saved.clusterId !== clusterId || saved.connectionId !== ids.connections[spec.provider]) throw new Error("Sample defect link ID collides with another record.");
    ids.links.push(saved.id);
  }

  const profileHealed = records.find((item) => item.flowId === ctx.flows.profile?.id && item.status === "passed" && item.stepResults.some((step) => step.status === "healed"));
  for (const spec of [
    { key: "checkout-pending", source: run("checkoutFailed"), status: "pending", confidence: 0.88, reasoning: "Sample suggestion: an equivalent stable selector can replace the brittle checkout selector. Review this synthetic example before applying." },
    { key: "profile-approved", source: profileHealed || run("searchFlakyRoot"), status: "approved", confidence: 0.96, reasoning: "Sample approved suggestion: the updated selector was checked in a passing synthetic verification run." },
  ]) {
    const source = spec.source;
    if (!source) continue;
    const flow = Object.values(ctx.flows).find((item) => item.id === source.flowId);
    if (!flow?.steps.length) continue;
    const healedStep = source.stepResults.find((step) => step.status === "healed");
    const index = healedStep?.stepIndex ?? Math.max(0, flow.steps.findIndex((step) => step.action === "click"));
    const step = flow.steps[index];
    const selector = step.selector || "[data-testid=sample-submit]";
    const suggestedSelector = spec.status === "approved" ? selector : /^#[A-Za-z][\w-]*$/.test(selector) ? `[id="${selector.slice(1)}"]` : `${selector}:not([aria-disabled="true"])`;
    const healId = ctx.id(`quality:heal:${spec.key}`);
    const verified = spec.status === "approved" ? source.status === "passed" ? source : run("searchFlakyRetry") : null;
    const saved = await tx.healSuggestion.upsert({ where: { id: healId }, update: {}, create: {
      id: healId, workspaceId: ctx.workspaceId, userId: ctx.userId, flowId: source.flowId, runId: source.id,
      stepId: step.id, stepIndex: index, originalSelector: spec.status === "approved" ? profileHealed?.id === source.id ? "[data-testid='save-preferences']" : "#sample-search-button-legacy" : selector,
      suggestedSelector, confidence: spec.confidence, reasoning: spec.reasoning, status: spec.status,
      domSnapshot: JSON.stringify({ sample: true, note: "Sample synthetic DOM evidence; no customer page was captured.", selector: suggestedSelector, text: "Sample action" }),
      createdAt: source.createdAt, reviewedAt: verified ? at(verified) : null,
    } });
    if (saved.workspaceId !== ctx.workspaceId || saved.runId !== source.id) throw new Error("Sample heal ID collides with another record.");
    ids.heals.push(saved.id);
  }

  const analyses = [
    { runKey: "checkoutFailed", category: "real_regression", summary: "Sample: checkout completed without the expected confirmation", evidence: "Sample mobile WebKit evidence: the confirmation assertion failed after submitting the synthetic order.", action: "Sample next step: compare with the later checkout verification run in the same device cohort.", confidence: 0.94 },
    { runKey: "paymentFailed", category: "real_regression", summary: "Sample: payment sandbox returned an unexpected server response", evidence: "Sample request/result evidence shows a simulated authorization failure. No live charge was created.", action: "Sample next step: inspect the synthetic API assertion and confirm the sandbox error handling.", confidence: 0.97 },
    { runKey: "searchFlakyRoot", category: "flake", summary: "Sample: delayed search results recovered on retry", evidence: "Sample first attempt timed out; the linked frozen-definition retry passed in the same execution context.", action: "Sample next step: replace arbitrary timing assumptions with an explicit results-ready assertion.", confidence: 0.93 },
    { runKey: "visualPending", category: "real_regression", summary: "Sample: checkout visual change awaits a reviewer", evidence: "Sample watermarked storefront images contain a deliberate layout change; no real customer screenshots are used.", action: "Sample next step: inspect the current, baseline, and diff images, then approve or reject the change.", confidence: 0.91 },
    { runKey: "accessibilityFailed", category: "real_regression", summary: "Sample: accessibility gate found a checkout form issue", evidence: "Sample accessibility result contains a deliberately seeded WCAG violation. Action steps can pass while the quality gate fails.", action: "Sample next step: review the synthetic scan result and add the missing accessible label.", confidence: 0.98 },
    { runKey: "performanceFailed", category: "environment", summary: "Sample: search navigation exceeded its LCP budget", evidence: "Sample performance metrics intentionally exceed the configured budget; this is not a production measurement.", action: "Sample next step: compare the captured metrics to the budget and verify a later synthetic build.", confidence: 0.9 },
  ];
  for (const spec of analyses) {
    const source = run(spec.runKey);
    if (!source) continue;
    const saved = await tx.runAnalysis.upsert({ where: { runId: source.id }, update: {}, create: {
      id: ctx.id(`quality:analysis:${spec.runKey}`), runId: source.id, category: spec.category, summary: spec.summary,
      evidence: spec.evidence, suggestedAction: spec.action, confidence: spec.confidence, model: "sample-synthetic-analysis-v1", createdAt: at(source),
    } });
    ids.analyses.push(saved.id);
  }

  // A pending visual review is represented by the sample run/step state,
  // while VisualBaseline rows contain the previously approved image.
  const baselineSpecs = [
    { key: "desktop", source: run("visualApproved"), reviewed: run("visualPending"), path: ctx.artifacts?.visualApproved },
    { key: "mobile", source: run("checkoutVerified"), reviewed: run("checkoutFailed"), path: ctx.artifacts?.mobile },
  ];
  for (const spec of baselineSpecs) {
    if (!spec.source || !spec.path) continue;
    const source = spec.source;
    const evidence = spec.reviewed || source;
    const flow = Object.values(ctx.flows).find((item) => item.id === source.flowId);
    const result = evidence.stepResults.find((step) => step.visualStatus === "pending" || (step.diffPercent ?? 0) > 0)
      || evidence.stepResults.find((step) => step.screenshotPath)
      || evidence.stepResults.at(-1);
    const index = result?.stepIndex ?? Math.max(0, (flow?.steps.length || 1) - 1);
    const stepId = result?.stepId || flow?.steps[index]?.id;
    if (!stepId) continue;
    const baselineId = ctx.id(`quality:visual-baseline:${spec.key}`);
    const saved = await tx.visualBaseline.upsert({ where: { flowId_stepId_environment_browser_deviceProfileKey: { flowId: source.flowId, stepId, environment: source.environment, browser: source.browser, deviceProfileKey: source.deviceProfileKey } }, update: {}, create: {
      id: baselineId, workspaceId: ctx.workspaceId, flowId: source.flowId, stepId, stepIndex: index,
      environment: source.environment, browser: source.browser, deviceProfileKey: source.deviceProfileKey,
      artifactPath: spec.path, ignoreRegions: "[]", status: "approved", approvedById: ctx.members.qa,
      approvedAt: at(source), createdAt: at(source),
    } });
    if (saved.workspaceId !== ctx.workspaceId) throw new Error("Sample baseline is outside the sample workspace.");
    ids.baselines.push(saved.id);
  }
  return { ids, counts: { clusters: Object.keys(ids.clusters).length, connections: Object.keys(ids.connections).length, links: ids.links.length, heals: ids.heals.length, analyses: ids.analyses.length, baselines: ids.baselines.length } };
}
