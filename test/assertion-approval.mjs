import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { withAssertionFixture } from "./fixtures/assertion-fixture.mjs";

await withAssertionFixture(async ({ prisma, actor, request, database, legacy }) => {
  const targetUrl = "https://shop.test";
  const nav = { id: "nav", action: "navigate", url: targetUrl, selector: "body" };
  const click = { id: "click", action: "click", selector: "#checkout" };
  const zero = { id: "zero", action: "assert", assertion_type: "count", selector: ".errors", value: "0" };
  const makeGeneration = (steps, status = "succeeded") => prisma.flowGeneration.create({
    data: { ...actor, targetUrl, prompt: "Check checkout", status, steps: JSON.stringify(steps) },
  });
  const accept = (g, status) => request("flows/generations/" + g.id + "/accept", {}, status);
  const generation = await makeGeneration([nav, click, legacy]);
  const accepted = await accept(generation, 201);
  await accept(generation, 400);
  const read = () => prisma.flow.findUniqueOrThrow({ where: { id: accepted.flowId } });
  const flow = await read();
  const normalized = JSON.parse(flow.steps).at(-1);
  assert.equal(normalized.id, legacy.id);
  assert.equal(normalized.action, "assert");
  assert.equal(normalized.assertion_type, "text_contains");
  assert.equal(normalized.value, legacy.text_content);
  assert.equal((await prisma.flowGeneration.findUniqueOrThrow({ where: { id: generation.id } })).steps, generation.steps);
  const bad = [
    { ...legacy, text_content: "  " }, { ...legacy, assertion_type: "unknown" },
    { ...zero, value: "1extra" }, { ...zero, selector: "" }, { ...zero, assertion_type: "unknown" },
    { ...zero, action: "unrecognized" }, { ...zero, assertion_type: "url", value: "" },
  ];
  for (const invalid of bad) {
    await accept(await makeGeneration([nav, invalid]), 400);
    await request("flows", { name: "Invalid", steps: [invalid] }, 400);
    await request("flows/" + flow.id, { steps: [invalid] }, 400, "PATCH");
  }
  await request("flows/" + flow.id, { setupSteps: [bad[0]] }, 400, "PATCH");
  await request("flows/" + flow.id, { teardownSteps: [bad[1]] }, 400, "PATCH");
  await request("flows/" + flow.id, { steps: [{ id: "outer", action: "advanced", advanced: {
    kind: "branch", condition: { source: "element", operator: "exists", selector: "#checkout" },
    thenSteps: [bad[2]],
  } }] }, 400, "PATCH");
  await accept(await makeGeneration([nav]), 400);
  await accept(await makeGeneration([nav, { ...click, action: "js", value: "return true" }, legacy]), 400);
  await accept(await makeGeneration([nav, legacy, legacy]), 400);
  assert.equal(await prisma.flow.count(), 1);
  assert.equal((await read()).steps, flow.steps);
  await accept(await makeGeneration([nav], "cancelled"), 201);

  const run = await prisma.run.create({ data: { ...actor, flowId: flow.id, targetUrl,
    status: "passed", executionDefinition: JSON.stringify({ steps: [nav, click, legacy] }) } });
  const heal = (step) => prisma.healSuggestion.create({ data: { ...actor, flowId: flow.id, runId: run.id,
    stepIndex: 2, stepId: step.id, originalSelector: step.selector, suggestedSelector: "#wrong", confidence: 1, reasoning: "" } });
  const suggestion = await heal(legacy);
  await request("healing/" + suggestion.id, { action: "approve" }, 409, "PATCH");
  assert.equal((await read()).steps, flow.steps);
  await request("healing/" + suggestion.id, { action: "reject" }, 200, "PATCH");
  const eligible = await heal(click);
  await request("healing/" + eligible.id, { action: "approve" }, 200, "PATCH");
  assert.equal(JSON.parse((await read()).steps)[1].selector, "#wrong");

  const published = await request("flows", { name: "New", steps: [nav, zero, legacy] }, 201);
  const saved = await prisma.flow.findUniqueOrThrow({ where: { id: published.id } });
  assert.equal(JSON.parse(saved.steps)[2].value, legacy.text_content);

  const audit = spawnSync(process.execPath, ["--import", "tsx", "scripts/audit-assertions.mjs", database], { encoding: "utf8" });
  assert.equal(audit.status, 0, audit.stderr || audit.stdout);
  assert(!audit.stdout.includes(legacy.text_content));
  assert(!audit.stdout.includes(zero.selector));
  const report = JSON.parse(audit.stdout);
  assert(report.findings.some((row) => row.id === published.id && row.reasons.includes("zero-or-dynamic-count")));
  assert(report.findings.some((row) => row.id === run.id && row.reasons.includes("legacy-text-assertion")));
  assert(!report.findings.some((row) => row.id === flow.id), "canonical text assertions are clean");
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).executionDefinition, run.executionDefinition);
  console.log("Generation approval, flow validation, healing guards and read-only audit passed.");
});
