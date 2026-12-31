import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
const directory = await mkdtemp(join(tmpdir(), "testimprint-report-sdk-")), database = join(directory, "test.db");
Object.assign(process.env, { DATABASE_URL: `file:${database}`, AUTH_SECRET: "report-sdk-auth-secret-at-least32-characters", ENVIRONMENT_SECRET_KEY: "report-sdk-environment-secret-at-least32-characters", NODE_ENV: "test", RUN_QUEUE_WORKER_DISABLED: "1", HEALTH_TICK_DISABLED: "1" });
await writeFile(database, ""); const migrated = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], { env: process.env, encoding: "utf8" }); assert.equal(migrated.status, 0, migrated.stderr || migrated.stdout);
const build = spawnSync("npm", ["run", "build", "--workspace", "@testimprint/cli"], { env: process.env, encoding: "utf8" }); assert.equal(build.status, 0, build.stderr || build.stdout);
const { prisma } = await import("../src/server/db.ts"), { app } = await import("../src/server/app.ts"), { hashOpaqueToken } = await import("../src/server/connector-auth.ts"); const { TestImprintClient, TestImprintError } = await import("../packages/sdk/src/index.ts"); const { parseJUnitXml } = await import("../src/lib/reports/index.ts"); const { inspectZip } = await import("../src/lib/runner/advanced-downloads.ts");
const server = createServer(async (request, response) => {
  if (request.url === "/__sdk_slow") { response.writeHead(200, { "Content-Type": "text/plain" }); response.flushHeaders(); setTimeout(() => response.end("late body"), 200); return; }
  if (request.url === "/__sdk_big") { response.end(Buffer.alloc(2048, 255)); return; }
  try { const chunks = []; for await (const chunk of request) chunks.push(chunk); const result = await app.request(`http://localhost${request.url}`, { method: request.method, headers: Object.fromEntries(Object.entries(request.headers).map(([key, value]) => [key, Array.isArray(value) ? value.join(",") : value || ""])), ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }); response.writeHead(result.status, Object.fromEntries(result.headers)); response.end(Buffer.from(await result.arrayBuffer())); } catch (error) { response.writeHead(500); response.end(String(error)); }
}); await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); const origin = `http://127.0.0.1:${server.address().port}`;
let apiKey;
async function cli(args, input) { const child = spawn(process.execPath, [resolve("packages/cli/dist/index.js"), ...args, "--api", origin], { env: { ...process.env, TESTIMPRINT_API_KEY: apiKey }, stdio: ["pipe", "pipe", "pipe"] }); let stdout = "", stderr = ""; child.stdout.on("data", (value) => { stdout += value; }); child.stderr.on("data", (value) => { stderr += value; }); if (input !== undefined) child.stdin.end(input); else child.stdin.end(); const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); }); return { code, stdout, stderr }; }
try {
  const owner = await prisma.user.create({ data: { email: "owner@report-sdk.test", password: "unused", workspace: "Reports" } }); const workspace = await prisma.workspace.create({ data: { name: "Reports", slug: "report-sdk", ownerId: owner.id } }); await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: owner.id, role: "owner" } }); apiKey = `qvk_${randomBytes(24).toString("hex")}`; await prisma.apiKey.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "SDK test", tokenHash: hashOpaqueToken(apiKey), prefix: apiKey.slice(0, 12), scopes: '["*"]' } });
  const client = new TestImprintClient({ apiUrl: origin, apiKey }); const xml = '<testsuites name="SDK report suite"><testsuite name="Feature"><testcase name="passes" classname="ApiTest" time="0.01"/><testcase name="not configured" classname="ApiTest"><skipped message="Optional feature"/></testcase></testsuite></testsuites>';
  // Empty shards must leave their report IDs available for corrected output.
  await assert.rejects(client.imports.junit('<testsuite name="Empty" tests="0"/>', {
    framework: "pest", reportId: "ci-sdk-1", suiteName: "SDK report suite",
  }), error => error instanceof TestImprintError && error.status === 400 && /at least one test result/.test(error.message));
  const empty = await cli(["import", "-", "--format", "json", "--report-id", "json-cli-1"],
    JSON.stringify({ framework: "junit", suiteName: "Empty", results: [] }));
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /at least one test result/);
  assert.equal(await prisma.importedReport.count(), 0);
  assert.equal(await prisma.suite.count(), 0);
  assert.equal(await prisma.run.count(), 0);
  const imported = await client.imports.junit(xml, { framework: "pest", reportId: "ci-sdk-1", suiteName: "SDK report suite" }); assert.equal(imported.imported, 2); assert.equal(imported.framework, "pest");
  const reports = await client.reports.listImports(); assert(reports.items.some((item) => item.reportId === "ci-sdk-1")); const skipped = await prisma.run.findFirstOrThrow({ where: { importedReportId: reports.items.find((item) => item.reportId === "ci-sdk-1").id, status: "skipped" } }); assert.equal(parseJUnitXml(await client.reports.runJUnit(skipped.id)).results[0].status, "skipped");
  const file = join(directory, "pest.xml"); await writeFile(file, xml); const uploaded = await cli(["import", file, "--framework", "pest", "--report-id", "ci-cli-2", "--suite", "SDK report suite"]); assert.equal(uploaded.code, 0, uploaded.stderr); assert.match(uploaded.stdout, /Imported2|Imported 2/);
  const duplicated = await cli(["import", "-", "--format", "junit", "--framework", "pest", "--report-id", "ci-cli-2", "--suite", "SDK report suite"], xml); assert.equal(duplicated.code, 0, duplicated.stderr); assert.equal(await prisma.importedReport.count({ where: { workspaceId: workspace.id, reportId: "ci-cli-2" } }), 1);
  const listed = await cli(["reports", "list"]); assert.equal(listed.code, 0); assert(listed.stdout.includes("ci-cli-2"));
  const suite = await prisma.suite.findFirstOrThrow({ where: { workspaceId: workspace.id, name: "SDK report suite" } }); const batches = await client.reports.batches(suite.id); assert(batches.items.length >= 2); const batchId = batches.items[0].id; assert.equal(parseJUnitXml(await client.reports.suiteJUnit(suite.id, batchId)).results.length, 2);
  const batchList = await cli(["reports", "batches", suite.id]); assert.equal(batchList.code, 0); assert(batchList.stdout.includes(batchId)); const missingBatch = await cli(["reports", "export", "--suite", suite.id]); assert.equal(missingBatch.code, 1); assert.match(missingBatch.stderr, /require --batch/);
  const output = join(directory, "export.xml"); const exported = await cli(["reports", "export", "--suite", suite.id, "--batch", batchId, "--output", output]); assert.equal(exported.code, 0, exported.stderr); assert.equal(parseJUnitXml(await readFile(output, "utf8")).results.length, 2);
  const overwrite = await cli(["reports", "export", "--run", skipped.id, "--output", output]); assert.equal(overwrite.code, 1); assert.match(overwrite.stderr, /already exists/); const forced = await cli(["reports", "export", "--run", skipped.id, "--output", output, "--force"]); assert.equal(forced.code, 0); assert.equal(parseJUnitXml(await readFile(output, "utf8")).results[0].status, "skipped");
  const raw = await cli(["reports", "export", "--run", skipped.id]); assert.equal(raw.code, 0); assert(raw.stdout.startsWith("<?xml")); assert.equal(parseJUnitXml(raw.stdout).results[0].status, "skipped");
  const json = await cli(["import", "-", "--format", "json", "--report-id", "json-cli-1"], JSON.stringify({ framework: "junit", results: [{ title: "infra error", status: "error", errorMessage: "Connection refused" }] })); assert.equal(json.code, 0, json.stderr); const invalid = await cli(["import", "-", "--format", "json"], "<testsuite/>"); assert.equal(invalid.code, 1); assert.match(invalid.stderr, /valid JSON/);
  const targets = await client.automation.targets(); assert.equal(targets.targets.length, 5); const flow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: owner.id, name: "Generate SDK project", source: "web", steps: JSON.stringify([{ id: "open", action: "navigate", selector: "", value: "https://app.example.test", url: "https://app.example.test", tag_name: "", source: "test", timestamp: 0 }]), stepCount: 1 } });
  const preview = await client.automation.preview(flow.id, { target: "playwright-ts", targetUrl: "https://app.example.test", includePlatformPolicies: false }); assert.equal(preview.canExport, true, JSON.stringify(preview.issues)); const bytes = await client.automation.bundle(flow.id, { target: "playwright-ts", targetUrl: "https://app.example.test", includePlatformPolicies: false, generationId: preview.generationId, expectedDefinitionHash: preview.definitionHash }); assert(bytes instanceof Uint8Array); assert.equal(bytes[0], 0x50); assert.equal(bytes[1], 0x4b); const entries = inspectZip(Buffer.from(bytes)); assert(entries.has("package.json")); assert(entries.size >= 3);
  const {project} = await client.projects.create({ name: "Checkout" });
  assert.equal((await client.projects.list()).projects[0].id, project.id);
  assert.equal((await client.projects.update(project.id, {description: "Payments"})).project.description, "Payments");
  assert.match((await cli(["projects", "list"])).stdout, /Checkout/);
  const scoped = await cli(["import", file, "--framework", "pest", "--report-id", "cli-project", "--project", "cHECKout", "--suite", "SDK report suite"]);
  assert.equal(scoped.code, 0, scoped.stderr);
  assert.equal((await client.suites.list({projectId:project.id}))[0].id, suite.id);
  assert.equal((await client.flows.list({projectId:project.id})).length, 2);
  assert.equal((await client.runs.list({projectId:project.id})).length, 6);
  for (const resource of ["flows", "runs", "suites"]) {
    const res = await cli([resource, "list", "--project", "checkout"]);
    assert.equal(res.code,0,res.stderr);
    assert(!res.stdout.includes("no rows"));
  }
  const missing = await cli(["flows", "list", "--project", "typo"]);
  assert.equal(missing.code,1);
  assert.match(missing.stderr,/Checkout/);
  assert.equal((await client.projects.move({projectId:null, suiteIds:[suite.id]})).moved.suites,1);
  assert.equal((await client.projects.delete(project.id)).moved.tests,2);
  // Simulate a worker finishing after the route reads details but before it
  // computes the verdict. Do this on both a root run and the requested retry.
  const data = { workspaceId: workspace.id, userId: owner.id, flowId: flow.id, targetUrl: "https://app.example.test", maxAttempts: 2 };
  const root = await prisma.run.create({ data: { ...data, status: "failed", qualityFinalizedAt: new Date() } });
  for (const retry of [false, true]) {
    const pending = await prisma.run.create({ data: {
      ...data, status: "running", ...(retry && { attempt: 2, retryOfId: root.id }),
    } });
    const read = prisma.run.findFirst;
    let completed = false;
    prisma.run.findFirst = async args => {
      const row = await read(args);
      if (row?.id === pending.id && args.include?.stepResults && !completed) {
        completed = true;
        await prisma.run.update({ where: { id: pending.id }, data: {
          status: "passed", finishedAt: new Date(), qualityFinalizedAt: new Date(),
        } });
      }
      return row;
    };
    try {
      const states = [];
      const final = await client.runs.waitFor(pending.id, {
        timeoutMs: 5000, pollIntervalMs: 1,
        onUpdate: row => states.push([row.status, row.qualityVerdict.status]),
      });
      assert.equal(completed, true);
      assert.deepEqual(states, [["running", "pending"], ["passed", "passed"]]);
      assert.equal(final.qualityVerdict.rootRunId, retry ? root.id : pending.id);
      assert.equal(final.qualityVerdict.effectiveRunId, pending.id);
    } finally {
      prisma.run.findFirst = read;
    }
  }
  const short = new TestImprintClient({ apiUrl: origin, timeoutMs: 30 }); await assert.rejects(short.request("GET", "/__sdk_slow", { responseType: "text" }), (error) => error instanceof TestImprintError && /timed out/.test(error.message)); await assert.rejects(client.request("GET", "/__sdk_big", { responseType: "bytes", maxBytes: 1000 }), /exceeds1000|exceeds 1000/);
  console.log("Report SDK/CLI passed: actual authenticated imports, duplicate identity, skipped XML, explicit batch export/stdout/files, overwrite guards, JSON autodetection, binary project ZIP, body timeout and byte bounds.");
} finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await prisma.$disconnect(); await rm(directory, { recursive: true, force: true }); }
