import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = await mkdtemp(join(tmpdir(), "testimprint-sbom-cli-"));
const file = join(scratch, "inventory.json");
const report = { bomFormat: "CycloneDX", specVersion: "1.6", version: 1,
  metadata: { author: "private-project-name" },
  components: [{ type: "library", name: "example", version: "1.2.3", purl: "pkg:npm/example@1.2.3" }] };
const original = {
  argv: process.argv, fetch: globalThis.fetch, log: console.log, error: console.error,
  exit: process.exitCode, api: process.env.TESTIMPRINT_API_URL, key: process.env.TESTIMPRINT_API_KEY,
};
const logs = [];
let calls = 0;
let responseStatus = 201;
let receipt = { id: "sbom-fixture-1", format: "cyclonedx-json", status: "reported", total: 1,
  commitSha: "abcdef0123" };
try {
  await writeFile(file, JSON.stringify(report));
  process.env.TESTIMPRINT_API_URL = "https://appliance.test";
  process.env.TESTIMPRINT_API_KEY = "private-api-key";
  process.argv = ["node", "cli", file, "Checkout inventory", "ABCDEF0123"];
  console.log = console.error = value => logs.push(String(value));
  globalThis.fetch = async (url, options) => {
    calls++;
    assert.equal(url.href, "https://appliance.test/api/quality/security-sboms");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer private-api-key");
    assert.equal(options.method, "POST");
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload, { name: "Checkout inventory", commitSha: "ABCDEF0123", report });
    return Response.json(receipt, { status: responseStatus });
  };
  await import("../public/testimprint-security-sbom.mjs?success");
  assert.equal(process.exitCode, 0);
  assert.deepEqual(JSON.parse(logs.at(-1)), { id: "sbom-fixture-1", status: "reported", components: 1 });

  receipt = { ...receipt, format: "sarif" };
  await import("../public/testimprint-security-sbom.mjs?bad-receipt");
  assert.equal(process.exitCode, 2);
  responseStatus = 400;
  await import("../public/testimprint-security-sbom.mjs?rejected");
  assert.equal(process.exitCode, 2);
  assert.equal(calls, 3);

  responseStatus = 201;
  process.env.TESTIMPRINT_API_URL = "http://appliance.test";
  await import("../public/testimprint-security-sbom.mjs?insecure");
  assert.equal(process.exitCode, 2);
  assert.equal(calls, 3);
  process.env.TESTIMPRINT_API_URL = "https://appliance.test";
  await writeFile(file, JSON.stringify({ ...report, bomFormat: "Other" }));
  await import("../public/testimprint-security-sbom.mjs?wrong-format");
  assert.equal(process.exitCode, 2);
  await writeFile(file, "private-project-name" + "X".repeat(4 * 1024 * 1024));
  await import("../public/testimprint-security-sbom.mjs?oversize");
  assert.equal(process.exitCode, 2);
  assert.equal(calls, 3);
  assert.doesNotMatch(logs.join(" "), /private-project-name|private-api-key|pkg:npm/);
} finally {
  process.argv = original.argv;
  globalThis.fetch = original.fetch;
  console.log = original.log;
  console.error = original.error;
  process.exitCode = original.exit;
  if (original.api === undefined) delete process.env.TESTIMPRINT_API_URL;
  else process.env.TESTIMPRINT_API_URL = original.api;
  if (original.key === undefined) delete process.env.TESTIMPRINT_API_KEY;
  else process.env.TESTIMPRINT_API_KEY = original.key;
  await rm(scratch, { recursive: true, force: true });
}
console.log("SBOM CI upload and privacy checks passed.");
