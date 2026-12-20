import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { withAssertionFixture } from "./fixtures/assertion-fixture.mjs";
import { normalizeAssertion } from "../src/lib/runner/assertions.ts";

const fixture = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end("<body style='height:500px'><div class='errors'>Declined</div><div hidden>secret order confirmation</div></body>");
});
try {
  await withAssertionFixture(async ({ prisma, workspace, actor, request, legacy }) => {
    const normalized = normalizeAssertion(legacy);
    // Exercise a frozen, pre-fix revision through the real queue and browser
    // worker. The runner must persist the failed step and a failed verdict even
    // though the current editable flow has a different definition.
    await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
    const address = "http://127.0.0.1:" + fixture.address().port;
    const { claimNextRun } = await import("../src/server/run-queue.ts");
    const { getQualityVerdict } = await import("../src/server/quality-verdict.ts");
    const frozen = await prisma.flow.create({ data: {
      ...actor, name: "Legacy worker fixture", source: "ai", steps: JSON.stringify([legacy]), stepCount: 1,
    } });
    await prisma.qualityPolicy.upsert({
      where: { workspaceId: workspace.id }, create: { workspaceId: workspace.id, retryLimit: 0 }, update: { retryLimit: 0 },
    });
    const pending = await request("flows/" + frozen.id + "/run", { targetUrl: address }, 201);
    await prisma.flow.update({ where: { id: frozen.id }, data: { steps: JSON.stringify([{ ...normalized, value: "Declined" }]) } });
    const claim = await claimNextRun(prisma, pending.id);
    assert(claim);
    const worker = spawn(process.execPath, ["--import", "tsx", "src/lib/runner/execute.ts", pending.id], {
      env: { ...process.env, TESTIMPRINT_RUN_CLAIM_TOKEN: claim.token }, timeout: 90_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let logs = "";
    for (const stream of [worker.stdout, worker.stderr]) stream.on("data", (chunk) => { logs += chunk; });
    const exit = await new Promise((resolve, reject) => { worker.once("close", resolve); worker.once("error", reject); });
    assert.equal(exit, 0, logs);
    const result = await prisma.run.findUniqueOrThrow({ where: { id: pending.id }, include: { stepResults: true } });
    assert.equal(result.status, "failed", logs);
    assert(result.qualityFinalizedAt);
    assert.equal(result.stepResults.length, 1);
    assert.equal(result.stepResults[0].stepId, legacy.id);
    assert.equal(result.stepResults[0].status, "failed");
    assert.equal(result.stepResults[0].healedSelector, null);
    assert.match(result.stepResults[0].errorMessage, /did not contain the expected text/);
    assert.equal(JSON.parse(result.executionDefinition).steps[0].action, "assertion");
    assert.equal((await getQualityVerdict(workspace.id, pending.id)).status, "failed");

    console.log("Queued Chromium replay preserved the frozen definition, failed step and final failed verdict.");
  });
} finally {
  fixture.closeAllConnections();
  if (fixture.listening) await new Promise((resolve) => fixture.close(resolve));
}
