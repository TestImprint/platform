import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = await mkdtemp(join(tmpdir(), "testimprint-ai-studio-"));
const database = join(folder, "test.db");
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(),
  ENVIRONMENT_SECRET_KEY: randomUUID(), ENVIRONMENT_SECRET_KEY_ID: "default", ENVIRONMENT_SECRET_KEYRING: "{}",
  RUN_QUEUE_WORKER_DISABLED: "1", REDIS_URL: "", CHECKPOINT_DISABLE: "1",
  AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "", AI_MODEL: "", AI_BASE_URL: "https://unused.example.invalid",
  OLLAMA_BASE_URL: "", OLLAMA_API_KEY: "fake-operator-key",
});
const originalFetch = globalThis.fetch;
const calls = [];
const sample = { instruction: "Open basket", expectedResult: "Total" };
const replies = {
  ConnectionTest: { status: "ok" },
  RunAnswer: { answer: "The step timed out.", evidence: ["Step 1 exceeded its timeout."], nextStep: "Check timing. password=private-output" },
  RequirementsToTests: { cases: [{ title: "Empty basket", steps: [sample] }], warnings: [] },
  ManualPreview: { steps: [sample], warnings: [] },
  CoverageGaps: { gaps: [{ title: "Negative count", reason: "Only the basket total is covered", related: [1, 2, 999] }] },
  ManualToAutomation: { steps: [
    { action: "click", label: "Basket", value: null },
    { action: "fill", label: "Field", value: "1" },
    { action: "expectText", label: "Total", value: null },
  ], warnings: [] },
};
let fail = false, estimate = false;
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({ url: String(url), body });
  assert.equal(new Headers(init.headers).get("Authorization"), "Bearer fake-operator-key");
  if (fail) return Response.json({ error: { message: "fake-operator-key" } }, { status: 401 });
  const reply = replies[body.response_format.json_schema.name];
  assert.ok(reply, body.response_format.json_schema.name);
  return Response.json({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }],
    usage: estimate ? undefined : { prompt_tokens: 20, completion_tokens: 10 } });
};

let prisma;
try {
  await writeFile(database, "");
  const migration = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    env: process.env, encoding: "utf8",
  });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  ({ prisma } = await import("../src/server/db.ts"));
  const { app } = await import("../src/server/app.ts");
  const { createSessionToken } = await import("../src/server/auth.ts");
  async function member(name, team, permissions = {}) {
    const { id: userId } = await prisma.user.create({ data: { email: name + "@example.test", password: "", workspace: name } });
    const workspaceId = team ?? (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: {
      userId, workspaceId, role: team ? "viewer" : "owner", permissionOverrides: JSON.stringify(permissions),
    } });
    return { userId, workspaceId, token: await createSessionToken(userId, workspaceId) };
  }
  const owner = await member("owner");
  const { userId, workspaceId } = owner;
  const viewer = await member("viewer", workspaceId);
  const editor = await member("writer", workspaceId, { "cases:write": true });
  const other = await member("other");

  async function request(actor, path, method = "GET", body, expected = 200) {
    const response = await app.request("/api/" + path, {
      method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + actor.token },
      body: JSON.stringify(body),
    });
    const raw = await response.text();
    assert.ok(!raw.includes("fake-operator-key"));
    assert.equal(response.status, expected, path + " " + raw.slice(0, 250));
    return JSON.parse(raw);
  }
  const settings = (data, code) => request(owner, "ai/settings", "PUT", data, code);
  const stamp = { workspaceId, provider: "ollama", model: "demo-local:1b" };
  await settings(stamp, 400);
  process.env.OLLAMA_BASE_URL = "http://mock.invalid:11434";
  await settings({ ...stamp, baseURL: "http://unapproved.invalid" }, 400);
  await settings({ ...stamp, apiKey: "workspace-key-rejected" }, 400);
  assert.equal((await settings(stamp)).localAvailable, true);
  assert.equal(calls.length, 0);
  await request(owner, "ai/settings/test", "POST", stamp);
  assert.equal(calls[0].url, "http://mock.invalid:11434/v1/chat/completions");
  const usage = () => request(viewer, "ai-studio/usage");
  const budget = (version, data, expected, actor = owner) =>
    request(actor, "ai-studio/budget", "PUT", { workspaceId, version, budget: data }, expected);
  const preview = (data, expected = 200, actor = editor) =>
    request(actor, "ai-studio/preview", "POST", { ...stamp, ...data }, expected);
  assert.deepEqual((await usage()).rows, []);
  const item = await prisma.testCase.create({ data: {
    userId, workspaceId, title: "Basket", externalId: "qase:SHOP:1", qaseCaseId: 1,
    description: "private-description", steps: { create: [{ position: 0, instruction: "Open basket\nData: private-fixture", expectedResult: "Total" }] },
  } });
  const foreign = await prisma.testCase.create({ data: {
    userId: other.userId, workspaceId: other.workspaceId, title: "other-workspace-content",
  } });
  const cleanup = { task: "cleanup", id: item.id };
  const spec = { task: "spec", specification: "Validate basket limits for private-recipient@example.test" };
  await request(viewer, "ai-studio/sources", "GET", undefined, 403);
  assert.equal((await request(editor, "ai-studio/sources")).cases.length, 1);
  await preview(cleanup, 403, viewer);
  await preview({ ...cleanup, id: foreign.id }, 404);
  await preview({ ...cleanup, model: "stale" }, 409);
  await preview({ ...cleanup, workspaceId: other.workspaceId }, 409);
  await preview({ ...spec, specification: "a".repeat(16_001) }, 400);
  await preview({ ...spec, task: "gaps", search: "unmatched" }, 422);
  assert.equal(calls.length, 1);
  const cleaned = await preview(cleanup);
  assert.deepEqual(cleaned.proposed.steps, [sample]);
  assert.equal(cleaned.original.id, item.id);
  assert.equal((await preview(spec)).cases[0].title, "Empty basket");
  const gaps = await preview({ ...spec, task: "gaps", search: "Basket" });
  assert.deepEqual(gaps.gaps[0].relatedIds, [item.id]);
  assert.equal(gaps.total, 1);
  for (const [language, ext] of [["Playwright", ".spec.ts"], ["Pytest", ".py"], [".NET", ".cs"]]) {
    const proposal = await preview({ ...cleanup, task: "automation", language });
    assert.ok(proposal.filename.endsWith(ext));
    assert.ok(proposal.source.includes("TEST_URL"));
    assert.ok(proposal.source.includes("Total"));
  }
  assert.doesNotMatch(JSON.stringify(calls), /private-|other-workspace-content|fake-operator-key/);
  assert.deepEqual(await prisma.testCase.findUnique({ where: { id: item.id } }), item);
  assert.equal(await prisma.testCase.count({ where: { workspaceId } }), 1);
  const draft = await request(editor, "test-cases", "POST", { ...cleaned.proposed, workspaceId, status: "draft" }, 201);
  assert.notEqual(draft.id, item.id);
  const saved = await prisma.testCase.findUnique({ where: { id: draft.id } });
  assert.equal(saved.qaseCaseId, null);
  assert.equal(saved.status, "draft");
  const report = await usage();
  assert.equal(report.rows[0].requests, 6);
  assert.equal(report.rows[0].input, 120);
  assert.equal(report.rows[0].output, 60);
  assert.equal(report.rows[0].unpriced, 6);
  const limited = { tokenLimit: 100, dollarLimit: 0, rates: {} };
  await budget(0, limited, 403, editor);
  await budget(0, limited);
  await budget(0, limited, 409);
  await preview(spec, 409);
  await budget(1, { tokenLimit: 0, dollarLimit: 5, rates: {} });
  await preview(spec, 409);
  const rated = { tokenLimit: 0, dollarLimit: 0.00001, rates: { ollama: { input: 1, output: 2 } } };
  await budget(2, rated);
  await preview(spec, 409);
  assert.equal(calls.length, 7);
  await budget(3, { ...rated, dollarLimit: 1 });
  await preview(spec);
  assert.equal((await usage()).rows[0].dollars, 0.00004);
  estimate = true;
  await preview(spec);
  fail = true;
  await preview(spec, 502);
  const totals = await usage();
  assert.equal(totals.rows[0].estimated, 1);
  assert.equal(totals.rows[0].failures, 1);
  assert.equal(totals.reserved, 0);
  assert.deepEqual((await request(other, "ai-studio/usage")).rows, []);
  fail = false;
  estimate = false;
  const reviewer = await member("reviewer", workspaceId, { "runs:review": true });
  const flow = await prisma.flow.create({ data: { workspaceId, userId, name: "Basket private-flow", steps: "[]" } });
  const runData = { workspaceId, userId, flowId: flow.id, targetUrl: "https://private-site.example.test", parameters: "private-params" };
  const failed = await prisma.run.create({ data: {
    ...runData, status: "failed", duration: 2500, stepResults: { create: [
      { stepIndex: 0, stepId: "x", action: "click", selector: "private-id", status: "failed", errorMessage: "Timeout waiting for private-node" },
      { stepIndex: 1, stepId: "y", action: "private-action", selector: "", status: "failed", errorMessage: "private-description" },
    ] },
  } });
  const passed = await prisma.run.create({ data: { ...runData, status: "passed" } });
  const pending = await prisma.run.create({ data: { ...runData, status: "pending" } });
  const runPreview = (data, expected = 200, actor = reviewer) =>
    request(actor, "ai-studio/run-preview", "POST", { ...stamp, task: "failure", id: failed.id, question: "Why? token=private-question", ...data }, expected);
  await request(editor, "ai-studio/runs", "GET", undefined, 403);
  assert.equal((await request(other, "ai-studio/runs")).runs.length, 0);
  assert.equal((await request(reviewer, "ai-studio/runs")).runs.length, 2);
  const runList = await request(reviewer, "ai-studio/runs?task=failure&search=Basket");
  assert.deepEqual(runList.runs.map(r => r.id), [failed.id]);
  assert.doesNotMatch(JSON.stringify(runList), /private-site|private-node|private-params/);
  const before = calls.length;
  await runPreview({}, 403, editor);
  await runPreview({ workspaceId: other.workspaceId }, 404, other);
  await runPreview({ workspaceId: other.workspaceId }, 409);
  await runPreview({ model: "different" }, 409);
  await runPreview({ id: passed.id }, 422);
  await runPreview({ task: "summary", id: pending.id }, 422);
  await runPreview({ question: "a".repeat(2001) }, 400);
  await budget(4, limited);
  await runPreview({}, 409);
  assert.equal(calls.length, before);
  await budget(5, { ...rated, dollarLimit: 1 });
  const answer = await runPreview({});
  assert.doesNotMatch(JSON.stringify(answer), /private-output/);
  assert.equal(answer.answer, replies.RunAnswer.answer);
  const evidence = JSON.parse(calls.at(-1).body.messages.at(-1).content);
  assert.deepEqual(evidence.stepCounts, { failed: 2 });
  assert.equal(evidence.failures[0].category, "timeout");
  assert.equal(evidence.failures[1].action, "other");
  await runPreview({ task: "summary", id: passed.id, question: "" });
  assert.equal(calls.length, before + 2);
  assert.doesNotMatch(JSON.stringify(calls), /private-|fake-operator-key/);
  assert.equal(await prisma.runAnalysis.count(), 0);
  assert.equal((await usage()).rows[0].requests, totals.rows[0].requests + 2);
  console.log("Assistant run previews passed for reviewer overrides, failure evidence, summaries, isolation, budgets and private data.");
  console.log("AI Studio passed for scoped previews, local inference, redaction, independent drafts, three languages, coverage references, rates and monthly budgets.");
} finally {
  globalThis.fetch = originalFetch;
  await prisma?.$disconnect();
  await rm(folder, { recursive: true, force: true });
}
