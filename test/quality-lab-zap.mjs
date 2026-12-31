import assert from "node:assert/strict";
import { createServer } from "node:http";
import { executeZap, qualityEngineCapabilities } from "../src/lib/quality-lab/runtime.ts";

let requests = 0;
const server = createServer((_request, response) => {
  requests++;
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end("<!doctype html><title>Owned scanner fixture</title>");
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
Object.assign(process.env, {
  ALLOW_PRIVATE_TESTING_SERVICES: "1",
  QUALITY_LAB_ZAP_ALLOWED_ORIGINS: JSON.stringify({ fixture: [origin] }),
  QUALITY_LAB_ZAP_COMMAND: JSON.stringify([process.execPath, "-e", "process.exit(0)", "-quickurl", "{target}", "-quickout", "{report}"]),
});
try {
  assert.equal(qualityEngineCapabilities("fixture").zap.configured, false);
  await assert.rejects(
    executeZap({ targetUrl: origin, maximumRisk: 0, authorized: true, _workspaceId: "fixture" }),
    /zap-baseline\.py/,
  );
  process.env.QUALITY_LAB_ZAP_COMMAND = JSON.stringify([
    "sh", "-c", "exit 0", "zap-baseline.py", "-t", "{target}", "-J", "{report}",
  ]);
  assert.equal(qualityEngineCapabilities("fixture").zap.configured, false);
  await assert.rejects(
    executeZap({ targetUrl: origin, maximumRisk: 0, authorized: true, _workspaceId: "fixture" }),
    /directly invoke zap-baseline\.py/,
  );
  assert.equal(requests, 0, "Unverified quick-scan commands must fail before target access.");
  console.log("Legacy ZAP quick-scan command rejected; baseline requires zap-baseline.py and exact target/report flags.");
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
