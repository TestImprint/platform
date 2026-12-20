import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const directory = await mkdtemp(join(tmpdir(), "testimprint-defects-"));
process.env.DATABASE_URL = `file:${join(directory, "test.db")}`;
process.env.AUTH_SECRET = "defects-test-auth-secret-at-least-thirty-two-characters";
process.env.ENVIRONMENT_SECRET_KEY = "defects-test-environment-secret-at-least-thirty-two";
process.env.PUBLIC_APP_URL = "https://qa.example.test";
process.env.NODE_ENV = "test";
await writeFile(join(directory, "test.db"), "");
const migrated = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], { env: process.env, encoding: "utf8" });
assert.equal(migrated.status, 0, migrated.stderr || migrated.stdout);
const { prisma } = await import("../src/server/db.ts");
const { createDefectService, DefectError } = await import("../src/server/defects.ts");
const { encryptSecret, decryptSecret } = await import("../src/server/secret-crypto.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const originalFetch = globalThis.fetch;
const requests = [];
const records = { github: new Map(), jira: new Map(), linear: new Map(), clickup: new Map() };
const clickUpList = {
  id: "901234567890", name: "Checkout QA", archived: false,
  statuses: [{ status: "To Do", type: "open" }, { status: "In Progress", type: "custom" }, { status: "Done", type: "done" }, { status: "Complete", type: "closed" }],
};
const clickUpToken = "pk_mock_personal_token";
const listPath = "/api/v2/list/901234567890";
let rejectClickUpCreate = false;
let invalidClickUpResponse = false;
let timeoutAfterCreate = false;
let hideSearchResult = false;
let rejectSearch = false;
let createCount = 0;
let reopenCount = 0;
const json = (value) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
const mockFetch = async (input, options = {}) => {
  const url = new URL(input);
  const body = options.body ? JSON.parse(options.body) : undefined;
  requests.push({ url: url.toString(), method: options.method || "GET", body, headers: options.headers });
  if (url.hostname === "api.clickup.com") {
    assert.equal(url.origin, "https://api.clickup.com");
    assert.equal(options.redirect, "error");
    assert(["defect-token-secret", clickUpToken].includes(options.headers.Authorization));
    assert(!url.href.includes(options.headers.Authorization));
    assert(!options.body?.includes(options.headers.Authorization));
    if (url.pathname === listPath && options.method === "GET") return json(clickUpList);
    if (url.pathname === `${listPath}/task` && options.method === "POST") {
      createCount++;
      if (rejectClickUpCreate) return new Response(`Rejected ${clickUpToken}`, { status: 403 });
      assert.match(body.name, /^\[QA\] Checkout failed/);
      assert.match(body.description, /\ntestimprint-defect-[a-f0-9-]+$/);
      assert.equal(body.check_required_custom_fields, true);
      const task = {
        id: `86a${records.clickup.size + 1}`, custom_id: `QA-${records.clickup.size + 1}`,
        list: { id: clickUpList.id }, status: clickUpList.statuses[0], description: body.description,
        url: `https://untrusted.example.test/${clickUpToken}`,
      };
      records.clickup.set(task.id, task);
      if (timeoutAfterCreate) { timeoutAfterCreate = false; throw new Error("Lost response after ClickUp created a task"); }
      if (invalidClickUpResponse) return json({ ...task, list: { id: "99" } });
      return json(task);
    }
    if (url.pathname === `${listPath}/task` && options.method === "GET") {
      assert.equal(url.searchParams.get("include_closed"), "true");
      assert(Number(url.searchParams.get("date_created_gt")) > 0);
      if (rejectSearch) return new Response(clickUpToken, { status: 500 });
      const [first, ...rest] = records.clickup.values();
      if (url.searchParams.get("page") === "0") return json({ tasks: [first], last_page: false });
      assert.equal(url.searchParams.get("page"), "1");
      return json({ tasks: hideSearchResult ? [] : rest, last_page: true });
    }
    const task = records.clickup.get(url.pathname.split("/").at(-1));
    assert(task && url.pathname === `/api/v2/task/${task.id}`, `Unexpected ClickUp request ${url}`);
    if (options.method === "PUT") {
      reopenCount++;
      assert.deepEqual(body, { status: "In Progress" });
      task.status = clickUpList.statuses[1];
    } else assert.equal(options.method, "GET");
    return json(task);
  }
  if (url.hostname === "api.github.com") {
    if (url.pathname === "/repos/acme/product") return json({ full_name: "acme/product", has_issues: true });
    if (url.pathname === "/search/issues") return rejectSearch ? new Response("Forbidden", { status: 403 }) : json({ items: hideSearchResult ? [] : [...records.github.values()] });
    if (url.pathname === "/repos/acme/product/issues" && options.method === "POST") {
      createCount++;
      await new Promise((done) => setTimeout(done, 15));
      const issue = { number: records.github.size + 1, html_url: `https://github.com/acme/product/issues/${records.github.size + 1}`, state: "open", body: body.body };
      records.github.set(String(issue.number), issue);
      if (timeoutAfterCreate) { timeoutAfterCreate = false; throw new Error("Simulated disconnect after tracker accepted request"); }
      return json(issue);
    }
    const issue = records.github.get(url.pathname.split("/").at(-1));
    assert(issue, `Unexpected GitHub request ${url}`);
    if (options.method === "PATCH") { issue.state = body.state; reopenCount++; }
    return json(issue);
  }
  if (url.hostname === "team.atlassian.net") {
    if (url.pathname === "/rest/api/3/project/QA") return json({ key: "QA", name: "Quality" });
    if (url.pathname === "/rest/api/3/search/jql") return json({ issues: [...records.jira.values()] });
    if (url.pathname === "/rest/api/3/issue" && options.method === "POST") {
      createCount++;
      assert.equal(body.fields.description.type, "doc");
      assert.equal(body.fields.description.version, 1);
      const issue = { id: "10001", key: "QA-1", fields: { status: { name: "Open", statusCategory: { key: "new" } } }, description: body.fields.description, labels: body.fields.labels };
      records.jira.set(issue.id, issue); return json(issue);
    }
    const issue = records.jira.get("10001");
    assert(issue, `Unexpected Jira request ${url}`);
    if (url.pathname.endsWith("/transitions")) {
      if (options.method === "POST") { assert.equal(body.transition.id, "42"); issue.fields.status = { name: "Reopened", statusCategory: { key: "new" } }; reopenCount++; return new Response(null, { status: 204 }); }
      return json({ transitions: [{ id: "42", to: { statusCategory: { key: "new" } } }] });
    }
    return json(issue);
  }
  if (url.hostname === "api.linear.app") {
    const { query, variables } = body;
    if (query.includes("DefectTeam")) return json({ data: { team: { id: variables.id, name: "Quality" } } });
    if (query.includes("ReopenState")) return json({ data: { team: { states: { nodes: [{ id: "22222222-2222-4222-8222-222222222222", type: "unstarted" }] } } } });
    if (query.includes("FindDefect")) return json({ data: { issues: { nodes: records.linear.has(variables.id) ? [records.linear.get(variables.id)] : [] } } });
    if (query.includes("CreateDefect")) {
      createCount++;
      assert.match(variables.input.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
      const issue = { id: variables.input.id, identifier: "QA-1", url: "https://linear.app/acme/issue/QA-1", state: { name: "Todo", type: "unstarted" }, description: variables.input.description };
      records.linear.set(issue.id, issue); return json({ data: { issueCreate: { success: true, issue } } });
    }
    const issue = records.linear.get(variables.id);
    assert(issue, `Unexpected Linear query ${query}`);
    if (query.includes("ReopenDefect")) { issue.state = { name: "Todo", type: "unstarted" }; reopenCount++; return json({ data: { issueUpdate: { issue } } }); }
    return json({ data: { issue } });
  }
  throw new Error(`Unexpected external request blocked: ${url.hostname}`);
};
globalThis.fetch = mockFetch;
try {
  const service = createDefectService(prisma, mockFetch);
  const user = await prisma.user.create({ data: { email: "owner@defects.test", password: "unused", workspace: "Defects" } });
  const viewer = await prisma.user.create({ data: { email: "viewer@defects.test", password: "unused", workspace: "Defects" } });
  const workspace = await prisma.workspace.create({ data: { name: "Defects", slug: "defect-tests", ownerId: user.id } });
  const other = await prisma.workspace.create({ data: { name: "Other", slug: "defect-other", ownerId: user.id } });
  await prisma.workspaceMember.createMany({ data: [{ workspaceId: workspace.id, userId: user.id, role: "owner" }, { workspaceId: workspace.id, userId: viewer.id, role: "viewer" }, { workspaceId: other.id, userId: user.id, role: "owner" }] });
  const environment = await prisma.environment.create({ data: { workspaceId: workspace.id, name: "staging", label: "Staging", baseUrl: "https://app.test" } });
  await prisma.environmentVariable.create({ data: { environmentId: environment.id, key: "TOKEN", isSecret: true, value: encryptSecret("workspace-secret-do-not-export") } });
  const flow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: user.id, name: "Checkout", steps: JSON.stringify([{ action: "input", value: "typed-secret" }]) } });
  const createCluster = async (signature) => {
    const cluster = await prisma.failureCluster.create({ data: { workspaceId: workspace.id, signature, title: "Checkout failed workspace-secret-do-not-export", category: "assertion" } });
    const run = await prisma.run.create({ data: { workspaceId: workspace.id, userId: user.id, flowId: flow.id, failureClusterId: cluster.id, environmentId: environment.id, targetUrl: "https://app.test", status: "failed", qualityFinalizedAt: new Date() } });
    await prisma.stepResult.create({ data: { runId: run.id, stepId: "assert", stepIndex: 0, action: "assert", selector: "#checkout", status: "failed", screenshotPath: "private.png", errorMessage: "typed-secret" } });
    return cluster;
  };
  const providers = [
    { provider: "github", config: { repo: "acme/product" } },
    { provider: "jira", config: { siteUrl: "https://team.atlassian.net", projectKey: "QA", email: "qa@acme.test", issueType: "Bug", reopenTransitionId: "42" } },
    { provider: "linear", config: { teamId: "11111111-1111-4111-8111-111111111111", reopenStateId: "22222222-2222-4222-8222-222222222222" } },
    { provider: "clickup", config: { listId: clickUpList.id, reopenStatus: "in progress" } },
  ];
  for (const input of providers) {
    const current = await service.createConnection(workspace.id, { ...input, name: input.provider, token: "defect-token-secret" });
    assert.equal(JSON.stringify(current).includes("defect-token-secret"), false);
    assert.equal(current.encryptedToken, undefined);
    const stored = await prisma.defectConnection.findUniqueOrThrow({ where: { id: current.id } });
    assert.notEqual(stored.encryptedToken, "defect-token-secret");
    assert.equal(decryptSecret(stored.encryptedToken), "defect-token-secret");
    assert.equal((await service.verifyConnection(workspace.id, current.id)).ok, true);
    const cluster = await createCluster(input.provider);
    const countBefore = createCount;
    const [first, second] = await Promise.allSettled([service.createIssue(workspace.id, cluster.id, current.id, true), service.createIssue(workspace.id, cluster.id, current.id)]);
    assert.equal(createCount - countBefore, 1, "concurrent clicks must create exactly one remote issue");
    const link = first.status === "fulfilled" ? first.value : second.value;
    assert(link?.issueId);
    assert.equal(link.operationToken, undefined);
    const repeated = await service.createIssue(workspace.id, cluster.id, current.id);
    assert.equal(repeated.id, link.id);
    assert.equal(createCount - countBefore, 1, "repeated failure must retain issue");
    const remote = records[input.provider].get(link.issueId);
    if (input.provider === "github") remote.state = "closed";
    if (input.provider === "jira") remote.fields.status = { name: "Done", statusCategory: { key: "done" } };
    if (input.provider === "linear") remote.state = { name: "Done", type: "completed" };
    if (input.provider === "clickup") {
      assert.equal(link.issueKey, remote.custom_id);
      assert.equal(link.issueUrl, `https://app.clickup.com/t/${remote.id}`);
      remote.status = clickUpList.statuses[3];
    }
    assert.equal((await service.refresh(workspace.id, link.id)).remoteState, "closed");
    assert.equal((await prisma.failureCluster.findUniqueOrThrow({ where: { id: cluster.id } })).status, "open", "tracker closure cannot resolve QA failure");
    const reopensBefore = reopenCount;
    await service.createIssue(workspace.id, cluster.id, current.id);
    assert.equal(reopenCount, reopensBefore, "recurrence must not silently reopen the tracker");
    assert.equal((await service.refresh(workspace.id, link.id, true)).remoteState, "open");
    assert.equal(reopenCount, reopensBefore + 1);
    await assert.rejects(service.createIssue(other.id, cluster.id, current.id), (error) => error instanceof DefectError && error.status === 404);
    await prisma.failureCluster.update({ where: { id: cluster.id }, data: { status: "resolved" } });
    await assert.rejects(service.refresh(workspace.id, link.id, true), (error) => error.status === 409);
  }
  const exported = requests.filter((request) => request.method === "POST" && (request.url.endsWith("/issues") || request.url.endsWith("/issue") || request.url.endsWith("/task") || request.body?.query?.includes("CreateDefect")));
  assert.equal(exported.length, providers.length);
  for (const request of exported) {
    const body = JSON.stringify(request.body);
    assert(!body.includes("workspace-secret-do-not-export"));
    assert(!body.includes("typed-secret"));
    assert(!body.includes("data:image"));
    assert(body.includes("https://qa.example.test/dashboard/runs/"));
  }

  const github = (await service.connections(workspace.id)).find((connection) => connection.provider === "github");
  const uncertain = await createCluster("uncertain");
  timeoutAfterCreate = true;
  const countBefore = createCount;
  await assert.rejects(service.createIssue(workspace.id, uncertain.id, github.id));
  const unresolved = await prisma.defectLink.findUniqueOrThrow({ where: { clusterId_connectionId: { clusterId: uncertain.id, connectionId: github.id } } });
  assert.equal(unresolved.syncState, "uncertain");
  rejectSearch = true;
  await assert.rejects(service.refresh(workspace.id, unresolved.id));
  assert.equal((await prisma.defectLink.findUniqueOrThrow({ where: { id: unresolved.id } })).syncState, "uncertain", "a failed reconciliation read cannot erase uncertainty");
  rejectSearch = false;
  hideSearchResult = true;
  await assert.rejects(service.refresh(workspace.id, unresolved.id), (error) => error.status === 409);
  assert.equal(createCount - countBefore, 1, "delayed search indexing must never cause a second POST");
  hideSearchResult = false;
  const reconciled = await service.refresh(workspace.id, unresolved.id);
  assert(reconciled.issueId);
  assert.equal(createCount - countBefore, 1);
  await assert.rejects(service.updateConnection(workspace.id, github.id, { config: { repo: "another/repo" } }), (error) => error.status === 409);
  await assert.rejects(service.createConnection(workspace.id, { name: "Bad", provider: "jira", token: "secret", config: { siteUrl: "http://127.0.0.1", projectKey: "QA", email: "a@b.test" } }));

  const { app } = await import("../src/server/app.ts");
  const ownerToken = await createSessionToken(user.id, workspace.id);
  const otherToken = await createSessionToken(user.id, other.id);
  const viewerToken = await createSessionToken(viewer.id, workspace.id);
  const request = (path, method, body, token = ownerToken) => app.request(path, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const listed = await request("/api/defects/connections", "GET");
  assert.equal(listed.status, 200);
  assert(!(await listed.text()).includes("encryptedToken"));
  const connected = await request("/api/defects/connections", "POST", { name: "API setup", provider: "github", token: "api-secret-token", config: { repo: "acme/api" } });
  assert.equal(connected.status, 201);
  assert(!(await connected.text()).includes("api-secret-token"));
  const invalid = await request("/api/defects/connections", "POST", { name: "Invalid token", provider: "github", token: "token\nheader", config: { repo: "acme/api" } });
  assert.equal(invalid.status, 400);
  assert((await invalid.json()).error.includes("single line"));
  assert.equal((await request(`/api/defects/clusters/${uncertain.id}/context`, "GET")).status, 200);
  assert.equal((await request(`/api/defects/clusters/${uncertain.id}/context`, "GET", undefined, otherToken)).status, 404);
  assert.equal((await request(`/api/defects/links/${reconciled.id}/refresh`, "POST", undefined, otherToken)).status, 404);
  const denied = await request("/api/defects/connections", "POST", { name: "No", provider: "github", token: "secret", config: { repo: "acme/product" } }, viewerToken);
  assert.equal(denied.status, 403);
  assert.equal((await request(`/api/defects/clusters/${uncertain.id}/issues`, "POST", { connectionId: github.id }, viewerToken)).status, 403);
  assert.equal((await request(`/api/defects/links/${reconciled.id}/refresh`, "POST", undefined, viewerToken)).status, 403);
  const clickUpSetup = { name: "Checkout ClickUp", provider: "clickup", token: clickUpToken, config: { listId: clickUpList.id } };
  const clickUpRequest = async (path, method, body, status, token) => {
    const response = await request(`/api/defects/${path}`, method, body, token);
    const text = await response.text();
    assert(!text.includes(clickUpToken), "public and error responses must not reveal the ClickUp token");
    assert.equal(response.status, status, `${method} ${path} ${text}`);
    return JSON.parse(text);
  };
  for (const config of [{ listId: "0" }, { listId: "1/../../task" }, { listId: "01" }, { listId: 123 }, { listId: "1", reopenStatus: 0 }, { listId: "1", siteUrl: "https://other.example" }, { listId: "1", token: clickUpToken }]) {
    await clickUpRequest("connections", "POST", { ...clickUpSetup, config }, 400);
  }
  await clickUpRequest("connections", "POST", clickUpSetup, 403, viewerToken);
  const clickUp = await clickUpRequest("connections", "POST", clickUpSetup, 201);
  assert.deepEqual(clickUp.config, { listId: clickUpList.id, reopenStatus: "" });
  const connectionPath = `connections/${clickUp.id}`;
  const verifyPath = `${connectionPath}/verify`;
  const configureStatus = (reopenStatus) => clickUpRequest(connectionPath, "PATCH", { config: { ...clickUpSetup.config, reopenStatus } }, 200);
  await clickUpRequest(verifyPath, "POST", undefined, 403, viewerToken);
  await clickUpRequest(verifyPath, "POST", undefined, 404, otherToken);
  const beforeVerify = requests.length;
  assert.equal((await clickUpRequest(verifyPath, "POST", undefined, 200)).target, clickUpList.name);
  assert.deepEqual(requests.slice(beforeVerify).map(({ method, url }) => [method, url]), [["GET", `https://api.clickup.com${listPath}`]]);
  assert.equal(requests.at(-1).headers.Authorization, clickUpToken);
  clickUpList.archived = true;
  await clickUpRequest(verifyPath, "POST", undefined, 502);
  clickUpList.archived = false;
  clickUpList.id = "42";
  await clickUpRequest(verifyPath, "POST", undefined, 502);
  clickUpList.id = clickUpSetup.config.listId;

  const failure = await createCluster("clickup-timeout");
  await prisma.environmentVariable.create({ data: { environmentId: environment.id, key: "MARKER_WORD", isSecret: true, value: encryptSecret("defect") } });
  await prisma.failureCluster.update({ where: { id: failure.id }, data: { title: `${failure.title} ${clickUpToken}` } });
  const issuesPath = `clusters/${failure.id}/issues`;
  const issueInput = { connectionId: clickUp.id, includeEvidenceLinks: true };
  await clickUpRequest(issuesPath, "POST", issueInput, 403, viewerToken);
  await clickUpRequest(issuesPath, "POST", issueInput, 404, otherToken);
  timeoutAfterCreate = true;
  const beforeCreate = createCount;
  await clickUpRequest(issuesPath, "POST", issueInput, 502);
  const [pending] = await clickUpRequest(`clusters/${failure.id}/links`, "GET", undefined, 200);
  assert.equal(pending.syncState, "uncertain");
  const refreshPath = `links/${pending.id}/refresh`;
  const reopenPath = `links/${pending.id}/reopen`;
  await clickUpRequest(reopenPath, "POST", undefined, 409);
  rejectSearch = true;
  await clickUpRequest(refreshPath, "POST", undefined, 502);
  rejectSearch = false;
  hideSearchResult = true;
  await clickUpRequest(issuesPath, "POST", issueInput, 409);
  hideSearchResult = false;
  const task = [...records.clickup.values()].at(-1);
  assert(task.description.includes("/steps/0/image"));
  task.status = clickUpList.statuses[2];
  task.text_content = task.description;
  delete task.description;
  task.list.id = "42";
  await clickUpRequest(refreshPath, "POST", undefined, 502);
  task.list.id = clickUpList.id;
  const duplicate = { ...task, id: "another" };
  records.clickup.set(duplicate.id, duplicate);
  await clickUpRequest(refreshPath, "POST", undefined, 502);
  duplicate.text_content += "-unrelated";
  const found = await clickUpRequest(refreshPath, "POST", undefined, 200);
  records.clickup.delete(duplicate.id);
  assert.equal(found.issueId, task.id);
  assert.equal(found.remoteStatus, "Done");
  assert.equal(found.remoteState, "closed");
  assert.equal(createCount - beforeCreate, 1, "an uncertain ClickUp task must never be created twice");
  await clickUpRequest(connectionPath, "PATCH", { config: { listId: "123" } }, 409);

  const beforeReopen = reopenCount;
  await clickUpRequest(reopenPath, "POST", undefined, 502);
  for (const status of ["Complete", "Done", "Unavailable"]) {
    await configureStatus(status);
    await clickUpRequest(verifyPath, "POST", undefined, 502);
    await clickUpRequest(reopenPath, "POST", undefined, 502);
  }
  await configureStatus("in progress");
  await clickUpRequest(verifyPath, "POST", undefined, 200);
  task.list.id = "42";
  await clickUpRequest(reopenPath, "POST", undefined, 502);
  await clickUpRequest(refreshPath, "POST", undefined, 502);
  task.list.id = clickUpList.id;
  const actualId = task.id;
  task.id = "different";
  await clickUpRequest(reopenPath, "POST", undefined, 502);
  task.id = actualId;
  await clickUpRequest(reopenPath, "POST", undefined, 403, viewerToken);
  await clickUpRequest(reopenPath, "POST", undefined, 404, otherToken);
  assert.equal(reopenCount, beforeReopen, "no write for an invalid status, moved task or inaccessible link");
  assert.equal((await clickUpRequest(reopenPath, "POST", undefined, 200)).remoteStatus, "In Progress");
  await clickUpRequest(reopenPath, "POST", undefined, 200);
  assert.equal(reopenCount, beforeReopen + 1, "reopen is idempotent when the task is already active");

  const retryFailure = await createCluster("clickup-retry");
  rejectClickUpCreate = true;
  await clickUpRequest(`clusters/${retryFailure.id}/issues`, "POST", issueInput, 502);
  rejectClickUpCreate = false;
  const [retryLink] = await clickUpRequest(`clusters/${retryFailure.id}/links`, "GET", undefined, 200);
  assert.equal(retryLink.syncState, "error");
  const retryPath = `links/${retryLink.id}/refresh`;
  invalidClickUpResponse = true;
  await clickUpRequest(retryPath, "POST", undefined, 502);
  invalidClickUpResponse = false;
  const afterRetry = createCount;
  assert.equal((await clickUpRequest(retryPath, "POST", undefined, 200)).syncState, "linked");
  assert.equal(createCount, afterRetry, "invalid task response requires reconciliation before retry");
  await clickUpRequest(connectionPath, "PATCH", { enabled: false }, 200);
  await clickUpRequest(refreshPath, "POST", undefined, 409);
  await clickUpRequest("connections", "GET", undefined, 200);
  console.log("Native defect checks passed: all providers, encrypted credentials, scoped permissions, duplicate prevention, uncertainty reconciliation, redacted linked evidence, status sync, recurrence reuse, and explicit reopen.");
} finally {
  globalThis.fetch = originalFetch;
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
