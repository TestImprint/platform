import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
const directory = await mkdtemp(join(tmpdir(), "testimprint-projects-"));
const database = join(directory, "projects.db");
Object.assign(process.env, {
  DATABASE_URL: `file:${database}`,
  AUTH_SECRET: "projects-test-auth-secret",
  ENVIRONMENT_SECRET_KEY: "projects-test-encryption-key",
  NODE_ENV: "test",
  RUN_QUEUE_WORKER_DISABLED: "1",
  REDIS_URL: "",
  RESEND_API_KEY: "",
});
await writeFile(database, "");
const migrated = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], {
  env: process.env,
  encoding: "utf8",
});
assert.equal(migrated.status, 0, migrated.stderr || migrated.stdout);
const { prisma } = await import("../src/server/db.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const { app } = await import("../src/server/app.ts");
try {
  const owner = await prisma.user.create({
    data: { email: "owner@release.test", password: "unused", workspace: "Release" },
  });
  const viewer = await prisma.user.create({
    data: { email: "viewer@release.test", password: "unused", workspace: "Release" },
  });
  const editor = await prisma.user.create({
    data: { email: "editor@release.test", password: "unused", workspace: "Release" },
  });
  const outsider = await prisma.user.create({
    data: { email: "outsider@release.test", password: "unused", workspace: "Other" },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Release", slug: "release-test", ownerId: owner.id },
  });
  const other = await prisma.workspace.create({
    data: { name: "Other", slug: "release-other", ownerId: outsider.id },
  });
  await prisma.workspaceMember.createMany({
    data: [
      { workspaceId: workspace.id, userId: owner.id, role: "owner" },
      { workspaceId: workspace.id, userId: viewer.id, role: "viewer" },
      { workspaceId: workspace.id, userId: editor.id, role: "editor" },
      { workspaceId: other.id, userId: outsider.id, role: "owner" },
    ],
  });
  const tokens = {
    owner: await createSessionToken(owner.id, workspace.id),
    viewer: await createSessionToken(viewer.id, workspace.id),
    editor: await createSessionToken(editor.id, workspace.id),
    outsider: await createSessionToken(outsider.id, other.id),
  };
  async function request(path, method = "GET", body, identity = "owner") {
    const response = await app.request(path, {
      method,
      headers: {
        ...(identity ? { Authorization: `Bearer ${tokens[identity]}` } : {}),
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null };
  }
  async function successful(path, method = "GET", body, identity = "owner") {
    const result = await request(path, method, body, identity);
    assert(
      result.status >= 200 && result.status < 300,
      `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
    );
    return result.data;
  }
  const project = async (name, actor) => (await successful("/api/projects", "POST", { name }, actor)).project;
  const a = await project("  Checkout  ", "editor");
  const b = await project("Orders");
  const c = await project("Inventory");
  const foreign = await project("Checkout", "outsider");
  const actor = { workspaceId: workspace.id, userId: owner.id };
  assert.equal(a.name, "Checkout");
  assert.equal((await request("/api/projects", "POST", { name: "  cHeckOUT " })).status, 409);
  assert.equal((await request("/api/projects", "POST", { name: "Viewer" }, "viewer")).status, 403);
  assert.equal((await request("/api/projects", "GET", undefined, null)).status, 401);
  assert.equal((await successful("/api/projects", "GET", undefined, "viewer")).projects.length, 3);
  assert.equal((await request("/api/projects/" + foreign.id, "PATCH", { name: "Other" })).status, 404);
  assert.equal((await request("/api/projects/" + foreign.id, "DELETE")).status, 404);
  assert.equal((await request("/api/projects/" + b.id, "PATCH", { name: "checkout" })).status, 409);
  for (const path of [
    "flows",
    "runs",
    "suites",
    "test-cases",
    "test-plan-templates",
    "releases",
    "requirements",
    "quality/clusters",
    "runs/analytics",
    "runs/history",
  ]) {
    assert.equal((await request("/api/" + path + "?projectId=" + foreign.id)).status, 404, path);
  }
  const suite = await successful("/api/suites", "POST", { name: "Smoke", projectId: a.id });
  const flow = await successful("/api/flows", "POST", { name: "Pay", suiteId: suite.id, steps: [] });
  assert.equal(flow.projectId, a.id);
  const second = await successful("/api/flows", "POST", {
    name: "Ship",
    projectId: c.id,
    suiteId: suite.id,
    steps: [],
  });
  const unassigned = await successful("/api/flows", "POST", { name: "Unknown", steps: [] });
  const linked = await successful("/api/test-cases/from-flow/" + flow.id, "POST");
  const another = await successful("/api/test-cases", "POST", { title: "Other", flowId: flow.id, projectId: c.id });
  assert.equal((await successful("/api/test-cases/" + linked.id)).projectId, a.id);
  assert.equal((await request("/api/flows/" + flow.id, "PATCH", { projectId: foreign.id })).status, 404);
  const definition = await prisma.definitionRevision.findMany({
    where: { workspaceId: workspace.id },
    orderBy: { id: "asc" },
  });
  assert(definition.length);
  const cluster = await prisma.failureCluster.create({
    data: { workspaceId: workspace.id, title: "Fails", signature: "cluster1", occurrences: 2 },
  });
  const base = {
    ...actor,
    status: "failed",
    targetUrl: "https://example.test",
    visualReviewStatus: "pending",
    failureClusterId: cluster.id,
  };
  const run = await prisma.run.create({ data: { ...base, flowId: second.id, suiteId: suite.id } });
  await prisma.run.create({ data: { ...base, flowId: unassigned.id } });
  for (const projectId of [a.id, c.id, "none"]) {
    const query = "?projectId=" + projectId;
    const rows = await successful("/api/runs" + query);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id === run.id, projectId !== "none");
    assert.equal((await successful("/api/runs/history" + query)).counts.failed, 1);
    assert.equal((await successful("/api/runs/analytics" + query))[0].failed, 1);
    assert.equal((await successful("/api/quality/visual-reviews" + query)).items.length, 1);
    const inbox = await successful("/api/quality/clusters" + query + "&counts=true");
    assert.equal(inbox.counts.open, 1);
    assert.equal(inbox.items[0].occurrences, 1);
    assert.equal(inbox.items[0].runs.length, 1);
    assert.equal((await successful("/api/flows" + query + "&view=library")).length, 1);
  }
  const move = { projectId: b.id, suiteIds: [suite.id], includeSuiteTests: true, includeLinkedCases: true };
  const path = "/api/projects/move";
  assert.equal((await request(path, "POST", move, "viewer")).status, 403);
  assert.equal((await request(path, "POST", { ...move, flowIds: Array(500).fill(flow.id) })).status, 400);
  assert.equal((await request(path, "POST", { ...move, flowIds: [flow.id, "missing"] })).status, 404);
  assert.equal((await request(path, "POST", { ...move, projectId: foreign.id })).status, 404);
  await prisma.workspaceMember.updateMany({
    where: { userId: editor.id },
    data: { permissionOverrides: JSON.stringify({ "cases:write": false }) },
  });
  assert.equal((await request(path, "POST", move, "editor")).status, 403);
  assert.equal((await request("/api/projects/" + a.id, "DELETE", undefined, "editor")).status, 403);
  assert.equal((await successful("/api/suites/" + suite.id)).projectId, a.id);
  assert.deepEqual(await successful(path, "POST", move), {
    moved: { tests: 1, suites: 1, testCases: 1, releases: 0, requirements: 0 },
    skipped: { tests: 1, testCases: 1 },
  });
  assert.equal((await successful("/api/test-cases?projectId=" + c.id))[0].id, another.id);
  assert.equal((await successful("/api/runs/history?projectId=" + a.id)).total, 0);
  assert.equal((await successful("/api/runs/history?projectId=" + b.id)).total, 1);
  assert.equal((await successful("/api/quality/clusters?counts=true&projectId=" + a.id)).counts.open, 0);
  assert.equal((await successful("/api/case-library?projectId=" + b.id)).cases[0].id, linked.id);
  await successful("/api/flows/" + flow.id, "PATCH", { projectId: null });
  await successful("/api/test-cases/" + linked.id, "PATCH", { projectId: null });
  assert.deepEqual(
    await prisma.definitionRevision.findMany({ where: { workspaceId: workspace.id }, orderBy: { id: "asc" } }),
    definition,
  );
  assert.equal(await prisma.auditEvent.count({ where: { action: "project.move" } }), 5);
  const release = await prisma.release.create({
    data: { ...actor, name: "Locked", status: "released", projectId: b.id },
  });
  const requirement = await prisma.requirement.create({
    data: { ...actor, key: "REQ-1", title: "Pay", releaseId: release.id },
  });
  await successful("/api/releases/" + release.id, "PATCH", { projectId: c.id }, "editor");
  await successful("/api/requirements/" + requirement.id, "PATCH", { projectId: c.id }, "editor");
  assert.equal((await successful("/api/releases?projectId=" + c.id))[0].status, "released");
  assert.equal(
    (await request("/api/releases/" + release.id, "PATCH", { projectId: b.id, name: "Change locked" })).status,
    409,
  );
  const search = await successful("/api/platform-workbench/search?q=Checkout");
  assert(
    search.items.some(
      (item) => item.kind === "Project" && item.id === a.id && item.href.endsWith("?project=" + a.id),
    ),
  );
  assert(!search.items.some((item) => item.id === foreign.id));
  const importCases = "/api/test-cases/io/import";
  const payload = {
    sourceType: "testimprint-json",
    replaceMatching: true,
    fileContent: JSON.stringify([{ title: "Import me", externalId: "sample-id" }, { title: "Shared title" }]),
  };
  assert.equal((await successful(importCases, "POST", { ...payload, targetProjectId: a.id })).created, 2);
  const imported = await successful(importCases, "POST", { ...payload, targetProjectId: b.id });
  assert.equal(imported.created, 1);
  assert.equal(imported.moved, 1);
  assert.equal((await successful(importCases, "POST", payload)).moved, 0);
  assert.equal((await request(importCases, "POST", { ...payload, targetProjectId: foreign.id })).status, 404);
  assert.equal((await successful("/api/test-cases?search=Import&projectId=" + b.id)).length, 1);
  await prisma.testCase.createMany({
    data: Array.from({ length: 62 }, (_, index) => ({
      ...actor,
      projectId: b.id,
      title: "Results " + index,
      tags: '["payments"]',
      status: "active",
      priority: "high",
    })),
  });
  const filtered = "/api/test-cases?search=Results&tag=payments&priority=high&status=active&projectId=" + b.id;
  const page1 = await successful(filtered);
  const page2 = await successful(filtered + "&offset=50");
  assert.equal(page1.length, 50);
  assert.equal(page2.length, 12);
  assert.equal(new Set([...page1, ...page2].map((item) => item.id)).size, 62);
  assert.equal((await successful("/api/test-cases/coverage?projectId=" + b.id)).total, 62);
  const removed = await successful("/api/projects/" + c.id, "DELETE");
  assert.equal(removed.moved.requirements, 1);
  assert.equal((await successful("/api/flows/" + second.id)).projectId, null);
  assert.equal((await successful("/api/projects")).unassigned.tests, 3);
  assert.equal((await successful("/api/runs")).length, 2);

  // One preview covers the whole selection, including more cases than /move can accept.
  const assign = "/api/projects/assign-unassigned";
  const selection = { projectId: a.id, kinds: ["tests", "testCases"] };
  const unassignedCases = (await successful("/api/projects")).unassigned.testCases;
  await prisma.testCase.createMany({
    data: Array.from({ length: 838 - unassignedCases }, (_, i) => ({ ...actor, title: "Unassigned " + i })),
  });
  const foreignCase = await prisma.testCase.create({
    data: { workspaceId: other.id, userId: outsider.id, title: "Other workspace" },
  });
  await successful("/api/suites", "POST", { name: "Unsorted suite" });
  const audit = { workspaceId: workspace.id, action: "project.move" };
  const auditBefore = await prisma.auditEvent.count({ where: audit });
  const definitionsBefore = await prisma.definitionRevision.findMany({
    where: { workspaceId: workspace.id }, orderBy: { id: "asc" },
  });
  for (const invalid of [
    { projectId: null }, { projectId: " " }, { kinds: [] }, { kinds: ["flows"] }, { kinds: ["tests", "tests"] },
    { revision: "invalid" }, { revision: null }, { includeSuiteTests: true },
  ]) {
    assert.equal((await request(assign, "POST", { ...selection, ...invalid })).status, 400);
  }
  assert.equal((await request(assign, "POST", selection, null)).status, 401);
  assert.equal((await request(assign, "POST", selection, "viewer")).status, 403);
  assert.equal((await request(assign, "POST", selection, "editor")).status, 403);
  assert.equal((await request(assign, "POST", { ...selection, kinds: ["tests"] }, "editor")).status, 200);
  assert.equal((await request(assign, "POST", { ...selection, projectId: foreign.id })).status, 404);
  const before = await successful("/api/projects");
  const preview = await successful(assign, "POST", selection);
  assert.deepEqual(preview.counts, { tests: 3, suites: 0, testCases: 838, releases: 0, requirements: 0, testPlanTemplates: 0 });
  assert.match(preview.revision, /^[0-9a-f]{64}$/);
  const confirm = { ...selection, revision: preview.revision };
  assert.equal((await request(assign, "POST", confirm, "editor")).status, 403);
  assert.equal((await request(assign, "POST", confirm, "outsider")).status, 404);
  assert.equal((await request(assign, "POST", { ...confirm, projectId: foreign.id }, "outsider")).status, 409);
  assert.equal((await request(assign, "POST", { ...confirm, projectId: b.id })).status, 409);
  assert.equal((await request(assign, "POST", { ...confirm, kinds: ["testCases"] })).status, 409);
  assert.deepEqual(await successful("/api/projects"), before);

  // Replacing one ID with another must invalidate the preview even at the same count.
  await prisma.testCase.update({ where: { id: linked.id }, data: { projectId: b.id } });
  await prisma.testCase.update({ where: { id: page1[0].id }, data: { projectId: null } });
  assert.equal((await request(assign, "POST", confirm)).status, 409);
  assert.deepEqual((await successful("/api/projects")).unassigned, before.unassigned);
  assert.equal(await prisma.auditEvent.count({ where: audit }), auditBefore);
  const refreshed = await successful(assign, "POST", selection);
  assert.deepEqual(refreshed.counts, preview.counts);
  assert.notEqual(refreshed.revision, preview.revision);
  const retry = { ...selection, kinds: ["testCases", "tests"], revision: refreshed.revision };

  // Simulate a short write after the case batches. Rows and audit events must roll back together.
  await prisma.$executeRaw`CREATE TRIGGER skip_flow_assignment BEFORE UPDATE OF projectId ON "Flow"
    BEGIN SELECT RAISE(IGNORE); END`;
  assert.equal((await request(assign, "POST", retry)).status, 409);
  assert.deepEqual((await successful("/api/projects")).unassigned, before.unassigned);
  assert.equal(await prisma.auditEvent.count({ where: audit }), auditBefore);
  await prisma.$executeRaw`DROP TRIGGER skip_flow_assignment`;

  await prisma.$executeRaw`CREATE TRIGGER skip_assignment_audit BEFORE INSERT ON "AuditEvent"
    WHEN NEW.targetType = 'flow' BEGIN SELECT RAISE(IGNORE); END`;
  assert.equal((await request(assign, "POST", retry)).status, 500);
  assert.deepEqual((await successful("/api/projects")).unassigned, before.unassigned);
  assert.equal(await prisma.auditEvent.count({ where: audit }), auditBefore);
  await prisma.$executeRaw`DROP TRIGGER skip_assignment_audit`;

  assert.deepEqual(await successful(assign, "POST", retry), { moved: preview.counts });
  assert.equal((await request(assign, "POST", retry)).status, 409);
  assert.equal((await prisma.testCase.findUniqueOrThrow({ where: { id: linked.id } })).projectId, b.id);
  assert.equal((await prisma.testCase.findUniqueOrThrow({ where: { id: page1[0].id } })).projectId, a.id);
  assert.equal((await prisma.testCase.findUniqueOrThrow({ where: { id: foreignCase.id } })).projectId, null);
  assert.equal(await prisma.auditEvent.count({ where: audit }), auditBefore + 841);
  const events = await prisma.auditEvent.findMany({
    where: { ...audit, actorId: owner.id, metadata: JSON.stringify({ fromProjectId: null, toProjectId: a.id }) },
  });
  assert.equal(new Set(events.filter(event => event.targetType === "test-case").map(event => event.targetId)).size, 838);
  assert.equal(new Set(events.filter(event => event.targetType === "flow").map(event => event.targetId)).size, 3);

  const planning = { projectId: b.id, kinds: ["suites", "releases", "requirements"] };
  const remaining = { tests: 0, suites: 1, testCases: 0, releases: 1, requirements: 1, testPlanTemplates: 0 };
  assert.deepEqual((await successful("/api/projects")).unassigned, remaining);
  const pending = await successful(assign, "POST", planning, "editor");
  await prisma.workspaceMember.updateMany({
    where: { userId: editor.id },
    data: { permissionOverrides: JSON.stringify({ "planning:write": false }) },
  });
  const finish = { ...planning, revision: pending.revision };
  assert.equal((await request(assign, "POST", finish, "editor")).status, 403);
  assert.deepEqual((await successful("/api/projects")).unassigned, remaining);
  assert.deepEqual(await successful(assign, "POST", finish), { moved: remaining });
  const empty = { tests: 0, suites: 0, testCases: 0, releases: 0, requirements: 0, testPlanTemplates: 0 };
  assert.deepEqual((await successful("/api/projects")).unassigned, empty);
  assert.equal((await successful("/api/releases?projectId=" + b.id))[0].status, "released");
  assert.deepEqual(
    await prisma.definitionRevision.findMany({ where: { workspaceId: workspace.id }, orderBy: { id: "asc" } }),
    definitionsBefore,
  );

  // A template alone makes a project nonempty and requires planning permission to unassign it.
  const destination = await project("Regression packs");
  const template = await successful("/api/test-plan-templates", "POST", {
    name: "Checkout", cases: [{ testCaseId: linked.id, assigneeId: owner.id }],
  });
  await successful("/api/test-plan-templates", "POST", {
    name: "Other workspace", cases: [{ testCaseId: foreignCase.id, assigneeId: null }],
  }, "outsider");
  const templateCounts = { ...empty, testPlanTemplates: 1 };
  const templates = { projectId: destination.id, kinds: ["testPlanTemplates"] };
  assert.deepEqual((await successful("/api/projects")).unassigned, templateCounts);
  assert.deepEqual((await successful(assign, "POST", { ...templates, kinds: Object.keys(empty) })).counts, templateCounts);
  assert.equal((await request(assign, "POST", templates, "editor")).status, 403);
  const templatePreview = await successful(assign, "POST", templates);
  assert.deepEqual(templatePreview.counts, templateCounts);
  const apply = { ...templates, revision: templatePreview.revision };
  assert.equal((await request(assign, "POST", apply, "editor")).status, 403);
  assert.deepEqual(await successful(assign, "POST", apply), { moved: templateCounts });
  assert.equal((await request(assign, "POST", apply)).status, 409);
  const assigned = await successful("/api/projects");
  assert.deepEqual(assigned.unassigned, empty);
  assert.deepEqual(assigned.projects.find(item => item.id === destination.id).counts, templateCounts);
  assert.equal(await prisma.auditEvent.count({
    where: { ...audit, actorId: owner.id, targetType: "test-plan-template", targetId: template.id,
      metadata: JSON.stringify({ fromProjectId: null, toProjectId: destination.id }) },
  }), 1);
  const destinationPath = "/api/projects/" + destination.id;
  assert.equal((await request(destinationPath, "DELETE", undefined, "editor")).status, 403);
  assert.deepEqual(await successful(destinationPath, "DELETE"), { moved: templateCounts });
  assert.deepEqual((await successful("/api/projects")).unassigned, templateCounts);
  const preserved = await successful("/api/test-plan-templates/" + template.id);
  assert.equal(preserved.projectId, null);
  assert.deepEqual(preserved.cases, template.cases);

  await prisma.testCase.createMany({
    data: Array.from({ length: 10_001 }, (_, i) => ({ ...actor, title: "Limit " + i })),
  });
  assert.equal((await request(assign, "POST", selection)).status, 400);
  assert.equal((await successful("/api/projects")).unassigned.testCases, 10_001);
  console.log(
    "Projects passed workspace, roles, atomic moves, bulk assignment, run scopes, frozen definitions and locked releases.",
  );
} finally {
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
