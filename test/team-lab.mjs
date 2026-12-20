import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
const directory = await mkdtemp(join(tmpdir(), "testimprint-team-lab-"));
Object.assign(process.env, { DATABASE_URL: `file:${join(directory, "test.db")}`, AUTH_SECRET: "team-lab-test-auth-more-than-thirty-two", ENVIRONMENT_SECRET_KEY: "team-lab-test-encryption-more-than-thirty-two", NODE_ENV: "test", RUN_QUEUE_WORKER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", SCREENSHOT_DIR: join(directory, "screenshots"), PUBLIC_APP_URL: "http://192.168.10.3:5173" });
await writeFile(join(directory, "test.db"), "");
const migrated = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], { env: process.env, encoding: "utf8" }); assert.equal(migrated.status, 0, migrated.stderr || migrated.stdout);
const { prisma } = await import("../src/server/db.ts"), { app } = await import("../src/server/app.ts"), { createSessionToken } = await import("../src/server/auth.ts"), { hashOpaqueToken } = await import("../src/server/connector-auth.ts"), { encryptSecret } = await import("../src/server/secret-crypto.ts");
const { getQualityVerdict } = await import("../src/server/quality-verdict.ts");
try {
  const owner = await prisma.user.create({ data: { email: "owner@team.test", password: "unused", workspace: "Team" } }), reviewer = await prisma.user.create({ data: { email: "reviewer@team.test", password: "unused", workspace: "Team" } }), viewer = await prisma.user.create({ data: { email: "viewer@team.test", password: "unused", workspace: "Team" } });
  const workspace = await prisma.workspace.create({ data: { name: "Team", slug: "team-lab", ownerId: owner.id } }), foreign = await prisma.workspace.create({ data: { name: "Foreign", slug: "team-lab-foreign", ownerId: reviewer.id } });
  await prisma.workspaceMember.createMany({ data: [{ workspaceId: workspace.id, userId: owner.id, role: "owner" }, { workspaceId: workspace.id, userId: reviewer.id, role: "admin" }, { workspaceId: workspace.id, userId: viewer.id, role: "viewer" }, { workspaceId: foreign.id, userId: reviewer.id, role: "owner" }] });
  const ownerToken = await createSessionToken(owner.id, workspace.id), reviewToken = await createSessionToken(reviewer.id, workspace.id), viewerToken = await createSessionToken(viewer.id, workspace.id), foreignToken = await createSessionToken(reviewer.id, foreign.id);
  async function request(path, method = "GET", body, token = ownerToken) {
    const response = await app.request(path.startsWith("/api/") ? path : `/api/team-lab/${path}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = response.status === 204 ? null : response.headers.get("Content-Type")?.includes("application/json") ? await response.json() : await response.text();
    return { status: response.status, data, headers: response.headers };
  }
  const environment = await prisma.environment.create({ data: { workspaceId: workspace.id, name: "Team staging", label: "Staging", baseUrl: "https://target.test", variables: { create: { key: "PASSWORD", isSecret: true, value: encryptSecret("team-environment-secret") } } } });
  const step = { id: "check", action: "assert", selector: "#done", tag_name: "div", timestamp: 0, source: "test", url: "https://target.test" };
  const flow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Published checkout", steps: JSON.stringify([step]) } }), foreignFlow = await prisma.flow.create({ data: { workspaceId: foreign.id, userId: reviewer.id, name: "Foreign", steps: JSON.stringify([step]) } });
  const run = await prisma.run.create({ data: { workspaceId: workspace.id, userId: owner.id, flowId: flow.id, targetUrl: "https://target.test", status: "failed", qualityFinalizedAt: new Date() } }), foreignRun = await prisma.run.create({ data: { workspaceId: foreign.id, userId: reviewer.id, flowId: foreignFlow.id, targetUrl: "https://foreign.test" } });
  assert.equal((await request("options", "GET", undefined, null)).status, 401);
  const limitedKey = "qvk_team_lab_read_write"; await prisma.apiKey.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Read/write only", prefix: "qvk_team_lab", tokenHash: hashOpaqueToken(limitedKey), scopes: '["read","write"]' } });
  assert.equal((await request("packs", "POST", { releaseId: "not-found" }, limitedKey)).status, 403, "pack creation requires admin scope");
  assert.equal((await request("threads", "POST", { name: "Forbidden", anchor: { type: "run", id: run.id }, body: "No" }, viewerToken)).status, 403);
  assert.equal((await request("threads", "POST", { name: "Foreign", anchor: { type: "run", id: foreignRun.id }, body: "No" })).status, 404);
  assert.equal((await request("threads", "POST", { name: "Contradictory snapshot", anchor: { type: "snapshot", id: "foreign-snapshot", runId: run.id, artifactId: "different-artifact" }, body: "No" })).status, 400);
  assert.equal((await request("threads", "POST", { name: "Invalid metadata", anchor: { type: "failure", id: "failure", artifactId: "foreign-artifact" }, body: "No" })).status, 400);
  const thread = await request("threads", "POST", { name: "Checkout evidence", anchor: { type: "run", id: run.id }, body: "Check team-environment-secret near the failed assertion", mentionIds: [reviewer.id] });
  assert.equal(thread.status, 201, JSON.stringify(thread.data)); const threadId = thread.data.record.id;
  let detail = await request(`threads/${threadId}`); const firstComment = detail.data.events[0]; assert(!JSON.stringify(detail.data).includes("team-environment-secret")); assert.deepEqual(firstComment.data.mentionIds, [reviewer.id]);
  assert.equal((await request(`threads/${threadId}`, "GET", undefined, foreignToken)).status, 404);
  assert.equal((await request(`threads/${threadId}/comments`, "POST", { body: "A linked reply", replyTo: firstComment.id, mentionIds: [] })).status, 201);
  assert.equal((await request(`threads/${threadId}/comments`, "POST", { body: "Bad reply", replyTo: "other-thread-comment", mentionIds: [] })).status, 400);
  assert.equal((await request(`threads/${threadId}/state`, "PATCH", { version: 1, status: "resolved" })).status, 200);
  assert.equal((await request(`threads/${threadId}/state`, "PATCH", { version: 1, status: "open" })).status, 409);
  assert.equal((await request(`threads/${threadId}/comments`, "POST", { body: "Too late", mentionIds: [] })).status, 409);

  // A draft validation is a real queued Run with a frozen proposed plan. The
  // existing connector protocol executes its trusted completion boundary.
  const connectorToken = "team-lab-connector-test-token";
  const location = await prisma.privateLocation.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Review validation", enrollmentTokenHash: "unused", connectorTokenHash: hashOpaqueToken(connectorToken), status: "online", lastSeenAt: new Date(), capabilities: '["chromium"]' } });
  const draft = await request("drafts", "POST", { flowId: flow.id, name: "Tighten checkout" }); assert.equal(draft.status, 201, JSON.stringify(draft.data));
  let branch = draft.data.record;
  assert.equal((await request(`drafts/${branch.id}/validate`, "POST", { version: branch.version, targetUrl: "https://target.test" }, limitedKey)).status, 403, "validation requires run scope");
  const definition = { ...branch.data.proposed, name: "Reviewed checkout", steps: [{ ...step, selector: "#confirmed" }] };
  const edited = await request(`drafts/${branch.id}`, "PATCH", { version: branch.version, definition }); assert.equal(edited.status, 200, JSON.stringify(edited.data)); branch = edited.data.record;
  assert.equal((await prisma.flow.findUniqueOrThrow({ where: { id: flow.id } })).name, "Published checkout");
  assert.equal((await request(`drafts/${branch.id}/review`, "POST", { version: branch.version, approve: true }, ownerToken)).status, 403);
  const reviewerDraft = (await request("drafts", "POST", { flowId: flow.id, name: "Reviewer edit boundary" })).data.record;
  const reviewerEdit = await request(`drafts/${reviewerDraft.id}`, "PATCH", { version: reviewerDraft.version, definition }, reviewToken); assert.equal(reviewerEdit.status, 200);
  assert.equal((await request(`drafts/${reviewerDraft.id}/review`, "POST", { version: reviewerEdit.data.record.version, approve: true }, reviewToken)).status, 403, "a reviewer cannot approve a branch they most recently edited");
  const advancedDefinition = { ...definition, steps: [{ ...step, action: "advanced", advanced: { kind: "waitCondition", condition: { source: "variable", name: "READY", operator: "exists" }, timeoutMs: 100, pollMs: 50 } }] };
  const advancedDraft = await request("drafts", "POST", { flowId: flow.id, name: "Advanced target guard", definition: advancedDefinition }); assert.equal(advancedDraft.status, 201, JSON.stringify(advancedDraft.data));
  assert.equal((await request(`drafts/${advancedDraft.data.record.id}/validate`, "POST", { version: 1, locationId: location.id, targetUrl: "https://target.test" })).status, 400, "drafts cannot bypass unsupported private advanced execution guards");
  assert.equal((await request(`drafts/${branch.id}/review`, "POST", { version: branch.version, approve: true }, reviewToken)).status, 409);
  const validation = await request(`drafts/${branch.id}/validate`, "POST", { version: branch.version, locationId: location.id, environmentId: environment.id }); assert.equal(validation.status, 201, JSON.stringify(validation.data)); branch = validation.data.record;
  const captured = await prisma.run.findUniqueOrThrow({ where: { id: validation.data.runId } }); assert.equal(captured.triggerSource, "draft_validation"); assert.equal(JSON.parse(captured.executionDefinition).steps[0].selector, "#confirmed"); assert.deepEqual(JSON.parse(captured.executionDefinition).testCases, []);
  const claimed = await request("/api/connectors/jobs/claim", "POST", { evidence: true }, connectorToken); assert.equal(claimed.status, 200, JSON.stringify(claimed.data)); const job = claimed.data.job; assert.equal(job.runId, captured.id);
  const finished = await request(`/api/connectors/jobs/${job.runId}/complete`, "POST", { claimToken: job.claimToken, status: "passed", duration: 5, stepResults: [{ stepIndex: 0, stepId: step.id, action: "assert", selector: "#confirmed", status: "passed", duration: 5 }] }, connectorToken); assert.equal(finished.status, 200, JSON.stringify(finished.data)); assert.equal((await getQualityVerdict(workspace.id, captured.id)).status, "passed");
  const approval = await request(`drafts/${branch.id}/review`, "POST", { version: branch.version, approve: true, note: "Validated current assertions" }, reviewToken); assert.equal(approval.status, 200, JSON.stringify(approval.data)); branch = approval.data.record;
  const published = await Promise.all([request(`drafts/${branch.id}/publish`, "POST", { version: branch.version }), request(`drafts/${branch.id}/publish`, "POST", { version: branch.version })]); assert.deepEqual(published.map((row) => row.status).sort(), [200, 409]);
  assert.equal((await prisma.flow.findUniqueOrThrow({ where: { id: flow.id } })).name, "Reviewed checkout");
  assert.equal((await request(`drafts/${branch.id}`, "PATCH", { version: branch.version + 1, definition })).status, 409);
  // A stale base is never silently overwritten, even after validation/review.
  let stale = (await request("drafts", "POST", { flowId: flow.id, name: "Stale branch" })).data.record;
  const staleValidation = await request(`drafts/${stale.id}/validate`, "POST", { version: stale.version, targetUrl: "https://target.test", locationId: location.id }); assert.equal(staleValidation.status, 201); stale = staleValidation.data.record;
  const staleJob = (await request("/api/connectors/jobs/claim", "POST", { evidence: true }, connectorToken)).data.job;
  assert.equal((await request(`/api/connectors/jobs/${staleJob.runId}/complete`, "POST", { claimToken: staleJob.claimToken, status: "passed", duration: 1, stepResults: [{ stepIndex: 0, stepId: step.id, action: "assert", selector: "#confirmed", status: "passed", duration: 1 }] }, connectorToken)).status, 200);
  stale = (await request(`drafts/${stale.id}/review`, "POST", { version: stale.version, approve: true }, reviewToken)).data.record;
  await request(`/api/flows/${flow.id}`, "PATCH", { name: "Concurrent published change" });
  assert.equal((await request(`drafts/${stale.id}/publish`, "POST", { version: stale.version })).status, 409);
  assert.equal((await prisma.flow.findUniqueOrThrow({ where: { id: flow.id } })).name, "Concurrent published change");

  const manual = await request("/api/test-cases", "POST", { title: "Phone checkout", status: "active", steps: [{ instruction: "Open checkout", expectedResult: "Form is visible" }, { instruction: "Submit the order", expectedResult: "Confirmation appears" }] }); assert.equal(manual.status, 201);
  const plan = await request("/api/test-plans", "POST", { name: "Phone acceptance", testCaseIds: [manual.data.id] }); assert.equal(plan.status, 201, JSON.stringify(plan.data));
  const companion = await request("companions", "POST", { caseId: manual.data.id, planCaseId: plan.data.cases[0].id, targetUrl: "http://192.168.10.20:8080", ttlMinutes: 30, appOrigin: "http://192.168.42.2:5173" }); assert.equal(companion.status, 201, JSON.stringify(companion.data)); assert(companion.data.qrDataUrl.startsWith("data:image/png;base64,")); assert.equal(new URL(companion.data.url).origin, "http://192.168.42.2:5173", "the chosen phone-reachable app origin overrides local PUBLIC_APP_URL");
  for (const appOrigin of ["https://user:password@qa.test", "https://qa.test/path", "https://qa.test?token=secret", "https://qa.test#fragment"]) assert.equal((await request("companions", "POST", { caseId: manual.data.id, targetUrl: "https://target.test", appOrigin })).status, 400, `reject unsafe app origin ${appOrigin}`);
  assert.equal((await request("companions", "POST", { caseId: manual.data.id, targetUrl: "https://target.test?access_token=must-not-share" })).status, 400);
  assert(!JSON.stringify(companion.data.record).includes("tokenHash")); const capability = new URL(companion.data.url).pathname.split("/").pop();
  assert(!(await prisma.labRecord.findUniqueOrThrow({ where: { id: companion.data.record.id } })).data.includes(capability), "only the token hash is persisted");
  const publicPath = `companion/${capability}`;
  let phone = await request(publicPath, "GET", undefined, null); assert.equal(phone.status, 200); assert(!JSON.stringify(phone.data).includes(workspace.id)); assert(!JSON.stringify(phone.data).includes("team-environment-secret"));
  assert.equal((await request(`${publicPath}x`, "GET", undefined, null)).status, 404);
  assert.equal((await request(`${publicPath}/complete`, "POST", { version: 1 }, null)).status, 409);
  assert.equal((await request(`${publicPath}/steps`, "POST", { version: 1, stepIndex: 90, status: "passed" }, null)).status, 400);
  assert.equal((await request(`${publicPath}/steps`, "POST", { version: 1, stepIndex: 0, status: "failed" }, null)).status, 400);
  assert.equal((await request(`${publicPath}/steps`, "POST", { version: 1, stepIndex: 0, status: "passed" }, null)).status, 200);
  assert.equal((await request(`${publicPath}/steps`, "POST", { version: 1, stepIndex: 1, status: "passed" }, null)).status, 409);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  assert.equal((await request(`${publicPath}/evidence`, "POST", { version: 2, fileName: "bad.png", mimeType: "image/png", data: Buffer.from("not-png").toString("base64") }, null)).status, 400);
  const evidence = await request(`${publicPath}/evidence`, "POST", { version: 2, stepIndex: 0, fileName: "checkout.png", mimeType: "image/png", data: png, note: "team-environment-secret removed" }, null); assert.equal(evidence.status, 201, JSON.stringify(evidence.data));
  assert.equal((await request(`evidence/${evidence.data.event.id}`, "GET", undefined, null)).status, 401); assert.equal((await request(`evidence/${evidence.data.event.id}`, "GET", undefined, foreignToken)).status, 404); assert.equal((await request(`evidence/${evidence.data.event.id}`)).status, 200);
  assert.equal((await request(`${publicPath}/steps`, "POST", { version: 3, stepIndex: 1, status: "passed" }, null)).status, 200);
  assert.equal((await request(`${publicPath}/complete`, "POST", { version: 4, notes: "Confirmed on iPhone" }, null)).status, 200);
  assert.equal((await request(`${publicPath}/steps`, "POST", { version: 5, stepIndex: 1, status: "failed", notes: "too late" }, null)).status, 409);
  assert.equal(await prisma.testCaseResult.count({ where: { testCaseId: manual.data.id } }), 1);
  const manualPlan = (await request(`/api/test-plans/${plan.data.id}`)).data; assert.equal(manualPlan.cases[0].effectiveStatus, "passed"); assert.equal(manualPlan.cases[0].evidence.length, 1);
  assert.equal(manualPlan.cases[0].stepResults[0].index, 0, "companion results use the shared indexed manual-step schema");
  // A plan update while a phone is testing rejects the entire completion,
  // leaving both the existing result and manual history intact.
  const racing = await request("companions", "POST", { caseId: manual.data.id, planCaseId: plan.data.cases[0].id, targetUrl: "https://target.test" });
  const racingPath = `companion/${new URL(racing.data.url).pathname.split("/").pop()}`;
  await request(`${racingPath}/steps`, "POST", { version: 1, stepIndex: 0, status: "passed" }, null); await request(`${racingPath}/steps`, "POST", { version: 2, stepIndex: 1, status: "passed" }, null);
  assert.equal((await request(`/api/test-plans/${plan.data.id}/cases/${manualPlan.cases[0].id}`, "PATCH", { notes: "Changed by the team", expectedUpdatedAt: manualPlan.cases[0].updatedAt })).status, 200);
  assert.equal((await request(`${racingPath}/complete`, "POST", { version: 3 }, null)).status, 409); assert.equal(await prisma.testCaseResult.count({ where: { testCaseId: manual.data.id } }), 1);
  const revoked = await request("companions", "POST", { caseId: manual.data.id, targetUrl: "https://target.test", ttlMinutes: 5 }); const revokedToken = new URL(revoked.data.url).pathname.split("/").pop();
  assert.equal((await request(`companions/${revoked.data.record.id}/revoke`, "POST", { version: 1 })).status, 200); assert.equal((await request(`companion/${revokedToken}`, "GET", undefined, null)).status, 410);
  const expired = await request("companions", "POST", { caseId: manual.data.id, targetUrl: "https://target.test", ttlMinutes: 5 }); await prisma.labRecord.update({ where: { id: expired.data.record.id }, data: { expiresAt: new Date(0) } }); assert.equal((await request(`companion/${new URL(expired.data.url).pathname.split("/").pop()}`, "GET", undefined, null)).status, 410);
  const demoted = await request("companions", "POST", { caseId: manual.data.id, targetUrl: "https://target.test", ttlMinutes: 5 }, reviewToken); assert.equal(demoted.status, 201);
  await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: reviewer.id } }, data: { role: "viewer" } });
  assert.equal((await request(`companion/${new URL(demoted.data.url).pathname.split("/").pop()}`, "GET", undefined, null)).status, 410, "demoting the creator revokes delegated manual testing authority");
  await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: reviewer.id } }, data: { role: "admin" } });

  let charter = (await request("charters", "POST", { name: "Explore recovery", mission: "Find checkout recovery gaps", minutes: 15, assigneeIds: [reviewer.id] })).data.record;
  assert.equal((await request(`charters/${charter.id}/notes`, "POST", { version: 1, body: "Not started" })).status, 409);
  charter = (await request(`charters/${charter.id}/start`, "POST", { version: charter.version })).data.record;
  const note = await request(`charters/${charter.id}/notes`, "POST", { version: charter.version, body: "team-environment-secret should be masked" }); assert.equal(note.status, 201); assert(!JSON.stringify(note.data).includes("team-environment-secret"));
  charter = (await request(`charters/${charter.id}`)).data.record;
  const finding = await request(`charters/${charter.id}/findings`, "POST", { version: charter.version, title: "Retry loses cart", severity: "high", reproduction: ["Add an item", "Retry checkout"], expected: "Cart persists", actual: "Cart is cleared", evidenceIds: [] }); assert.equal(finding.status, 201);
  charter = (await request(`charters/${charter.id}`)).data.record;
  const promotions = await Promise.all([request(`charters/${charter.id}/promote`, "POST", { version: charter.version, findingId: finding.data.event.id, type: "case" }), request(`charters/${charter.id}/promote`, "POST", { version: charter.version, findingId: finding.data.event.id, type: "case" })]); assert(promotions.every((row) => row.status === 201), JSON.stringify(promotions)); assert.equal(promotions[0].data.promotion.id, promotions[1].data.promotion.id); assert.equal(await prisma.testCase.count({ where: { workspaceId: workspace.id, title: "Retry loses cart" } }), 1);
  charter = (await request(`charters/${charter.id}`)).data.record;
  const defectFinding = await request(`charters/${charter.id}/findings`, "POST", { version: charter.version, title: "Delivery error lacks guidance", severity: "medium", reproduction: ["Enter a synthetic invalid delivery address"], expected: "Field-level recovery guidance", actual: "Generic error", evidenceIds: [] }); assert.equal(defectFinding.status, 201);
  charter = (await request(`charters/${charter.id}`)).data.record;
  const defect = await request(`charters/${charter.id}/promote`, "POST", { version: charter.version, findingId: defectFinding.data.event.id, type: "defect" }); assert.equal(defect.status, 201); const defectDraft = await request(`defect-drafts/${defect.data.promotion.id}`); assert.equal(defectDraft.data.record.data.externalWrite, false); assert.equal((await request(`defect-drafts/${defect.data.promotion.id}`, "GET", undefined, foreignToken)).status, 404);
  charter = (await request(`charters/${charter.id}`)).data.record; await prisma.labRecord.update({ where: { id: charter.id }, data: { expiresAt: new Date(0) } }); assert.equal((await request(`charters/${charter.id}/notes`, "POST", { version: charter.version, body: "Too late" })).status, 409);
  assert.equal((await request(`charters/${charter.id}/complete`, "POST", { version: charter.version, summary: "Found and promoted a recovery gap" })).status, 200);
  assert.equal(await prisma.defectLink.count({ where: { workspaceId: workspace.id } }), 0, "promotions never perform remote tracker writes");

  // Capture canonical readiness and immutable definitions, with private refs.
  const release = await prisma.release.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Release <script>alert(1)</script>", status: "released" } }); await prisma.testPlan.update({ where: { id: plan.data.id }, data: { releaseId: release.id } });
  assert.equal((await request("packs", "POST", { releaseId: release.id }, viewerToken)).status, 403);
  const pack = await request("packs", "POST", { releaseId: release.id }); assert.equal(pack.status, 201, JSON.stringify(pack.data)); assert.equal(pack.data.record.data.snapshot.readiness.ready, true);
  assert.match(pack.data.record.data.snapshot.release.updatedAt, /^\d{4}-\d\d-\d\dT/); assert.match(pack.data.record.data.snapshot.plans[0].cases[0].completedAt, /^\d{4}-\d\d-\d\dT/); assert.match(pack.data.record.data.snapshot.artifacts[0].expiresAt, /^\d{4}-\d\d-\d\dT/, "artifact retention dates must survive redaction");
  const html = await request(`packs/${pack.data.record.id}/export?format=html`); assert.equal(html.status, 200); assert.equal(html.headers.get("Cache-Control"), "private, no-store"); assert(html.data.includes("&lt;script&gt;")); assert(!html.data.includes("<script>")); assert(!html.data.includes("team-environment-secret"));
  assert.equal((await request(`packs/${pack.data.record.id}/export`, "GET", undefined, null)).status, 401); assert.equal((await request(`packs/${pack.data.record.id}/export`, "GET", undefined, foreignToken)).status, 404);
  await prisma.testCaseStep.updateMany({ where: { testCaseId: manual.data.id }, data: { instruction: "Changed after sealed pack" } });
  const again = await request(`packs/${pack.data.record.id}/export?format=html`); assert.equal(again.data, html.data); assert.equal((await request(`packs/${pack.data.record.id}`, "PATCH", { version: 1, name: "Mutated" })).status, 404);
  // Multi-hop retries retain their logical root, immediate parent, and exact
  // execution timestamps; a closed release label cannot hide stale evidence.
  const firstAttempt = await prisma.run.create({ data: { workspaceId: workspace.id, userId: owner.id, flowId: flow.id, targetUrl: "https://target.test", status: "failed", attempt: 1, maxAttempts: 3, qualityFinalizedAt: new Date(), finishedAt: new Date() } });
  const secondAttempt = await prisma.run.create({ data: { workspaceId: workspace.id, userId: owner.id, flowId: flow.id, targetUrl: "https://target.test", status: "failed", attempt: 2, maxAttempts: 3, retryOfId: firstAttempt.id, qualityFinalizedAt: new Date(), finishedAt: new Date() } });
  const thirdAttempt = await prisma.run.create({ data: { workspaceId: workspace.id, userId: owner.id, flowId: flow.id, targetUrl: "https://target.test", status: "passed", attempt: 3, maxAttempts: 3, retryOfId: secondAttempt.id, qualityFinalizedAt: new Date(), finishedAt: new Date() } });
  const foreignAttempt = await prisma.run.create({ data: { workspaceId: foreign.id, userId: reviewer.id, flowId: foreignFlow.id, targetUrl: "https://foreign.test", retryOfId: firstAttempt.id } });
  await prisma.testPlanCase.update({ where: { id: plan.data.cases[0].id }, data: { runId: firstAttempt.id } });
  const historyPack = await request("packs", "POST", { releaseId: release.id }); assert.equal(historyPack.status, 201, JSON.stringify(historyPack.data)); const historySnapshot = historyPack.data.record.data.snapshot;
  assert.equal(historySnapshot.readiness.ready, false, "the pack must preserve canonical stale/failing evidence even if the release was previously locked");
  assert.deepEqual(historySnapshot.runs.map((attempt) => attempt.attempt).sort(), [1, 2, 3]); assert(historySnapshot.runs.every((attempt) => attempt.rootRunId === firstAttempt.id)); assert.equal(historySnapshot.runs.find((attempt) => attempt.id === thirdAttempt.id).retryOfId, secondAttempt.id); assert(!JSON.stringify(historySnapshot).includes(foreignAttempt.id));
  console.log("Team Lab API regressions passed: scoped discussions, independent draft review/validation/publish, signed phone sessions, private evidence, charter promotion, immutable canonical release packs.");
} finally { await prisma.$disconnect(); await rm(directory, { recursive: true, force: true }); }
