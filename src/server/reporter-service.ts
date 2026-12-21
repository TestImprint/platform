import type { Prisma } from "@prisma/client";
import { canonicalizeReportProvenance } from "../lib/reports/provenance";
import { createHash } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { prisma } from "./db";
import { reportTransaction, reserveSnapshotBytes } from "./report-store";
import { stableJson, freezeFlowDefinition, freezeRunEnvironment, readExecutionDefinition } from "./definitions";
import { finalizeQualityIntelligence } from "./quality-intelligence";
import { getQualityVerdict } from "./quality-verdict";
import { emitRunCompleted } from "./events/hooks";
import { loadEnvironmentContext } from "../lib/runner/environment-context";
import { redactDiagnosticReport, redactSnapshotText } from "../lib/snapshots";
import { exportJUnitXml, summarizeReport, type NormalizedReport, type NormalizedReportTest, type ReportProperty } from "../lib/reports";

const sensitiveName = /password|passwd|token|secret|authorization|cookie|credential|api.?key/i;
export const REPORT_FRAMEWORKS = new Set(["playwright", "cypress", "jest", "mocha", "vitest", "custom", "pest", "phpunit", "junit", "appium"]);
export function sanitizeReport(report: NormalizedReport, knownSecrets: readonly string[] = []): NormalizedReport {
  const secrets: string[] = [...knownSecrets];
  const collect = (properties?: ReportProperty[]) => { for (const item of properties ?? []) if (sensitiveName.test(item.name) && item.value) secrets.push(item.value); };
  collect(report.metadata?.properties);
  report.metadata?.suites?.forEach((suite) => collect(suite.properties));
  report.results.forEach((test) => collect(test.properties));
  const clean = redactDiagnosticReport(report, secrets);
  clean.framework = report.framework;
  clean.reportId = report.reportId;
  clean.generationId = report.generationId;
  clean.results.forEach((test, index) => { test.testId = report.results[index].testId; });
  const scrub = (properties?: ReportProperty[]) => properties?.map((item) => ({ name: redactSnapshotText(item.name, secrets), value: sensitiveName.test(item.name) ? "[REDACTED]" : redactSnapshotText(item.value, secrets) }));
  if (clean.metadata) {
    clean.metadata.properties = canonicalizeReportProvenance({ properties: scrub(clean.metadata.properties) }).properties;
    clean.metadata.suites = clean.metadata.suites?.map((suite) => canonicalizeReportProvenance({ ...suite, properties: scrub(suite.properties) }));
  }
  clean.results = clean.results.map((test) => canonicalizeReportProvenance({ ...test, properties: scrub(test.properties) }));
  return clean;
}
const summaryDto = (report: NormalizedReport) => { const s = summarizeReport(report); return { total: s.tests, passed: s.passed, failed: s.failures, error: s.errors, skipped: s.skipped, duration: s.duration }; };

async function importDestination(tx: Prisma.TransactionClient, workspaceId: string, userId: string, input: NormalizedReport, suiteName?: string) {
  let projectId: string | null = null;
  if (input.projectId || input.projectName) {
    // A reporter can send a name or an ID without needing a separate list permission.
    const projects = await tx.project.findMany({ where: { workspaceId }, select: { id: true, name: true, nameKey: true }, orderBy: { nameKey: "asc" } });
    const project = projects.find(item => item.id === (input.projectId ?? input.projectName))
      ?? (!input.projectId && projects.find(item => item.nameKey === input.projectName?.toLowerCase()));
    if (!project) throw new HTTPException(400, { message: `Unknown project. Available projects: ${projects.map(item => item.name).join(", ") || "none"}.` });
    projectId = project.id;
  }
  let adoptedSuite = false;
  let suiteId: string | null = null;
  let newTestProjectId = projectId;
  if (suiteName) {
    const matches = await tx.suite.findMany({
      where: { workspaceId, name: suiteName },
      select: { id: true, projectId: true, project: { select: { name: true } } },
      orderBy: { id: "asc" },
    });
    const free = matches.filter(item => !item.projectId);
    let suite = projectId ? matches.find(item => item.projectId === projectId) : matches.length === 1 ? matches[0] : undefined;
    if (!suite && free.length === 1) {
      suite = free[0];
      if (projectId) {
        await tx.suite.update({ where: { id: suite.id, workspaceId }, data: { projectId } });
        adoptedSuite = true;
      }
    }
    if (!suite && !projectId && matches.length) {
      const names = matches.map(item => item.project?.name ?? "No project");
      throw new HTTPException(409, { message: `Multiple suites named ${suiteName} (${names.join(", ")}). Specify --project, TESTIMPRINT_PROJECT or testimprintProject.` });
    }
    suiteId = suite?.id ?? (await tx.suite.create({ data: { workspaceId, userId, projectId, name: suiteName, description: `Imported from ${input.framework}` } })).id;
    newTestProjectId = projectId ?? suite?.projectId ?? null;
  }
  return { projectId, suiteId, newTestProjectId, adoptedSuite, adoptedTests: 0, testsInOtherProjects: 0 };
}

export async function ingestReport(workspaceId: string, userId: string, input: NormalizedReport) {
  if (!REPORT_FRAMEWORKS.has(input.framework)) throw new HTTPException(400, { message: "Unsupported report framework." });
  if (!input.results.length) throw new HTTPException(400, { message: "A report must contain at least one test result." });
  if (new Set(input.results.map((test) => test.testId)).size !== input.results.length) throw new HTTPException(400, { message: "Each result must have a unique test ID within a report." });
  if (input.results.reduce((sum, test) => sum + Math.max(1, test.steps?.length ?? 0), 0) > 20_000) throw new HTTPException(400, { message: "A report may contain at most 20000 steps." });
  const contentHash = createHash("sha256").update(stableJson(input)).digest("hex");
  const lookup = () => prisma.importedReport.findUnique({ where: { workspaceId_framework_reportId: { workspaceId, framework: input.framework, reportId: input.reportId } }, include: { runs: { select: { id: true, flowId: true, status: true, importMetadata: true } } } });
  const response = (record: NonNullable<Awaited<ReturnType<typeof lookup>>>, duplicate: boolean) => {
    if (record.contentHash !== contentHash) throw new HTTPException(409, { message: "This report ID already contains different results. Use a new report ID for a new CI attempt." });
    const { placement } = JSON.parse(record.metadata);
    return { placement, imported: record.runs.length, framework: record.framework, suiteId: record.suiteId, importId: record.id, reportId: record.reportId, duplicate, runs: record.runs.map((run) => ({ id: run.id, flowId: run.flowId, status: run.status, title: (JSON.parse(run.importMetadata) as NormalizedReportTest).title })) };
  };
  const existing = await lookup();
  if (existing) return response(existing, true);
  let generation: { definition: string; definitionRevisionId: string; target: string; includePlatformPolicies?: boolean; environmentSnapshot?: string; targetUrl?: string; browser?: string; bundleHash?: string; edited?: boolean } | undefined;
  if (input.generationId) {
    const record = await prisma.labRecord.findFirst({ where: { id: input.generationId, workspaceId, kind: "automation-generation", status: "bundled" } });
    if (!record) throw new HTTPException(404, { message: "A downloaded automation generation in this workspace is required." });
    generation = JSON.parse(record.data);
    const expected = generation!.target === "appium-ts" ? "appium" : generation!.target.startsWith("pest-") ? "pest" : generation!.target === "playwright-java-junit" ? "junit" : "playwright";
    if (input.framework !== expected) throw new HTTPException(400, { message: `This automation generation expects ${expected} results.` });
  }
  const environment = generation?.environmentSnapshot ? await loadEnvironmentContext(prisma, null, generation.environmentSnapshot) : null;
  const report = sanitizeReport(input, environment?.secretValues);
  try {
    const created = await reportTransaction(async (tx) => {
      const placement = await importDestination(tx, workspaceId, userId, input, report.suiteName);
      const { suiteId, projectId, newTestProjectId } = placement;
      const { results: _results, ...metadata } = report;
      const imported = await tx.importedReport.create({ data: { workspaceId, createdById: userId, framework: report.framework, format: report.format, reportId: report.reportId, contentHash, suiteId, metadata: JSON.stringify(metadata), summary: JSON.stringify(summaryDto(report)) } });
      let snapshotBytes = 0;
      for (const test of report.results) {
        if (generation) test.properties = [...(test.properties || []), { name: "testimprint.generationId", value: input.generationId! }, { name: "testimprint.bundleHash", value: generation.bundleHash || "" }, { name: "testimprint.bundleEdited", value: String(Boolean(generation.edited)) }];
        let flowId: string;
        let frozen: { executionDefinition: string; definitionRevisionId: string };
        if (generation) {
          const definition = readExecutionDefinition(generation.definition)!;
          if (!await tx.flow.findFirst({ where: { id: definition.flow.id, workspaceId } })) throw new HTTPException(404, { message: "The generated flow no longer exists." });
          flowId = definition.flow.id;
          frozen = { executionDefinition: generation.definition, definitionRevisionId: generation.definitionRevisionId };
        } else {
          const name = `${test.classname ? `${test.classname} · ` : ""}${test.title}${test.file ? ` (${test.file})` : ""}`.slice(0, 200);
          let flow = await tx.flow.findFirst({ where: { workspaceId, source: report.framework, externalTestKey: test.testId } });
          if (!flow) {
            const legacy = await tx.flow.findFirst({ where: { workspaceId, source: report.framework, name, externalTestKey: null } });
            flow = legacy ? await tx.flow.update({ where: { id: legacy.id }, data: { externalTestKey: test.testId } }) : await tx.flow.create({ data: { workspaceId, userId, projectId: newTestProjectId, source: report.framework, externalTestKey: test.testId, name, steps: "[]", stepCount: 0 } });
          }
          flowId = flow.id;
          frozen = await freezeFlowDefinition(tx, workspaceId, flowId, userId, { allowExternalOutcome: true });
        }
        if (projectId) {
          const current = await tx.flow.findUniqueOrThrow({ where: { id: flowId, workspaceId }, select: { projectId: true } });
          if (!current.projectId) {
            await tx.flow.update({ where: { id: flowId, workspaceId }, data: { projectId } });
            placement.adoptedTests++;
          } else if (current.projectId !== projectId) placement.testsInOtherProjects++;
        }
        if (suiteId) await tx.suiteFlow.upsert({ where: { suiteId_flowId: { suiteId, flowId } }, create: { suiteId, flowId }, update: {} });
        const definition = readExecutionDefinition(frozen.executionDefinition)!;
        const policy = definition.qualityPolicy;
        const targetUrl = generation?.targetUrl || report.targetUrl || "external://import";
        const duration = test.duration == null ? null : Math.round(test.duration);
        const finishedAt = new Date();
        const status = test.status === "timedOut" ? "failed" : test.status;
        const environmentSnapshot = generation?.environmentSnapshot ?? await freezeRunEnvironment(tx, workspaceId);
        snapshotBytes = reserveSnapshotBytes(snapshotBytes, frozen.executionDefinition, environmentSnapshot);
        const run = await tx.run.create({ data: { ...frozen, workspaceId, userId, flowId, suiteId, suiteBatchId: `import:${imported.id}`, importedReportId: imported.id, externalTestId: test.testId, importMetadata: JSON.stringify(test), targetUrl, browser: generation?.browser || report.browser || "external", environment: report.environment || "ci", triggerSource: "import", executionMode: "external", environmentSnapshot, status, duration, maxAttempts: 1, createdAt: new Date(finishedAt.getTime() - (duration ?? 0)), finishedAt, metrics: JSON.stringify({ required: Boolean(policy.performanceEnabled), ...(generation && !generation.includePlatformPolicies && policy.requireVisualApproval ? { executionError: "External action export does not include platform visual approval evidence." } : {}) }), accessibility: JSON.stringify({ required: Boolean(policy.accessibilityEnabled) }) } });
        const steps = test.steps?.length ? test.steps : [{ title: test.title, action: "external_test", status: status === "error" ? "failed" : status, duration: duration ?? undefined, errorMessage: test.errorMessage || test.errorStack || test.issues?.map((issue) => issue.message || issue.text).filter(Boolean).join("\n") }];
        await tx.stepResult.createMany({ data: steps.map((step, index) => ({ runId: run.id, stepIndex: index, stepId: `external_${index}`, action: step.action || "external_test", selector: step.selector || step.title || test.title, status: step.status || "passed", errorMessage: step.errorMessage, duration: step.duration == null ? null : Math.round(step.duration) })) });
        await finalizeQualityIntelligence(run.id, tx);
        await tx.run.update({ where: { id: run.id }, data: { qualityFinalizedAt: new Date() } });
        for (const snapshot of generation ? definition.testCases : []) {
          if (!await tx.testCase.findFirst({ where: { id: snapshot.id, workspaceId } })) continue;
          snapshotBytes = reserveSnapshotBytes(snapshotBytes, snapshot.definitionSnapshot);
          await tx.testCaseResult.create({ data: { testCaseId: snapshot.id, runId: run.id, workspaceId, userId, status, definitionRevisionId: snapshot.definitionRevisionId, definitionSnapshot: snapshot.definitionSnapshot, notes: `External ${report.framework} result; report ${report.reportId}` } });
        }
      }
      await tx.importedReport.update({ where: { id: imported.id }, data: { metadata: JSON.stringify({ ...metadata, placement }), status: "completed", completedAt: new Date() } });
      return imported.id;
    });
    const record = await lookup();
    if (!record || record.id !== created) throw new Error("Report transaction did not persist.");
    for (const run of record.runs) await emitRunCompleted(run.id).catch((error: unknown) => console.error("[reports] Completion notification failed", error));
    return response(record, false);
  } catch (error) {
    const record = await lookup();
    if (record) return response(record, true);
    throw error;
  }
}

export async function runReportTest(workspaceId: string, id: string): Promise<NormalizedReportTest> {
  const verdict = await getQualityVerdict(workspaceId, id);
  if (!verdict) throw new HTTPException(404, { message: "Run not found." });
  const run = await prisma.run.findFirstOrThrow({ where: { id: verdict.effectiveRunId, workspaceId }, include: { flow: true, stepResults: { orderBy: { stepIndex: "asc" } } } });
  const imported = canonicalizeReportProvenance(JSON.parse(run.importMetadata) as Partial<NormalizedReportTest>);
  const definition = readExecutionDefinition(run.executionDefinition);
  const test: NormalizedReportTest = { ...imported, testId: imported.testId || verdict.rootRunId, title: imported.title || run.flow.name, suitePath: imported.suitePath || [], duration: run.duration ?? undefined, status: run.status === "skipped" ? "skipped" : run.status === "error" ? "error" : run.status === "failed" ? "failed" : run.status === "passed" && verdict.status === "passed" && !verdict.quarantined ? "passed" : "error", properties: [...(imported.properties || []), { name: "testimprint.runId", value: run.id }, { name: "testimprint.rootRunId", value: verdict.rootRunId }, { name: "testimprint.gateStatus", value: verdict.status }, { name: "testimprint.gateReasons", value: verdict.reasons.join(",") }, { name: "testimprint.quarantined", value: String(verdict.quarantined) }, ...(definition ? [{ name: "testimprint.definitionHash", value: definition.flow.definitionHash }] : [])] };
  if (test.status === "error" && run.status !== "error") test.issues = [...(test.issues || []), { kind: "error", type: "TestImprintQualityGate", message: verdict.quarantined ? "Run is quarantined." : `Quality gate: ${verdict.reasons.join(", ") || verdict.status}` }];
  if ((test.status === "failed" || test.status === "error") && !test.issues?.length) test.issues = [{ kind: test.status === "error" ? "error" : "failure", message: run.stepResults.find((step) => step.errorMessage)?.errorMessage || "Execution failed." }];
  return test;
}
export async function exportRunsJUnit(workspaceId: string, ids: string[], suiteName?: string) {
  const tests: NormalizedReportTest[] = [];
  const roots = new Set<string>(), reportIds = new Set<string>();
  for (const id of ids) {
    const verdict = await getQualityVerdict(workspaceId, id);
    if (!verdict || roots.has(verdict.rootRunId)) continue;
    roots.add(verdict.rootRunId);
    const test = await runReportTest(workspaceId, id);
    const effectiveId = test.properties?.findLast((property) => property.name === "testimprint.runId")?.value || verdict.effectiveRunId;
    const effective = await prisma.run.findFirst({ where: { id: effectiveId, workspaceId }, select: { importedReportId: true, status: true } });
    if (effective?.importedReportId) reportIds.add(effective.importedReportId);
    // Imported retry extensions are already authoritative metadata; only traverse actual platform attempts here.
    if (!effective?.importedReportId && verdict.attempts > 1) {
      const select = { id: true, status: true, attempt: true, duration: true, createdAt: true, stepResults: { where: { status: { in: ["failed", "error"] as string[] } }, orderBy: { stepIndex: "asc" as const }, take: 1, select: { errorMessage: true } } } as const;
      const root = await prisma.run.findFirst({ where: { id: verdict.rootRunId, workspaceId }, select });
      const attempts = root ? [root] : [];
      const seen = new Set(attempts.map((attempt) => attempt.id)); let frontier = [...seen];
      for (let depth = 0; frontier.length && depth < 20; depth++) {
        const children = await prisma.run.findMany({ where: { workspaceId, retryOfId: { in: frontier } }, select, orderBy: [{ attempt: "asc" }, { createdAt: "asc" }], take: 101 });
        frontier = children.filter((attempt) => !seen.has(attempt.id)).map((attempt) => attempt.id);
        for (const child of children) if (!seen.has(child.id)) { seen.add(child.id); attempts.push(child); }
        if (attempts.length > 100) throw new HTTPException(422, { message: "Retry history exceeds 100 attempts; export individual retained evidence." });
      }
      const ordered = attempts.sort((left, right) => left.attempt - right.attempt || left.createdAt.getTime() - right.createdAt.getTime());
      if (ordered.length > 1 && ordered.every((attempt) => ["passed", "failed", "error"].includes(attempt.status))) {
        test.attempts = ordered.map((attempt) => ({ status: attempt.status as "passed" | "failed" | "error", ...(attempt.duration == null ? {} : { duration: attempt.duration }), ...(attempt.stepResults[0]?.errorMessage ? { message: attempt.stepResults[0].errorMessage } : {}) }));
        test.retries = ordered.length - 1;
        test.properties = [...(test.properties || []), { name: "testimprint.executionStatus", value: effective?.status || ordered.at(-1)!.status }];
        // Surefire's primary fault describes the first unsuccessful attempt; rerun elements retain later faults.
        if (test.status === effective?.status && ["failed", "error"].includes(test.status)) {
          const first = test.attempts[0];
          test.issues = [{ kind: first.status === "error" ? "error" : "failure", message: first.message || "Execution failed." }];
          test.attempts[0].message ??= "Execution failed.";
        }
      }
    }
    tests.push(test);
  }
  type Metadata = NonNullable<NormalizedReport["metadata"]>;
  type Suite = NonNullable<Metadata["suites"]>[number];
  const metadata: Metadata = {}, suites = new Map<string, Suite>(); let metadataBytes = 0;
  const mergeProperties = (left: ReportProperty[] = [], right: ReportProperty[] = []) => [...new Map([...left, ...right].map((property) => [JSON.stringify(property), property])).values()];
  const mergeLog = (left: string | undefined, right: string | undefined, source: string) => {
    if (right === undefined) return left; if (left === undefined || left === right) return right;
    const combined = `${left}\n[Report ${source}]\n${right}`;
    return Buffer.byteLength(combined) <= 32768 ? combined : Buffer.from(combined).subarray(0, 32740).toString("utf8").replace(/\uFFFD$/, "") + "\n[truncated]";
  };
  for (const reportId of reportIds) {
    const stored = await prisma.importedReport.findFirst({ where: { id: reportId, workspaceId }, select: { metadata: true } });
    if (!stored) continue;
    metadataBytes += Buffer.byteLength(stored.metadata);
    if (metadataBytes > 20 * 1024 * 1024) throw new HTTPException(422, { message: "Combined report metadata exceeds the export budget." });
    const source = (JSON.parse(stored.metadata) as Partial<NormalizedReport>).metadata;
    if (!source) continue;
    if (reportIds.size === 1) Object.assign(metadata, { ...source, suites: undefined });
    else {
      metadata.properties = mergeProperties(metadata.properties, source.properties);
      metadata.stdout = mergeLog(metadata.stdout, source.stdout, reportId); metadata.stderr = mergeLog(metadata.stderr, source.stderr, reportId);
    }
    for (const suite of source.suites || []) {
      if (!tests.some((test) => suite.path.every((part, index) => test.suitePath[index] === part))) continue;
      const key = JSON.stringify(suite.path), previous = suites.get(key);
      suites.set(key, previous ? { ...previous, timestamp: previous.timestamp === suite.timestamp ? previous.timestamp : undefined, properties: mergeProperties(previous.properties, suite.properties), stdout: mergeLog(previous.stdout, suite.stdout, reportId), stderr: mergeLog(previous.stderr, suite.stderr, reportId) } : { ...suite });
      if (suites.size > 2000) throw new HTTPException(422, { message: "Report export exceeds 2000 metadata suites." });
    }
  }
  if (suites.size) metadata.suites = [...suites.values()];
  try {
    return exportJUnitXml(sanitizeReport({ schemaVersion: 1, format: "junit", framework: "testimprint", reportId: `export:${ids.join(":")}`, suiteName, ...(Object.keys(metadata).length ? { metadata } : {}), results: tests }));
  } catch (error) {
    throw new HTTPException(422, { message: `Report export exceeds supported metadata or XML limits. Export individual runs. ${error instanceof Error ? error.message.slice(0, 200) : "Invalid report metadata."}` });
  }
}
