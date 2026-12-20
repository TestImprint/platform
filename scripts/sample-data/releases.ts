import type { Prisma } from "@prisma/client";
import { captureTestCaseRevision } from "../../src/server/definitions";
import type { SampleContext } from "./types";

type SampleCaseStatus = "passed" | "failed" | "blocked" | "skipped" | "retest" | "untested";
type FrozenSteps = { steps?: Array<{ instruction?: string; expectedResult?: string | null }> };
type CaseSpec = {
  key: string;
  status: SampleCaseStatus;
  assignee?: "qa" | "engineer";
  run?: string;
  notes: string;
};
type PlanSpec = {
  key: string;
  release: string;
  name: string;
  description: string;
  status: "active" | "draft" | "completed" | "archived";
  suite?: string;
  selectedDaysAgo: number;
  completedDaysAgo: number;
  cases: CaseSpec[];
};
type RequirementSpec = {
  key: string;
  code: string;
  release: string;
  title: string;
  description: string;
  cases: string[];
  status?: "active" | "draft" | "archived";
};

function required<T>(values: Record<string, T>, key: string, label: string): T {
  const value = values[key];
  if (value === undefined) throw new Error(`Sample release data needs ${label} key "${key}".`);
  return value;
}

function manualSteps(snapshot: string, status: SampleCaseStatus) {
  const definition = JSON.parse(snapshot) as FrozenSteps;
  return (definition.steps || []).map((step, index, steps) => ({
    index,
    status: status === "passed" ? "passed"
      : status === "failed" ? (index === steps.length - 1 ? "failed" : "passed")
        : status === "blocked" ? (index === 0 ? "blocked" : "untested")
          : status === "skipped" ? "skipped" : "untested",
    notes: status === "passed" ? `Sample observation: ${step.expectedResult || "the expected result was observed"}.`
      : status === "failed" && index === steps.length - 1 ? "Sample observation: the expected confirmation did not appear."
        : status === "blocked" && index === 0 ? "Sample blocker: the required test fixture is unavailable."
          : status === "skipped" ? "Sample scope decision: this scenario is covered by the next exploratory cycle." : "",
  }));
}

/**
 * Append-only fixtures for the already-selected sample workspace. This module
 * never opens a database, edits source cases, launches runs, or calls a service.
 * Existing sample rows and their frozen revisions are deliberately left alone.
 */
export async function seedReleaseSamples(tx: Prisma.TransactionClient, ctx: SampleContext) {
  const date = (daysAgo: number) => new Date(ctx.now.getTime() - daysAgo * 86_400_000);
  const origin = process.env.PUBLIC_APP_URL || "http://localhost:3001";
  const screenshotEvidence = ctx.runs.visualApproved
    ? [`${origin.replace(/\/$/, "")}/api/runs/${ctx.runs.visualApproved}/steps/5/image?kind=current`]
    : [];
  const counts = { releases: 0, plans: 0, planCases: 0, planCaseResults: 0, requirements: 0, requirementLinks: 0 };
  const created = { ...counts };
  const releases: Record<string, string> = {};
  const plans: Record<string, string> = {};
  const requirements: Record<string, string> = {};
  const revisions = new Map<string, Awaited<ReturnType<typeof captureTestCaseRevision>>>();

  async function revisionFor(caseKey: string) {
    const testCase = required(ctx.cases, caseKey, "case");
    const cached = revisions.get(testCase.id);
    if (cached) return cached;
    const revision = await captureTestCaseRevision(tx, ctx.workspaceId, testCase.id, ctx.userId);
    revisions.set(testCase.id, revision);
    return revision;
  }

  const releaseSpecs = [
    { key: "checkout", name: "Sample · Checkout launch", description: "Synthetic upcoming release with passing checkout/API evidence, an open payment regression, manual blockers, and a deliberately changed test definition.", status: "active", createdDaysAgo: 21, targetDaysAgo: -7 },
    { key: "mobile", name: "Sample · Mobile experience candidate", description: "Synthetic exploratory scope for mobile, signup, and cross-release API acceptance. Several scenarios still need execution or review.", status: "draft", createdDaysAgo: 9, targetDaysAgo: -21 },
    { key: "accounts", name: "Sample · Previous account release", description: "Synthetic completed sign-off showing preserved manual execution history and fully passing release-specific requirements.", status: "released", createdDaysAgo: 45, targetDaysAgo: 21 },
    { key: "archive", name: "Sample · Archived smoke baseline", description: "Synthetic historical cycle retained for inspection. Archived scope does not participate in current release approval.", status: "archived", createdDaysAgo: 75, targetDaysAgo: 60 },
  ];
  for (const spec of releaseSpecs) {
    const id = ctx.id(`release:${spec.key}`);
    const existing = await tx.release.findUnique({ where: { id } });
    if (existing && existing.workspaceId !== ctx.workspaceId) throw new Error("Sample release identifier belongs to another workspace.");
    const release = await tx.release.upsert({
      where: { id },
      create: { id, workspaceId: ctx.workspaceId, userId: ctx.userId, name: spec.name, description: spec.description, status: spec.status, targetDate: date(spec.targetDaysAgo), createdAt: date(spec.createdDaysAgo), updatedAt: date(Math.max(0.2, spec.targetDaysAgo)) },
      update: {},
    });
    releases[spec.key] = release.id;
    counts.releases += 1;
    if (!existing) created.releases += 1;
  }

  const planSpecs: PlanSpec[] = [
    {
      key: "checkout-acceptance", release: "checkout", name: "Sample · Checkout acceptance", status: "active", suite: "regression", selectedDaysAgo: 14, completedDaysAgo: 1,
      description: "Synthetic release evidence: successful login and checkout, one payment failure, and a passed manual cart check. Run links retain their canonical quality verdicts.",
      cases: [
        { key: "login", status: "passed", assignee: "qa", run: "loginPass", notes: "Sample evidence: login completed and the account dashboard was visible." },
        { key: "checkout", status: "passed", assignee: "qa", run: "checkoutPass", notes: "Sample evidence: the seeded checkout run completed with its required quality checks." },
        { key: "payment", status: "failed", assignee: "engineer", run: "paymentFailed", notes: "Sample regression: cart state was lost after a declined payment. Inspect the linked run, failure cluster, and native issue trace." },
        { key: "cart", status: "passed", assignee: "qa", notes: "Sample manual check: changing quantities recalculated subtotal, shipping, and the final total correctly." },
      ],
    },
    {
      key: "manual-review", release: "checkout", name: "Sample · Guided manual acceptance", status: "active", selectedDaysAgo: 14, completedDaysAgo: 0.5,
      description: "Synthetic guided execution examples covering pass, blocked, skipped, untested, and stale outcomes. Every saved result includes the frozen case definition and observations.",
      cases: [
        { key: "manual", status: "passed", assignee: "qa", notes: "Sample manual acceptance: the receipt and confirmation reference matched the synthetic order." },
        { key: "keyboard", status: "passed", assignee: "qa", notes: "Sample keyboard check: focus progressed in the expected order and the final action worked without a pointer." },
        { key: "a11y", status: "blocked", assignee: "engineer", notes: "Sample blocker: the screen-reader test fixture needs its synthetic catalog content restored before review can continue." },
        { key: "refund", status: "skipped", assignee: "qa", notes: "Sample scope decision: refund handling is intentionally deferred to the next payment-provider test window." },
        { key: "emptyCart", status: "untested", notes: "Sample queue: no execution has been recorded for the empty-cart scenario in this release." },
        { key: "stale", status: "passed", assignee: "qa", notes: "Sample historical evidence for the original acceptance wording. The source case is changed after this snapshot to demonstrate stale coverage." },
      ],
    },
    {
      key: "regression-recovery", release: "checkout", name: "Sample · Regression recovery & API checks", status: "active", suite: "api", selectedDaysAgo: 14, completedDaysAgo: 0.25,
      description: "Synthetic evidence linking a recovered flaky search run and passing API checks. An inventory contract scenario remains untested.",
      cases: [
        { key: "search", status: "passed", assignee: "engineer", run: "searchFlakyRoot", notes: "Sample recovery: the first search attempt failed and its retry passed. The run chain preserves both attempts and any related defect." },
        { key: "ordersApi", status: "passed", assignee: "engineer", run: "apiPass", notes: "Sample API evidence: the seeded request assertions and response contract passed." },
        { key: "inventoryApi", status: "untested", assignee: "engineer", notes: "Sample queue: inventory edge cases have not been executed in this release scope." },
      ],
    },
    {
      key: "mobile-exploration", release: "mobile", name: "Sample · Mobile exploratory cycle", status: "draft", suite: "mobile", selectedDaysAgo: 7, completedDaysAgo: 0.75,
      description: "Synthetic next-release cycle with a blocked device check, untested profile flow, signup retest, and a draft acceptance case.",
      cases: [
        { key: "mobile", status: "blocked", assignee: "qa", notes: "Sample blocker: the target device fixture does not yet expose the full delivery-address form." },
        { key: "profile", status: "untested", assignee: "qa", notes: "Sample queue: profile editing awaits mobile viewport verification." },
        { key: "signup", status: "retest", assignee: "engineer", notes: "Sample retest: acceptance wording was clarified; collect new signup evidence for this cycle." },
        { key: "draft", status: "untested", notes: "Sample draft: review the acceptance details before assigning this scenario." },
      ],
    },
    {
      key: "previous-signoff", release: "accounts", name: "Sample · Account release sign-off", status: "completed", suite: "smoke", selectedDaysAgo: 38, completedDaysAgo: 22,
      description: "Synthetic completed cycle. All frozen cases and active requirements pass; earlier blocked attempts remain visible in execution history.",
      cases: [
        { key: "login", status: "passed", assignee: "qa", notes: "Sample sign-off: existing customers could sign in and reach their account overview." },
        { key: "profile", status: "passed", assignee: "engineer", notes: "Sample sign-off: profile changes persisted and the confirmation message was visible." },
        { key: "keyboard", status: "passed", assignee: "qa", notes: "Sample sign-off: account controls were reachable and usable with the keyboard." },
      ],
    },
    {
      key: "archived-baseline", release: "archive", name: "Sample · Archived storefront baseline", status: "archived", suite: "smoke", selectedDaysAgo: 70, completedDaysAgo: 61,
      description: "Synthetic archived manual cycle for inspecting preserved evidence without adding a current release gate.",
      cases: [
        { key: "cart", status: "passed", assignee: "qa", notes: "Sample historical check: the original cart totals matched the expected fixture values." },
        { key: "manual", status: "passed", assignee: "qa", notes: "Sample historical check: the manual acceptance steps passed in the baseline cycle." },
        { key: "archived", status: "passed", assignee: "engineer", notes: "Sample historical check: this source case is archived, while its selected definition and results remain inspectable." },
      ],
    },
  ];

  for (const spec of planSpecs) {
    const id = ctx.id(`plan:${spec.key}`);
    const existing = await tx.testPlan.findUnique({ where: { id } });
    if (existing && existing.workspaceId !== ctx.workspaceId) throw new Error("Sample plan identifier belongs to another workspace.");
    const plan = await tx.testPlan.upsert({
      where: { id },
      create: { id, workspaceId: ctx.workspaceId, userId: ctx.userId, releaseId: required(releases, spec.release, "release"), suiteId: spec.suite ? required(ctx.suites, spec.suite, "suite") : null, name: spec.name, description: spec.description, status: spec.status, createdAt: date(spec.selectedDaysAgo), updatedAt: date(spec.completedDaysAgo) },
      update: {},
    });
    plans[spec.key] = plan.id;
    counts.plans += 1;
    if (!existing) created.plans += 1;

    for (const sample of spec.cases) {
      const source = required(ctx.cases, sample.key, "case");
      const existingCase = await tx.testPlanCase.findUnique({ where: { testPlanId_testCaseId: { testPlanId: plan.id, testCaseId: source.id } } });
      const revision = existingCase
        ? { id: existingCase.testCaseRevisionId, definitionSnapshot: existingCase.definitionSnapshot, definitionHash: existingCase.definitionHash }
        : await revisionFor(sample.key);
      const runId = sample.run ? required(ctx.runs, sample.run, "run") : null;
      const run = runId ? await tx.run.findFirst({ where: { id: runId, workspaceId: ctx.workspaceId }, select: { id: true, flowId: true, status: true, createdAt: true, finishedAt: true } }) : null;
      if (runId && !run) throw new Error(`Sample run "${sample.run}" is unavailable in this workspace.`);
      if (run && !["passed", "failed", "error"].includes(run.status)) throw new Error("Release fixtures can only refer to terminal seeded runs.");
      if (run && (!source.flowKey || required(ctx.flows, source.flowKey, "flow").id !== run.flowId)) throw new Error(`Sample run "${sample.run}" does not match case "${sample.key}".`);
      const selectedAt = run ? new Date(Math.min(date(spec.selectedDaysAgo).getTime(), run.createdAt.getTime() - 3_600_000)) : date(spec.selectedDaysAgo);
      const completedAt = ["untested", "retest"].includes(sample.status) ? null : run?.finishedAt || (run ? run.createdAt : date(spec.completedDaysAgo));
      const snapshot = revision.definitionSnapshot;
      const steps = manualSteps(snapshot, sample.status);
      const evidence = sample.status === "passed" && !sample.run && sample.key !== "stale" ? screenshotEvidence : [];
      const entry = await tx.testPlanCase.upsert({
        where: { testPlanId_testCaseId: { testPlanId: plan.id, testCaseId: source.id } },
        create: { id: ctx.id(`plan-case:${spec.key}:${sample.key}`), testPlanId: plan.id, testCaseId: source.id, testCaseRevisionId: revision.id, definitionSnapshot: snapshot, definitionHash: revision.definitionHash, status: sample.status, assigneeId: sample.assignee ? ctx.members[sample.assignee] : null, notes: sample.notes, evidence: JSON.stringify(evidence), stepResults: JSON.stringify(steps), runId, createdAt: selectedAt, updatedAt: completedAt || selectedAt, completedAt },
        update: {},
      });
      counts.planCases += 1;
      if (!existingCase) created.planCases += 1;

      // Preserve original snapshot/result rows if the sample was already
      // seeded, including after the deliberately stale source was revised.
      if (sample.status === "untested") continue;
      const history = sample.status === "passed" && !sample.run ? [
        { key: "initial", status: "blocked" as const, notes: "Sample earlier attempt: the synthetic test fixture was unavailable. This result is retained after the successful retest.", at: new Date((completedAt || selectedAt).getTime() - 86_400_000), userId: ctx.members.engineer, evidence: [] as string[], stepResults: manualSteps(entry.definitionSnapshot, "blocked") },
        { key: "verified", status: sample.status, notes: sample.notes, at: completedAt || selectedAt, userId: sample.assignee ? ctx.members[sample.assignee] : ctx.userId, evidence, stepResults: manualSteps(entry.definitionSnapshot, sample.status) },
      ] : [
        { key: "recorded", status: sample.status, notes: sample.notes, at: completedAt || selectedAt, userId: sample.assignee ? ctx.members[sample.assignee] : ctx.userId, evidence, stepResults: manualSteps(entry.definitionSnapshot, sample.status) },
      ];
      for (const result of history) {
        const resultId = ctx.id(`plan-result:${spec.key}:${sample.key}:${result.key}`);
        const existingResult = await tx.testPlanCaseResult.findUnique({ where: { id: resultId }, select: { id: true } });
        await tx.testPlanCaseResult.upsert({ where: { id: resultId }, create: { id: resultId, testPlanCaseId: entry.id, userId: result.userId, definitionHash: entry.definitionHash, status: result.status, notes: result.notes, evidence: JSON.stringify(result.evidence), stepResults: JSON.stringify(result.stepResults), runId, createdAt: result.at }, update: {} });
        counts.planCaseResults += 1;
        if (!existingResult) created.planCaseResults += 1;
      }
    }
  }

  const requirementSpecs: RequirementSpec[] = [
    { key: "checkout", code: "SAMPLE-REL-001", release: "checkout", title: "Customers can submit a complete checkout", description: "Sample passing coverage linked to the current release's captured checkout run.", cases: ["checkout"] },
    { key: "payment", code: "SAMPLE-REL-002", release: "checkout", title: "A declined payment preserves the shopping cart", description: "Sample failed coverage. Follow the run evidence through its failure cluster and any linked native issue.", cases: ["payment"] },
    { key: "manual-keyboard", code: "SAMPLE-REL-003", release: "checkout", title: "Manual acceptance works with keyboard-only navigation", description: "Sample multi-case acceptance criterion: both reviewed manual scenarios must pass in this release.", cases: ["manual", "keyboard"] },
    { key: "empty-cart", code: "SAMPLE-REL-004", release: "checkout", title: "An empty cart explains how to continue shopping", description: "Sample untested coverage: the case is in scope but has no execution result yet.", cases: ["emptyCart"] },
    { key: "stale", code: "SAMPLE-REL-005", release: "checkout", title: "Acceptance evidence matches the reviewed wording", description: "Sample stale coverage: the original reviewed case is frozen here, then its source wording is revised by the root sample loader.", cases: ["stale"] },
    { key: "uncovered", code: "SAMPLE-REL-006", release: "checkout", title: "Guest checkout preserves a recoverable basket", description: "Sample uncovered requirement: deliberately has no linked test case so the coverage gap is visible.", cases: [] },
    { key: "orders-api", code: "SAMPLE-REL-007", release: "checkout", title: "The orders API returns the expected response contract", description: "Sample passing API coverage, using the frozen API flow and its seeded terminal result.", cases: ["ordersApi"] },
    { key: "search-retry", code: "SAMPLE-REL-008", release: "checkout", title: "Product search recovers without hiding failure history", description: "Sample passing retry chain. The effective successful attempt and the earlier failure/issue trace remain available.", cases: ["search"] },
    { key: "mobile", code: "SAMPLE-REL-009", release: "mobile", title: "Mobile customers can enter a delivery address", description: "Sample blocked mobile criterion awaiting its synthetic device fixture.", cases: ["mobile"] },
    { key: "signup", code: "SAMPLE-REL-010", release: "mobile", title: "Signup acceptance wording has been reviewed and retested", description: "Sample draft requirement with a retest case, ready for the next exploratory cycle.", cases: ["signup"], status: "draft" },
    { key: "future-api", code: "SAMPLE-REL-011", release: "mobile", title: "The next release has its own verified orders API evidence", description: "Sample release isolation: a passing orders API result from the checkout release does not satisfy this future release.", cases: ["ordersApi"] },
    { key: "previous-login", code: "SAMPLE-REL-012", release: "accounts", title: "Existing customers can access their accounts", description: "Sample historical passing sign-off, limited to the completed account-release cycle.", cases: ["login"] },
    { key: "previous-profile", code: "SAMPLE-REL-013", release: "accounts", title: "Profile changes persist with a visible confirmation", description: "Sample historical passing manual evidence with earlier blocked attempts preserved.", cases: ["profile"] },
    { key: "previous-keyboard", code: "SAMPLE-REL-014", release: "accounts", title: "Account controls support keyboard navigation", description: "Sample archived acceptance criterion. Its coverage history remains inspectable without blocking current approval.", cases: ["keyboard"], status: "archived" },
  ];
  for (const spec of requirementSpecs) {
    const id = ctx.id(`requirement:${spec.key}`);
    const conflictingKey = await tx.requirement.findUnique({ where: { workspaceId_key: { workspaceId: ctx.workspaceId, key: spec.code } }, select: { id: true } });
    if (conflictingKey && conflictingKey.id !== id) throw new Error(`Requirement key ${spec.code} already belongs to a non-sample record; no existing data was changed.`);
    const existing = await tx.requirement.findUnique({ where: { id } });
    if (existing && existing.workspaceId !== ctx.workspaceId) throw new Error("Sample requirement identifier belongs to another workspace.");
    const requirement = await tx.requirement.upsert({ where: { id }, create: { id, workspaceId: ctx.workspaceId, userId: ctx.userId, key: spec.code, title: spec.title, description: spec.description, releaseId: required(releases, spec.release, "release"), status: spec.status || "active", createdAt: date(spec.release === "accounts" ? 37 : 13), updatedAt: date(spec.release === "accounts" ? 22 : 0.5) }, update: {} });
    requirements[spec.key] = requirement.id;
    counts.requirements += 1;
    if (!existing) created.requirements += 1;
    for (const caseKey of spec.cases) {
      const source = required(ctx.cases, caseKey, "case");
      const existingLink = await tx.requirementCase.findUnique({ where: { requirementId_testCaseId: { requirementId: requirement.id, testCaseId: source.id } } });
      if (!existingLink) {
        const revision = await revisionFor(caseKey);
        await tx.requirementCase.upsert({ where: { requirementId_testCaseId: { requirementId: requirement.id, testCaseId: source.id } }, create: { id: ctx.id(`requirement-case:${spec.key}:${caseKey}`), requirementId: requirement.id, testCaseId: source.id, testCaseRevisionId: revision.id, definitionHash: revision.definitionHash, definitionSnapshot: revision.definitionSnapshot, createdAt: date(spec.release === "accounts" ? 37 : 13) }, update: {} });
        created.requirementLinks += 1;
      }
      counts.requirementLinks += 1;
    }
  }

  return {
    releases, plans, requirements, counts, created,
    staleCaseId: required(ctx.cases, "stale", "case").id,
    stalePlanCaseId: ctx.id("plan-case:manual-review:stale"),
    staleRequirementId: required(requirements, "stale", "requirement"),
  };
}
