import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const directory = await mkdtemp(join(tmpdir(), "testimprint-team-"));
const database = join(directory, "fixture.db");
Object.assign(process.env, {
  DATABASE_URL: "file:" + database, AUTH_SECRET: randomUUID(), ENVIRONMENT_SECRET_KEY: randomUUID(),
  NODE_ENV: "test", RESEND_API_KEY: "", REDIS_URL: "", RUN_QUEUE_WORKER_DISABLED: "1", CHECKPOINT_DISABLE: "1",
});
const originalFetch = globalThis.fetch;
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
  const { hashOpaqueToken } = await import("../src/server/connector-auth.ts");

  async function member(name, role, team) {
    const { id: userId } = await prisma.user.create({
      data: { email: name + "@example.test", password: "", workspace: name },
    });
    const workspaceId = team ?? (await prisma.workspace.create({ data: { name, slug: name, ownerId: userId } })).id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role } });
    return { userId, workspaceId, token: await createSessionToken(userId, workspaceId) };
  }
  async function apiKey(actor, scope) {
    const token = "qvk_" + randomUUID();
    await prisma.apiKey.create({ data: {
      name: scope, prefix: token.slice(0, 8), userId: actor.userId, workspaceId: actor.workspaceId,
      scopes: JSON.stringify([scope]), tokenHash: hashOpaqueToken(token),
    } });
    return token;
  }
  const owner = await member("owner", "owner");
  const team = owner.workspaceId;
  const editor = await member("editor", "editor", team);
  const viewer = await member("viewer", "viewer", team);
  const other = await member("other", "owner");
  globalThis.fetch = async () => { throw new Error("External requests disabled"); };
  const admin = await member("admin", "admin", team);
  const { getCurrentTestCaseDefinition } = await import("../src/server/definitions.ts");
  const { sendDueReports, reportText } = await import("../src/server/studio/reporting.ts");
  const { applyDirectoryRules, directoryGroups } = await import("../src/server/studio/directory.ts");
  const actor = { workspaceId: team, userId: owner.userId };
  const otherActor = { workspaceId: other.workspaceId, userId: other.userId };
  const oneDay = 86400000;
  const plus = ms => new Date(Date.now() + ms);
  const lookup = id => prisma.labRecord.findUniqueOrThrow({ where: { id } });
  const person = userId => prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: team, userId } });
  const governance = "/api/governance";

  async function request(path, body, user = owner, expected = 200, pin = user?.workspaceId) {
    const headers = { "Content-Type": "application/json" };
    if (user?.token) headers.Cookie = "session=" + user.token;
    if (typeof user === "string") headers.Authorization = "Bearer " + user;
    if (pin) headers["X-Workspace"] = pin;
    const res = await app.request(path.startsWith("/") ? path : "/api/team-studio" + (path ? "/" + path : ""), {
      method: body === undefined ? "GET" : "POST", headers, body: JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, expected, path + " " + text.slice(0, 300));
    if (path === "/api/briefs/read" && expected === 200) assert.match(res.headers.get("cache-control"), /no-store/);
    return JSON.parse(text);
  }

  // Session-only access, workspace pinning and per-member layout revision.
  await request("", undefined, null, 401);
  await request("", undefined, await apiKey(owner, "read"), 403, team);
  await request(governance, undefined, await apiKey(owner, "read"), 403, team);
  await request(governance, undefined, editor, 403);
  await request(governance, undefined, owner, 409, null);
  const layout = [{ name: "Upcoming deadlines", width: 3 }];
  await request("layout", { version: 0, layout }, viewer, 409, other.workspaceId);
  await request("layout", { version: 0, layout: [...layout, ...layout] }, viewer, 400);
  await request("layout", { version: 0, layout }, viewer);
  await request("layout", { version: 0, layout }, viewer, 409);
  assert.deepEqual((await request("", undefined, viewer)).layout, layout);
  assert.equal((await request("")).layoutVersion, 0);
  await request("layout", { version: 1, layout }, viewer);
  assert.equal((await request("", undefined, viewer)).layoutVersion, 2);

  const release = await prisma.release.create({ data: { ...actor, name: "April @everyone\n<Release>", description: "private-release-notes" } });
  const releaseId = release.id;
  await prisma.requirement.create({ data: { ...actor, releaseId, key: "QA1", title: "private requirement" } });
  const plan = await prisma.testPlan.create({ data: { ...actor, releaseId, name: "Scope" } });
  const extra = await prisma.testPlan.create({ data: { ...actor, name: "Other open plan" } });
  const cases = [];
  for (const status of ["failed", "blocked", "retest", "untested", "passed", "passed"]) {
    const row = await prisma.testCase.create({ data: { ...actor, title: "private-case-" + cases.length } });
    const { definitionSnapshot, definitionHash } = await getCurrentTestCaseDefinition(prisma, team, row.id);
    const frozen = { testCaseId: row.id, definitionSnapshot, definitionHash, notes: "private-test-notes" };
    cases.push(await prisma.testPlanCase.create({ data: { ...frozen, testPlanId: plan.id, status } }));
    if (cases.length === 1) await prisma.testPlanCase.create({ data: { ...frozen, testPlanId: extra.id, assigneeId: editor.userId } });
  }
  await prisma.testCase.update({ where: { id: cases[5].testCaseId }, data: { title: "Changed after plan froze" } });
  const foreignCase = await prisma.testCase.create({ data: { ...otherActor, title: "Foreign case" } });
  const task = {
    name: "Review", status: "Backlog",
    data: { caseId: cases[0].testCaseId, assigneeId: editor.userId, priority: "medium", due: "2027-04-10" },
  };
  await request("tasks", task, viewer, 403);
  await request("tasks", { ...task, data: { ...task.data, caseId: foreignCase.id } }, editor, 404);
  await request("tasks", { ...task, data: { ...task.data, assigneeId: other.userId } }, editor, 400);
  const item = await request("tasks", task, editor, 201);
  const moved = { ...task, id: item.id, version: 1, status: "In progress" };
  await request("tasks", moved, editor);
  await request("tasks", moved, editor, 409);
  assert.equal((await request("")).tasks[0].status, "In progress");
  assert.deepEqual((await request("", undefined, other)).tasks, []);

  // Balance includes existing work on other plans. Completed cases stay alone.
  const draft = { planId: plan.id, people: [editor.userId, admin.userId] };
  await request("balance", draft, viewer, 403);
  await request("balance", draft, other, 404);
  for (const rejected of [viewer.userId, other.userId, editor.userId]) {
    await request("balance", { ...draft, people: [editor.userId, rejected] }, editor, 409);
  }
  const initial = await request("balance", draft, editor);
  assert.equal(initial.people.find(p => p.id === editor.userId).load, 1);
  assert.equal(initial.people.reduce((n, p) => n + p.add, 0), 4);
  const assigned = () => prisma.testPlanCase.findMany({ where: { testPlanId: plan.id, assigneeId: { not: null } } });
  assert.equal((await assigned()).length, 0);
  await prisma.testPlanCase.update({ where: { id: cases[0].id }, data: { assigneeId: editor.userId } });
  await request("balance", { ...draft, revision: initial.revision }, editor, 409);
  const fresh = await request("balance", draft, editor);
  await request("balance", { ...draft, revision: fresh.revision }, editor);
  const distributed = await assigned();
  assert.equal(distributed.length, 4);
  assert(distributed.every(row => row.status !== "passed"));
  assert.equal(distributed.find(row => row.id === cases[0].id).assigneeId, editor.userId);
  const loads = (await request("")).members.filter(m => draft.people.includes(m.id)).map(m => m.load);
  assert.deepEqual(loads.sort(), [2, 3]);
  await request("balance", { ...draft, revision: fresh.revision }, editor, 409);
  await prisma.testPlan.update({ where: { id: extra.id }, data: { status: "completed" } });
  await request("balance", { ...draft, planId: extra.id }, editor, 409);

  const scorePath = "score/" + releaseId;
  await request(scorePath, undefined, other, 404);
  const score = await request(scorePath);
  assert.equal(score.plans[0].passed, 1);
  assert.equal(score.gaps[0].key, "QA1");
  assert.deepEqual([score.card.passed, score.card.failed, score.card.stale, score.card.blocked, score.card.other], [1, 1, 1, 1, 2]);
  assert.equal(score.card.total, 6);
  assert.equal(score.card.ready, false);
  assert(!/[@<>]/.test(reportText(score.card)));

  // Stakeholders see an immutable aggregate. The public secret is never in the DB or list responses.
  const share = { releaseId, days: 3 };
  await request("share", share, viewer, 403);
  await request("share", share, other, 404);
  await request("share", { ...share, days: 31 }, editor, 400);
  const link = await request("share", share, editor, 201);
  assert(!(await lookup(link.id)).data.includes(link.token));
  assert(!JSON.stringify(await request(scorePath)).includes(link.token));
  const read = (input, expected = 200) => request("/api/briefs/read", input, null, expected);
  const card = await read(link);
  assert.equal(card.total, 6);
  assert(!JSON.stringify(card).includes("private"));
  await prisma.release.update({ where: { id: releaseId }, data: { name: "New release name" } });
  assert.deepEqual(await read(link), card);
  await read({ ...link, token: "0".repeat(64) }, 404);
  await request("revoke", { id: link.id }, viewer, 404);
  await request("revoke", { id: link.id }, other, 404);
  await request("revoke", { id: link.id }, editor);
  await read(link, 404);
  const expired = await request("share", share, owner, 201);
  await prisma.labRecord.update({ where: { id: expired.id }, data: { expiresAt: plus(-1000) } });
  await read(expired, 404);

  // Test dispatch via dependency injection only. The sender never contacts an integration.
  const destination = { name: "Stub", secret: "private-secret", url: "https://stub.test/private", type: "generic" };
  const target = await prisma.integration.create({ data: { ...actor, ...destination } });
  const mail = await prisma.integration.create({ data: { ...actor, ...destination, type: "email", url: "example@example.test" } });
  const foreign = await prisma.integration.create({ data: { ...otherActor, ...destination } });
  const schedule = { releaseId, target: target.id, days: 7, start: plus(60000).toISOString() };
  await request("reports", schedule, editor, 403);
  await request("reports", { ...schedule, target: foreign.id }, admin, 404);
  await request("reports", { ...schedule, target: mail.id }, admin, 409);
  await request("reports", { ...schedule, start: plus(-60000).toISOString() }, admin, 400);
  const subscription = await request("reports", schedule, admin, 201);
  const visible = await request(scorePath, undefined, admin);
  assert.equal(visible.destinations.length, 2);
  assert(!JSON.stringify(visible.destinations).includes("private"));
  const hidden = await request(scorePath, undefined, viewer);
  assert.deepEqual(hidden.destinations, []);
  assert.deepEqual(hidden.items, []);
  const deliveries = [];
  const sender = async (recipient, summary) => deliveries.push({ id: recipient.id, summary });
  const now = plus(120000);
  await sendDueReports(new Date(), sender);
  assert.equal(deliveries.length, 0);
  await Promise.all([sendDueReports(now, sender), sendDueReports(now, sender)]);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].id, target.id);
  assert.equal(deliveries[0].summary.title, "New release name");
  assert.equal((await lookup(subscription.id)).expiresAt.getTime(), Date.parse(schedule.start) + 7 * oneDay);
  await prisma.integration.update({ where: { id: target.id }, data: { url: "https://changed.test" } });
  await sendDueReports(plus(8 * oneDay), sender);
  assert.equal((await lookup(subscription.id)).status, "paused");
  assert.equal(deliveries.length, 1);
  await request("revoke", { id: subscription.id }, editor, 404);
  await request("revoke", { id: subscription.id }, admin);
  const failed = await request("reports", schedule, admin, 201);
  await sendDueReports(now, async () => { throw new Error("sensitive-failure"); });
  assert.equal((await lookup(failed.id)).status, "paused");
  assert(!(await lookup(failed.id)).data.includes("sensitive-failure"));
  const removed = await request("reports", schedule, admin, 201);
  const adminId = (await person(admin.userId)).id;
  await prisma.workspaceMember.update({ where: { id: adminId }, data: { permissionOverrides: '{"integrations:manage":false}' } });
  await sendDueReports(now, sender);
  assert.equal((await lookup(removed.id)).status, "paused");
  assert.equal(deliveries.length, 1);
  assert.equal(await prisma.auditEvent.count({ where: { workspaceId: team, action: "release.report.sent" } }), 1);
  assert.equal(await prisma.auditEvent.count({ where: { workspaceId: team, action: "release.report.paused" } }), 3);

  // Governance is scoped to the active workspace. Administrators cannot create
  // projects or alter the owner's directory mappings.
  const before = await request(governance);
  assert.equal(before.usage.cases, cases.length);
  assert.equal(before.version, 0);
  assert.deepEqual(before.limits, { cases: 0, days: 0, storageMiB: 0 });
  assert.equal(before.members.length, 3);
  const trimmed = await request(governance, undefined, admin);
  assert.deepEqual(trimmed.members, []);
  assert.deepEqual(trimmed.connections, []);
  const project = { name: "Scoped project", members: [{ userId: editor.userId, role: "viewer" }] };
  const projects = governance + "/projects";
  await request(projects, project, admin, 403);
  await request(projects, { ...project, members: [{ userId: other.userId, role: "editor" }] }, owner, 409);
  await request(projects, { ...project, members: project.members.concat(project.members) }, owner, 409);
  await request(projects, { ...project, members: [{ userId: owner.userId, role: "viewer" }] }, owner, 409);
  const newProject = await request(projects, project, owner, 201);
  const assignedRoles = await prisma.workspaceMember.findMany({ where: { workspaceId: newProject.id } });
  assert.equal(assignedRoles.length, 2);
  assert.equal(assignedRoles.find(row => row.userId === editor.userId).role, "viewer");
  assert.equal(assignedRoles.find(row => row.userId === owner.userId).role, "owner");
  assert.equal((await person(editor.userId)).role, "editor");
  assert.equal((await request(governance)).projects[0].people, 2);
  assert.deepEqual((await request(governance, undefined, other)).projects, []);

  const oidc = { kind: "oidc", name: "Synthetic directory", clientSecretEncrypted: "private-directory-credentials" };
  const connection = await prisma.ssoConnection.create({ data: { ...oidc, workspaceId: team } });
  const elsewhere = await prisma.ssoConnection.create({ data: { ...oidc, workspaceId: other.workspaceId } });
  const directoryPath = governance + "/directory";
  const rules = [{ group: "QA", role: "editor" }, { group: "Ops", role: "admin" }, { group: "Review", role: "viewer" }];
  const policy = { connectionId: connection.id, version: 0, rules };
  await request(directoryPath, policy, admin, 403);
  await request(directoryPath, { ...policy, connectionId: elsewhere.id }, owner, 409);
  await request(directoryPath, { ...policy, rules: [...rules, rules[0]] }, owner, 400);
  await request(directoryPath, { ...policy, rules: [{ group: "QA", role: "owner" }] }, owner, 400);
  await request(directoryPath, policy);
  await request(directoryPath, policy, owner, 409);
  const configured = await request(governance);
  assert.deepEqual(configured.connections[0].rules, rules);
  assert(!JSON.stringify(configured).includes("private-directory-credentials"));
  assert.deepEqual(directoryGroups("QA"), ["QA"]);
  assert.deepEqual(directoryGroups(["QA", 10]), []);
  assert.deepEqual(directoryGroups(Array(501).fill("QA")), []);
  const apply = (userId, groups, id = connection.id) =>
    prisma.$transaction(tx => applyDirectoryRules(tx, team, id, userId, directoryGroups(groups)));
  await apply(owner.userId, ["Review"]);
  assert.equal((await person(owner.userId)).role, "owner");
  await apply(admin.userId, ["Review"], elsewhere.id);
  assert.equal((await person(admin.userId)).role, "admin");
  await prisma.workspaceOwnershipTransfer.create({ data: {
    workspaceId: team, ownerId: owner.userId, recipientId: admin.userId, expiresAt: plus(oneDay),
  } });
  await apply(admin.userId, ["QA", "Ops"]);
  const mapped = await person(admin.userId);
  assert.equal(mapped.role, "editor");
  assert.equal(mapped.permissionOverrides, "{}");
  assert.equal(await prisma.workspaceOwnershipTransfer.count({ where: { workspaceId: team } }), 0);
  await apply(admin.userId, ["QA", "Ops"]);
  assert.equal(await prisma.auditEvent.count({ where: { workspaceId: team, action: "directory.role.applied" } }), 1);
  await apply(admin.userId, ["QA", "Review"]);
  assert.equal((await person(admin.userId)).role, "viewer");
  await apply(admin.userId, ["Ops"]);
  assert.equal((await person(admin.userId)).role, "admin");
  await apply(admin.userId, ["qa"]);
  assert.equal((await person(admin.userId)).role, "viewer");
  await request(directoryPath, { ...policy, version: 1, rules: [] });
  await apply(admin.userId, ["Ops"]);
  assert.equal((await person(admin.userId)).role, "viewer");

  // Use the actual migrated SQLite connection, including writes outside HTTP.
  const limitsPath = governance + "/limits";
  const limits = { version: 0, cases: cases.length + 1, storageMiB: 1, days: 2 };
  await request(limitsPath, limits, editor, 403);
  await request(limitsPath, { ...limits, days: -1 }, owner, 400);
  await request(limitsPath, limits);
  await request(limitsPath, limits, owner, 409);
  await request("/api/test-cases", { title: "At quota" }, editor, 201);
  await request("/api/test-cases", { title: "Exceeds quota" }, editor, 409);
  await assert.rejects(prisma.testCase.create({ data: { ...actor, title: "Direct write over quota" } }));
  assert.equal(await prisma.testCase.count({ where: { workspaceId: team } }), limits.cases);
  await request("/api/test-cases", { title: "Different workspace" }, other, 201);
  await request(limitsPath, { ...limits, version: 1, cases: 1 });
  assert.equal((await request(governance)).usage.cases, limits.cases);
  const artifact = (size, expiresAt, workspaceId = team) => prisma.artifact.create({ data: {
    key: randomUUID(), category: "evidence", mimeType: "text/plain", byteSize: size, expiresAt, workspaceId,
  } });
  const getArtifact = id => prisma.artifact.findUniqueOrThrow({ where: { id } });
  const later = plus(30 * oneDay);
  const soon = plus(60000);
  const saved = await artifact(1048574, later);
  const permanent = await artifact(1, null);
  const short = await artifact(1, soon);
  const deadline = (await getArtifact(saved.id)).expiresAt;
  assert(Math.abs(deadline.getTime() - plus(2 * oneDay).getTime()) < 5000);
  assert.equal((await getArtifact(permanent.id)).expiresAt, null);
  assert.deepEqual((await getArtifact(short.id)).expiresAt, soon);
  await assert.rejects(artifact(1, later));
  await assert.rejects(prisma.artifact.update({ where: { id: saved.id }, data: { byteSize: 1048575 } }));
  await prisma.artifact.update({ where: { id: short.id }, data: { expiresAt: later } });
  assert(Math.abs((await getArtifact(short.id)).expiresAt.getTime() - plus(2 * oneDay).getTime()) < 5000);
  const foreignFile = await artifact(2097152, later, other.workspaceId);
  assert.deepEqual((await getArtifact(foreignFile.id)).expiresAt, later);
  const usage = (await request(governance)).usage;
  assert.deepEqual(usage, { bytes: 1048576, cases: limits.cases, artifacts: 3, expiring: 2 });
  await request(limitsPath, { version: 2, cases: 0, storageMiB: 0, days: 0 });
  const unlimited = await artifact(2097152, later);
  assert.deepEqual((await getArtifact(unlimited.id)).expiresAt, later);
  await request("/api/test-cases", { title: "Limit disabled" }, editor, 201);

  // Audit filtering is scoped, cursor-based and omits raw metadata.
  const audit = governance + "/audit";
  const changes = await request(audit + "?type=policy&actor=" + owner.userId + "&action=studio.limits.updated");
  assert.equal(changes.rows.length, 3);
  assert(changes.rows.every(row => !("metadata" in row) && row.actorId === owner.userId));
  await request(audit + "?before=" + changes.rows[0].id, undefined, other, 409);
  await request(audit, undefined, viewer, 403);
  const stamp = new Date();
  await prisma.auditEvent.createMany({ data: Array.from({ length: 105 }, () => ({
    workspaceId: team, action: "fixture.audit", targetType: "fixture", metadata: "private-metadata", createdAt: stamp,
  })) });
  const page = await request(audit + "?action=fixture.audit");
  assert.equal(page.more, true);
  assert.equal(page.rows.length, 100);
  const next = await request(audit + "?action=fixture.audit&before=" + page.rows[99].id);
  assert.equal(next.more, false);
  assert.equal(new Set([...page.rows, ...next.rows].map(row => row.id)).size, 105);
  assert(!JSON.stringify(page).includes("private-metadata"));
  console.log("Team studio passed for sessions, layout, tasks, workload balancing, reporting, revocation, governance, directory roles, quota triggers and audit.");
} finally {
  globalThis.fetch = originalFetch;
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
