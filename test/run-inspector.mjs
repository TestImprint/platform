import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { gunzipSync } from "node:zlib";

const directory = await mkdtemp(join(tmpdir(), "testimprint-inspector-")), database = join(directory, "test.db");
Object.assign(process.env, { DATABASE_URL: `file:${database}`, AUTH_SECRET: "inspector-auth-secret-more-than-32-characters", ENVIRONMENT_SECRET_KEY: "inspector-environment-secret-more-than-32", SCREENSHOT_DIR: join(directory, "evidence"), ARTIFACT_STORAGE_PROVIDER: "local", RUN_QUEUE_WORKER_DISABLED: "1", HEALTH_TICK_DISABLED: "1", NODE_ENV: "test" });
await writeFile(database, "");
const migration = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], { encoding: "utf8", env: process.env });
assert.equal(migration.status, 0, migration.stderr || migration.stdout);
const { prisma } = await import("../src/server/db.ts");
const { app } = await import("../src/server/app.ts");
const { createSessionToken } = await import("../src/server/auth.ts");
const { freezeFlowDefinition, freezeRunEnvironment, readExecutionDefinition } = await import("../src/server/definitions.ts");
const { encryptSecret } = await import("../src/server/secret-crypto.ts");
const { claimNextRun, withRunClaimWrite } = await import("../src/server/run-queue.ts");
const { persistRunObservation, readRunObservation, readStepSnapshot } = await import("../src/server/run-observations.ts");
const { isStepSnapshot, renderSnapshotDocument } = await import("../src/lib/snapshots.ts");
const { getQualityVerdict } = await import("../src/server/quality-verdict.ts");
let fixtureLabel = "baseline";
const fixture = createServer((request, response) => {
  if (request.url.startsWith("/server-error")) { response.writeHead(500, { "Content-Type": "text/plain" }); response.end("Expected fixture error"); return; }
  response.setHeader("Content-Type", "text/html");
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Inspector fixture</title></head><body><main><h1>Inspector ${fixtureLabel}</h1><label for="private">Private entry</label><input id="private" name="ordinary-field" value="unknown-prior-private-value"><label for="password">Password</label><input id="password" type="password" value="unknown-initial-password"><p id="status">Initial state</p><p id="removed">Will disappear</p><button id="change" onclick="document.querySelector('#status').textContent='Changed';document.querySelector('#removed')?.remove();const node=document.createElement('p');node.id='added';node.textContent='New content';document.querySelector('main').append(node)">Change state</button></main></body></html>`);
});
await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${fixture.address().port}`;
let activeChild;
try {
  const owner = await prisma.user.create({ data: { email: "owner@inspector.test", password: "unused", workspace: "Inspector" } });
  const viewer = await prisma.user.create({ data: { email: "viewer@inspector.test", password: "unused", workspace: "Inspector" } });
  const workspace = await prisma.workspace.create({ data: { ownerId: owner.id, name: "Inspector", slug: "inspector" } });
  const foreign = await prisma.workspace.create({ data: { ownerId: owner.id, name: "Other", slug: "inspector-other" } });
  await prisma.workspaceMember.createMany({ data: [{ userId: owner.id, workspaceId: workspace.id, role: "owner" }, { userId: viewer.id, workspaceId: workspace.id, role: "viewer" }, { userId: owner.id, workspaceId: foreign.id, role: "owner" }] });
  const token = await createSessionToken(owner.id, workspace.id), viewerToken = await createSessionToken(viewer.id, workspace.id), foreignToken = await createSessionToken(owner.id, foreign.id);
  const request = async (path, method = "GET", body, auth = token) => {
    const response = await app.request(path, { method, headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = response.headers.get("Content-Type")?.includes("application/json") ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data, headers: response.headers };
  };
  const environment = await prisma.environment.create({ data: { workspaceId: workspace.id, name: "staging", label: "Inspector", baseUrl: base, variables: { create: [{ key: "APP_SECRET", value: encryptSecret("environment-private-secret"), isSecret: true }, { key: "STRUCTURAL_PHASE", value: encryptSecret("before"), isSecret: true }, { key: "STRUCTURAL_STATUS", value: encryptSecret("passed"), isSecret: true }] } } });
  const step = (id, action, selector, value, extras = {}) => ({ id, action, selector, value, tag_name: "", source: "test", timestamp: 0, url: base, ...extras });
  const steps = [step("private-input", "input", "#private", "{{APP_SECRET}}", { sensitive: true }), step("change", "click", "#change", ""), step("events", "js", "", "console.log('token=console-private-token'); console.error('{{APP_SECRET}}'); setTimeout(()=>{throw new Error('fixture-async-error')},0); return fetch('/server-error?token=query-private-token').then(response=>response.text()).then(()=>new Promise(resolve=>setTimeout(resolve,80)));" )];
  const flow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Inspector browser flow", source: "test", steps: JSON.stringify(steps), stepCount: steps.length } });
  const dispatch = async () => prisma.$transaction(async (tx) => tx.run.create({ data: { workspaceId: workspace.id, userId: owner.id, flowId: flow.id, environmentId: environment.id, environment: "staging", targetUrl: base, browser: "chromium", maxAttempts: 1, status: "pending", ...await freezeFlowDefinition(tx, workspace.id, flow.id, owner.id), environmentSnapshot: await freezeRunEnvironment(tx, workspace.id, environment.id, base) } }));
  async function execute(run) {
    const claim = await claimNextRun(prisma, run.id); assert(claim);
    activeChild = spawn(process.execPath, ["--import", "tsx", "src/lib/runner/execute.ts", run.id], { env: { ...process.env, TESTIMPRINT_RUN_CLAIM_TOKEN: claim.token }, stdio: ["ignore", "pipe", "pipe"] });
    let logs = ""; activeChild.stdout.on("data", (chunk) => { logs += chunk; }); activeChild.stderr.on("data", (chunk) => { logs += chunk; });
    const code = await new Promise((resolve, reject) => { const timer = setTimeout(() => { activeChild.kill("SIGKILL"); reject(new Error(`Inspector worker timed out: ${logs}`)); }, 60_000); activeChild.once("error", (error) => { clearTimeout(timer); reject(error); }); activeChild.once("exit", (value) => { clearTimeout(timer); resolve(value); }); });
    assert.equal(code, 0, logs); activeChild = undefined;
    const result = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { artifacts: true, stepResults: true } });
    assert.equal(result.status, "passed", logs); assert(result.qualityFinalizedAt); assert.equal(result.stepResults.length, steps.length);
    return result;
  }
  const baseline = await execute(await dispatch());
  assert.equal((await getQualityVerdict(workspace.id, baseline.id)).status, "passed");
  fixtureLabel = "current";
  const current = await execute(await dispatch());
  const time = Date.now() - 3_600_000;
  await prisma.run.update({ where: { id: baseline.id }, data: { createdAt: new Date(time) } });
  await prisma.run.update({ where: { id: current.id }, data: { createdAt: new Date(time + 5000) } });
  const captures = current.artifacts.filter((artifact) => artifact.category === "dom-snapshot");
  assert.equal(captures.length, steps.length * 2);
  const trees = await Promise.all(captures.map(readStepSnapshot)); assert(trees.every(isStepSnapshot));
  const serialized = JSON.stringify(trees);
  for (const secret of ["environment-private-secret", "unknown-prior-private-value", "unknown-initial-password"]) assert(!serialized.includes(secret), `snapshot must redact ${secret}`);
  assert(trees.some((tree) => tree.phase === "before")); assert(trees.some((tree) => tree.phase === "after"));
  const sensitive = trees.filter((tree) => tree.stepId === "private-input"); assert(sensitive.every((tree) => tree.nodes.find((node) => node.selector === "#private")?.attrs.value === "[REDACTED]"));
  const inspector = await request(`/api/runs/${current.id}/inspector`); assert.equal(inspector.status, 200); assert.match(inspector.headers.get("Cache-Control"), /no-store/);
  assert.equal(inspector.data.provenance.definitionRevisionId, current.definitionRevisionId); assert.equal(inspector.data.provenance.definitionHash, readExecutionDefinition(current.executionDefinition).flow.definitionHash); assert.equal(inspector.data.provenance.deviceProfileKey, current.deviceProfileKey);
  const events = inspector.data.events;
  assert(events.some((event) => event.kind === "console")); assert(events.some((event) => event.kind === "error" && event.message.includes("fixture-async-error"))); assert(events.some((event) => event.kind === "request" && event.data?.status === 500));
  assert(events.some((event) => event.phase === "before")); assert(events.some((event) => event.data?.status === "passed"));
  for (const secret of ["environment-private-secret", "query-private-token", "console-private-token"]) assert(!JSON.stringify(events).includes(secret), `timeline must redact ${secret}`);
  assert(!JSON.stringify(events).includes("?token="), "network evidence must omit token-bearing query strings");
  assert.equal((await request(`/api/runs/${current.id}/inspector`, "GET", undefined, viewerToken)).status, 200);
  assert.equal((await request(`/api/runs/${current.id}/inspector`, "GET", undefined, foreignToken)).status, 404);

  const firstArtifact = captures[0], firstPath = join(process.env.SCREENSHOT_DIR, firstArtifact.key), compressed = await readFile(firstPath);
  assert.equal(compressed[0], 0x1f); assert.equal(compressed[1], 0x8b); assert.equal(createHash("sha256").update(compressed).digest("hex"), firstArtifact.checksum); assert.equal(gunzipSync(compressed).length, JSON.parse(firstArtifact.metadata).uncompressedBytes);
  await prisma.artifact.update({ where: { id: firstArtifact.id }, data: { expiresAt: new Date(Date.now() - 1) } });
  assert.equal((await request(`/api/runs/${current.id}/inspector/snapshots/${firstArtifact.id}`)).status, 410);
  assert.equal((await request(`/api/runs/${current.id}/artifacts/${firstArtifact.id}/download`)).status, 410);
  await prisma.artifact.update({ where: { id: firstArtifact.id }, data: { expiresAt: new Date(Date.now() + 60000) } });
  const corrupt = Buffer.from(compressed); corrupt[corrupt.length - 1] ^= 1; await writeFile(firstPath, corrupt);
  assert.equal((await request(`/api/runs/${current.id}/inspector/snapshots/${firstArtifact.id}`)).status, 409); await writeFile(firstPath, compressed);
  assert.equal((await request(`/api/runs/${current.id}/artifacts/${firstArtifact.id}/download`, "GET", undefined, foreignToken)).status, 404);

  const afterArtifact = captures.find((artifact) => { const meta = JSON.parse(artifact.metadata); return meta.stepId === "change" && meta.phase === "after"; }); assert(afterArtifact);
  const after = await readStepSnapshot(afterArtifact), beforeDelta = await request(`/api/runs/${current.id}/inspector/snapshots/${afterArtifact.id}/compare?against=before`);
  assert.equal(beforeDelta.status, 200); assert.equal(beforeDelta.data.available, true); assert(beforeDelta.data.delta.added > 0); assert(beforeDelta.data.delta.removed > 0); assert(beforeDelta.data.delta.changed > 0);
  const clone = async (extras = {}) => prisma.run.create({ data: { workspaceId: workspace.id, userId: owner.id, flowId: flow.id, environmentId: environment.id, environment: "staging", targetUrl: base, browser: "chromium", deviceProfileKey: "desktop", deviceConfig: baseline.deviceConfig, executionDefinition: baseline.executionDefinition, definitionRevisionId: baseline.definitionRevisionId, environmentSnapshot: baseline.environmentSnapshot, status: "passed", finishedAt: new Date(), qualityFinalizedAt: new Date(), metrics: baseline.metrics, accessibility: baseline.accessibility, visualReviewStatus: "not_required", ...extras } });
  const attach = async (run, snapshot, marker) => { const value = structuredClone(snapshot); value.title = marker; return persistRunObservation(run.id, run.workspaceId, "synthetic-owned-token-123456", { category: "dom-snapshot", mimeType: "application/json", fileName: "snapshot.json", data: JSON.stringify(value), encoding: "utf8", stepIndex: value.stepIndex, stepId: value.stepId, metadata: { attempt: 999, definitionHash: "forged-client-provenance", deviceProfileKey: "forged" } }, [], (action) => prisma.$transaction(action)); };
  const baselineTree = await readStepSnapshot(baseline.artifacts.find((artifact) => { try { const meta = JSON.parse(artifact.metadata); return artifact.category === "dom-snapshot" && meta.stepId === "change" && meta.phase === "after"; } catch { return false; } }));
  const wrong = await clone({ deviceProfileKey: "profile:wrong", createdAt: new Date(time + 1000) }); await attach(wrong, baselineTree, "Wrong profile");
  const parent = await clone({ createdAt: new Date(time + 2000) }); const child = await clone({ retryOfId: parent.id, attempt: 2, createdAt: new Date(time + 3000) }); const forged = await attach(parent, baselineTree, "Non-effective parent");
  const parentVerdict = await getQualityVerdict(workspace.id, parent.id); assert.equal(parentVerdict.status, "passed"); assert.equal(parentVerdict.effectiveRunId, child.id);
  const forgedMeta = JSON.parse(forged.metadata); assert.equal(forgedMeta.attempt, 1); assert.equal(forgedMeta.definitionHash, readExecutionDefinition(parent.executionDefinition).flow.definitionHash); assert.equal(forgedMeta.deviceProfileKey, "desktop");
  const foreignCandidate = await clone({ workspaceId: foreign.id, environmentId: null, createdAt: new Date(time + 4000) }); await attach(foreignCandidate, baselineTree, "Other workspace");
  const passing = await request(`/api/runs/${current.id}/inspector/snapshots/${afterArtifact.id}/compare?against=passing`); assert.equal(passing.status, 200); assert.equal(passing.data.available, true); assert.equal(passing.data.baselineRunId, baseline.id, "cohort/tenant/ineffective retry candidates must never become the passing comparison");

  const node = after.nodes.find((entry) => entry.selector === "#status"); assert(node);
  const body = { snapshotId: afterArtifact.id, nodeId: node.id, assertion: "text_equals", apply: false };
  assert.equal((await request(`/api/runs/${current.id}/inspector/assertions`, "POST", body, viewerToken)).status, 403);
  const draft = await request(`/api/runs/${current.id}/inspector/assertions`, "POST", body); assert.equal(draft.status, 200); assert.equal(draft.data.requiresReview, true); assert.equal(draft.data.step.selector, "#status"); assert.equal(draft.data.step.value, "Changed");
  const beforeApply = JSON.parse((await prisma.flow.findUniqueOrThrow({ where: { id: flow.id } })).steps); assert.equal(beforeApply.length, steps.length);
  const applied = await request(`/api/runs/${current.id}/inspector/assertions`, "POST", { ...body, apply: true }); assert.equal(applied.status, 201, JSON.stringify(applied.data));
  const afterApply = JSON.parse((await prisma.flow.findUniqueOrThrow({ where: { id: flow.id } })).steps); const anchor = afterApply.findIndex((entry) => entry.id === "change"); assert.equal(afterApply[anchor + 1].selector, "#status"); assert.equal(afterApply[anchor + 1].action, "assert"); assert.equal(afterApply[anchor + 2].id, "events");
  assert.equal((await request(`/api/runs/${current.id}/inspector/assertions`, "POST", { ...body, apply: true })).status, 409, "capture cannot overwrite a changed flow revision");
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: current.id } })).executionDefinition, current.executionDefinition, "assertion edits must not change executed evidence");
  const maskedNode = trees[0].nodes.find((entry) => entry.selector === "#private"); assert(maskedNode);
  const maskedArtifact = captures.find((artifact) => JSON.parse(artifact.metadata).stepId === "private-input");
  assert.equal((await request(`/api/runs/${current.id}/inspector/assertions`, "POST", { snapshotId: maskedArtifact.id, nodeId: maskedNode.id, assertion: "value_equals" })).status, 400, "masked data cannot become a literal assertion");

  const malformed = [{ ...after, title: {} }, { ...after, url: {} }, { ...after, capturedAt: "invalid" }, { ...after, warnings: [{}] }, { ...after, targetNodeIds: [{}] }, { ...after, truncated: "yes" }];
  for (const value of malformed) { assert.equal(isStepSnapshot(value), false); await assert.rejects(() => persistRunObservation(current.id, workspace.id, "bad-observation-token", { category: "dom-snapshot", mimeType: "application/json", fileName: "bad.json", data: JSON.stringify(value), encoding: "utf8", stepIndex: after.stepIndex, stepId: after.stepId }, [], (action) => prisma.$transaction(action)), (error) => error.status === 400); }
  const stale = await clone({ status: "running", qualityFinalizedAt: null, workerClaimToken: "stale-observation-token", workerLeaseExpiresAt: new Date(Date.now() - 1), createdAt: new Date(time + 6000) });
  await assert.rejects(() => persistRunObservation(stale.id, workspace.id, "stale-observation-token", { category: "dom-snapshot", mimeType: "application/json", fileName: "stale.json", data: JSON.stringify(after), encoding: "utf8", stepIndex: after.stepIndex, stepId: after.stepId }, [], (action) => withRunClaimWrite(stale.id, "stale-observation-token", action, prisma)), /lease was lost/);
  assert.equal(await prisma.artifact.count({ where: { runId: stale.id } }), 0);
  const leftovers = await readdir(join(process.env.SCREENSHOT_DIR, workspace.id, stale.id), { recursive: true, withFileTypes: true }).catch((error) => { if (error.code === "ENOENT") return []; throw error; }); assert.equal(leftovers.filter((entry) => entry.isFile()).length, 0, "stale artifact ownership must remove uploaded bytes");
  const hostile = structuredClone(after); hostile.nodes[0].children.push({ ref: "evil" }); hostile.nodes.push({ id: "evil", tag: "script", attrs: { src: "https://exfil.test/" }, style: {}, rect: { x: 0, y: 0, width: 1, height: 1 }, children: ["parent.__executed=true"] }); hostile.nodes[0].attrs.onclick = "parent.__executed=true"; hostile.nodes[0].style["background-image"] = "url(https://exfil.test/)";
  const passive = renderSnapshotDocument(hostile); assert(!passive.includes("https://exfil.test/")); assert(!passive.includes("<script")); assert(!passive.includes("onclick=")); assert.match(passive, /default-src 'none'/); assert.match(passive, /script-src 'none'/);
  assert((await readRunObservation(afterArtifact)).nodes.length > 0);
  console.log("Run Inspector passed: real queued workers, before/after DOM+events, private/structural redaction, gzip/checksum/expiry, frozen provenance, safe baseline cohorts/retries, reviewed assertion insertion, tenant/role guards, malformed capture rejection and stale-write byte cleanup.");
} finally { if (activeChild?.exitCode === null) activeChild.kill("SIGKILL"); fixture.closeAllConnections(); await new Promise((resolve) => fixture.close(resolve)); await prisma.$disconnect(); await rm(directory, { recursive: true, force: true }); }
