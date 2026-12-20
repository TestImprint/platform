import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { importApiCollection } from "../src/lib/api-import.ts";

const execute = promisify(execFile);
const directory = await mkdtemp(join(tmpdir(), "testimprint-soap-worker-"));
const database = join(directory, "test.db");
const env = {
  NODE_ENV: "test", DATABASE_URL: "file:" + database, CHECKPOINT_DISABLE: "1",
  ENVIRONMENT_SECRET_KEY: "disposable-soap-worker-encryption-secret",
  ALLOW_PRIVATE_API_TARGETS: "1", SCREENSHOT_DIR: join(directory, "screenshots"),
  SNAPSHOT_DIR: join(directory, "snapshots"), RUN_QUEUE_WORKER_DISABLED: "1",
  TESTIMPRINT_ISOLATED_RUNNER: "1", DOTENV_CONFIG_PATH: process.platform === "win32" ? "NUL" : "/dev/null",
};
for (const key of ["PATH", "HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR", "SYSTEMROOT"]) {
  if (process.env[key]) env[key] = process.env[key];
}
Object.assign(process.env, env);

const requests = [];
const fixture = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  requests.push({ url: req.url, method: req.method, headers: req.headers, body });
  const v12 = req.url === "/expected";
  const envelope = v12 ? "http://www.w3.org/2003/05/soap-envelope" : "http://schemas.xmlsoap.org/soap/envelope/";
  const content = v12
    ? '<s:Fault><s:Code><s:Value>s:Receiver</s:Value></s:Code><s:Reason><s:Text xml:lang="en">Not ready</s:Text></s:Reason></s:Fault>'
    : req.url === "/unexpected"
      ? "<s:Fault><faultcode>s:Server</faultcode><faultstring>Rejected</faultstring><detail><token>private-fault</token></detail></s:Fault>"
      : '<r:GetOrderResponse xmlns:r="urn:orders">private-order&#38;42&lt;7&gt;</r:GetOrderResponse>';
  res.writeHead(v12 ? 500 : 200, { "Content-Type": v12 ? "application/soap+xml" : "text/xml" });
  res.end('<s:Envelope xmlns:s="' + envelope + '"><s:Body>' + content + '</s:Body></s:Envelope>');
});

let prisma;
try {
  await writeFile(database, "");
  await execute(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env, timeout: 60_000 });
  ({ prisma } = await import("../src/server/db.ts"));
  const { freezeFlowDefinition, freezeRunEnvironment } = await import("../src/server/definitions.ts");
  const { encryptSecret } = await import("../src/server/secret-crypto.ts");
  const wsdl = await readFile(new URL("./fixtures/orders.wsdl", import.meta.url), "utf8");
  await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
  const targetUrl = "http://127.0.0.1:" + fixture.address().port;
  const user = await prisma.user.create({ data: { email: "runner@soap.test", workspace: "Fixture", password: "" } });
  const { id: workspaceId } = await prisma.workspace.create({ data: {
    name: "Fixture", slug: "fixture", ownerId: user.id, members: { create: { userId: user.id, role: "owner" } },
  } });
  const { id: environmentId } = await prisma.environment.create({ data: {
    workspaceId, name: "soap", label: "SOAP", baseUrl: targetUrl,
    variables: { create: [{ key: "ORDER_ID", value: encryptSecret("private-order&42<7>"), isSecret: true }] },
  } });
  const environmentSnapshot = await freezeRunEnvironment(prisma, workspaceId, environmentId, targetUrl);
  // All three runs use the encrypted snapshot, even if the live variable rotates.
  await prisma.environmentVariable.updateMany({ where: { environmentId }, data: { value: encryptSecret("rotated-order") } });

  async function run(path, binding, assertions, expectedStatus) {
    const step = importApiCollection(wsdl, targetUrl + path)[binding];
    assert.equal(step.api.url, targetUrl + path);
    step.api.body = step.api.body.replace("{{orderId}}", "{{ORDER_ID}}");
    step.api.assertions = assertions;
    const flow = await prisma.flow.create({ data: {
      workspaceId, userId: user.id, name: "Orders " + path, source: "api", steps: JSON.stringify([step]), stepCount: 1,
    } });
    const frozen = await freezeFlowDefinition(prisma, workspaceId, flow.id, user.id);
    const queued = await prisma.run.create({ data: {
      ...frozen, workspaceId, userId: user.id, flowId: flow.id, targetUrl, environmentId, environmentSnapshot,
    } });
    const { stdout, stderr } = await execute(process.execPath,
      ["--import", "tsx", "src/lib/runner/execute.ts", queued.id], { env, timeout: 60_000 });
    const result = await prisma.run.findUniqueOrThrow({ where: { id: queued.id }, include: { stepResults: true } });
    assert.doesNotMatch(JSON.stringify(result) + stdout + stderr, /private-order|rotated-order|private-fault/);
    assert.equal(result.status, expectedStatus, JSON.stringify(result.stepResults.map(row => row.errorMessage)));
    assert(result.qualityFinalizedAt);
    assert.equal(result.workerClaimToken, null);
    assert.equal(result.stepResults.length, 1);
    const saved = result.stepResults[0];
    assert.equal(saved.status, expectedStatus);
    assert.equal(saved.stepId, step.id);
    const evidence = JSON.parse(saved.apiResult);
    assert.equal(evidence.request.body, "[REDACTED XML]");
    assert.equal(requests.length, 1);
    const request = requests.pop();
    assert.equal(request.url, path);
    assert.equal(request.method, "POST");
    assert.ok(request.body.includes("private-order&amp;42&lt;7&gt;"), "Expected one XML escape of the frozen secret");
    if (binding === 0) assert.equal(request.headers.soapaction, '"urn:orders:GetOrder"');
    else assert.match(request.headers["content-type"], /application\/soap\+xml.*action="urn:orders:GetOrder"/);
    return { ...evidence, error: saved.errorMessage };
  }

  const success = await run("/success", 0, {
    soapFault: "reject", namespaces: { o: "urn:orders" },
    xml: [{ path: "/Envelope/Body/o:GetOrderResponse", operator: "equals", value: "{{ORDER_ID}}" }],
  }, "passed");
  assert.equal(success.status, 200);
  assert.equal(success.response.body, "[REDACTED XML]");
  assert.ok(success.assertions.some(check => check.label.includes("XPath") && check.passed));

  const failure = await run("/unexpected", 0, { status: 200 }, "failed");
  assert.equal(failure.status, 200);
  assert.equal(failure.response.body, "[REDACTED XML]");
  assert.match(failure.error, /SOAP Fault/);
  assert.deepEqual(failure.assertions.map(check => check.passed), [true, false]);

  const expected = await run("/expected", 1, {
    status: 500, soapFault: "expect",
    xml: [{ path: "//Reason/Text", operator: "equals", value: "Not ready" }],
  }, "passed");
  assert.equal(expected.status, 500);
  assert.match(expected.response.body, /Not ready/);
  assert.deepEqual(expected.assertions.map(check => check.passed), [true, true, true]);
  console.log("SOAP worker passed WSDL import, XPath, automatic and expected faults, snapshot escaping and saved evidence redaction.");
} finally {
  if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
  await prisma?.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
