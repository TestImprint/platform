import assert from "node:assert/strict";
import { withAssertionFixture } from "./fixtures/assertion-fixture.mjs";
import { shareFixture } from "./fixtures/shared-results.mjs";

await withAssertionFixture(async ({ prisma, actor }) => {
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  const { matchingSteps } = await import("../src/server/run-comparison.ts");
  const { workspace, owner, guest, run, png, writeStepScreenshot } = await shareFixture(prisma);
  const viewer = await createSessionToken(guest.id, workspace.id);
  const foreign = await createSessionToken(actor.userId, actor.workspaceId);
  const path = "/api/runs/" + run.id + "/comparison";
  const get = (url, token = viewer) => app.request(url, { headers: { Cookie: "session=" + token } });
  const compare = async () => {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Cache-Control"), /no-store/);
    const data = await response.json();
    assert.doesNotMatch(JSON.stringify(data), /sensitive|secret|screenshotPath|\.png/);
    return data;
  };
  assert.equal((await app.request(path)).status, 401);
  assert.equal((await get(path, foreign)).status, 404);
  assert.equal((await compare()).available, false);

  const time = (offset) => new Date(run.createdAt.getTime() + offset);
  const create = (offset, data = {}) => prisma.run.create({ data: {
    workspaceId: workspace.id, userId: owner.id, flowId: run.flowId, targetUrl: run.targetUrl,
    environment: run.environment, duration: 10000, status: "passed",
    createdAt: time(offset), qualityFinalizedAt: time(offset + 1), finishedAt: time(offset + 1),
    ...data,
  } });
  const step = (stepIndex, stepId, action, duration, extras = {}) => ({
    stepIndex, stepId, action, status: "passed", selector: "#sensitive-field", duration, ...extras,
  });
  await create(-3000);
  const baseline = await create(-2000, { stepResults: { create: [
    step(0, "stage-2", "click", 300), step(1, "stage-1", "input", 1750), step(2, "stage-0", "navigate", 2000),
  ] } });
  const stored = await writeStepScreenshot(workspace.id, baseline.id, 0, png);
  await prisma.stepResult.updateMany({ where: { runId: baseline.id, stepIndex: 0 }, data: { screenshotPath: stored.relPath } });

  // Newer lookalikes must not displace the actual successful run.
  for (const mismatch of [
    { targetUrl: "https://sensitive.example.test/another" }, { browser: "webkit" }, { environment: "production" },
    { deviceProfileKey: "phone" }, { executionMode: "private" }, { matrixKey: "row-2" },
    { quarantined: true }, { qualityFinalizedAt: null }, { status: "failed" }, { visualReviewStatus: "pending" },
    { visualReviewStatus: "rejected" }, { ...actor },
  ]) await create(-1000, mismatch);
  const parent = await create(-900);
  await create(-800, { retryOfId: parent.id, attempt: 2, status: "failed" });
  await create(0);
  await create(1000);
  // Exercise pagination through failures of a required quality check.
  for (let i = 0; i < 21; i++) {
    await create(-700, { metrics: JSON.stringify({ required: true, budgetPassed: false }) });
  }
  const data = await compare();
  assert.equal(data.available, true);
  assert.equal(data.baselineRunId, baseline.id);
  assert.equal(data.durationDeltaMs, null, "a failed execution should not be treated as a full timing sample");
  assert.equal(data.regressionCount, 1);
  assert.equal(data.steps[0].baselineStepIndex, 2);
  assert.equal(data.steps[0].durationDeltaMs, 2300);
  assert.equal(data.steps[0].durationDeltaPercent, 115);
  assert.equal(data.steps[0].regression, true);
  assert.equal(data.steps[0].baselineImageUrl, null);
  assert.equal(data.steps[1].regression, false);
  assert.equal(data.steps[2].durationDeltaMs, null);
  assert.equal(data.steps[2].regression, false);
  for (const url of [data.steps[2].currentImageUrl, data.steps[2].baselineImageUrl]) {
    assert.deepEqual(Buffer.from(await (await get(url)).arrayBuffer()), png);
    assert.equal((await get(url, foreign)).status, 404);
  }

  await prisma.run.update({ where: { id: run.id }, data: { status: "passed" } });
  const setStep = (runId, stepIndex, fields) => prisma.stepResult.updateMany({ where: { runId, stepIndex }, data: fields });
  await setStep(run.id, 2, { status: "passed", duration: 750 });
  await setStep(baseline.id, 0, { duration: 500 });
  await setStep(baseline.id, 1, { duration: 1500 });
  const passed = await compare();
  assert.equal(passed.durationDeltaMs, 3200);
  assert.equal(passed.steps[2].regression, true, "both cutoffs inclusive");
  assert.equal(passed.steps[1].regression, false, "absolute change without relative change");
  await setStep(run.id, 2, { duration: 300 });
  await setStep(baseline.id, 0, { duration: 100 });
  await setStep(baseline.id, 1, { duration: null });
  await setStep(baseline.id, 2, { duration: 0 });
  const sparse = await compare();
  assert.equal(sparse.steps[0].durationDeltaPercent, null);
  assert.equal(sparse.steps[1].durationDeltaMs, null);
  assert.equal(sparse.regressionCount, 0, "relative change without absolute change");

  const sample = step(2, "cart", "click", 500);
  for (const mismatch of [
    [{ ...sample, stepId: "review" }], [{ ...sample, action: "input" }], [{ ...sample, selector: "different" }],
    [sample, { ...sample, stepIndex: 1 }], [sample, { ...sample, stepId: "order" }],
  ]) {
    assert.equal(matchingSteps([sample], mismatch).size, 0);
    assert.equal(matchingSteps(mismatch, [sample]).size, 0);
  }
  console.log("Run comparison passed with scoped quality verdicts, protected images, reordered steps and timing thresholds.");
});
