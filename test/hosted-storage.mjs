import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { mock } from "node:test";
import { S3Client } from "@aws-sdk/client-s3";

const directory = await mkdtemp(join(tmpdir(), "testimprint-storage-"));
const options = { namespace: "screenshots", localRoot: directory, localReference: "relative" };
const data = Buffer.from("test evidence");
const hash = createHash("sha256").update(data).digest("hex");
Object.assign(process.env, {
  ARTIFACT_STORAGE_PROVIDER: "local", S3_BUCKET: "private-artifacts", S3_PREFIX: "pilot",
  S3_FORCE_PATH_STYLE: "true", S3_REGION: "auto", AWS_ACCESS_KEY_ID: "test-access",
  AWS_SECRET_ACCESS_KEY: "test-only-placeholder", AWS_EC2_METADATA_DISABLED: "true",
  AWS_CONFIG_FILE: join(directory, "no-config"), AWS_SHARED_CREDENTIALS_FILE: join(directory, "no-credentials"),
});
delete process.env.AWS_PROFILE;
delete process.env.AWS_SESSION_TOKEN;

// Keep the SDK's serialization, checksum and signing middleware intact.
// Only the final HTTP transport is replaced. No requests leave this process.
const requests = [];
let corrupted = false;
const send = S3Client.prototype.send;
mock.method(S3Client.prototype, "send", function (...args) {
  this.config.requestHandler.handle = async (request) => {
    requests.push(request);
    const get = request.method === "GET";
    return { response: {
      statusCode: request.method === "DELETE" ? 204 : 200,
      headers: get ? { "x-amz-meta-testimprint-sha256": hash } : {},
      body: Readable.from(get ? [corrupted ? Buffer.from("damaged") : data] : []),
    } };
  };
  return send.apply(this, args);
});

try {
  const { createArtifactStore } = await import("../src/server/artifact-storage.ts");
  const store = createArtifactStore(options);
  const local = await store.put("local.png", data, "image/png");
  assert.equal(local.checksum, hash);
  assert.deepEqual(await store.get(local.reference), data);
  assert.equal(await store.signedDownloadUrl(local.reference), null);
  await store.delete(local.reference);
  assert.equal(requests.length, 0);

  process.env.ARTIFACT_STORAGE_PROVIDER = "s3";
  process.env.S3_ENDPOINT = "https://example.r2.cloudflarestorage.com";
  const artifact = await store.put("run/step.png", data, "image/png");
  assert.equal(artifact.reference, "s3://private-artifacts/pilot/screenshots/run/step.png");
  assert.equal(artifact.checksum, hash);
  const [put] = requests;
  assert.equal(put.hostname, "example.r2.cloudflarestorage.com");
  assert.equal(put.path, "/private-artifacts/pilot/screenshots/run/step.png");
  assert.deepEqual(put.body, data);
  assert.equal(put.headers["content-md5"], createHash("md5").update(data).digest("base64"));
  assert.equal(put.headers["x-amz-meta-testimprint-sha256"], hash);
  assert.ok(!Object.keys(put.headers).some(name => name.startsWith("x-amz-checksum-")));
  assert.deepEqual(await store.get(artifact.reference), data);
  const url = new URL(await store.signedDownloadUrl(artifact.reference, 180));
  assert.equal(url.hostname, put.hostname);
  assert.equal(url.pathname, put.path);
  assert.equal(url.searchParams.get("X-Amz-Expires"), "180");
  assert.ok(url.searchParams.has("X-Amz-Signature"));
  corrupted = true;
  await assert.rejects(store.get(artifact.reference), /checksum mismatch/);
  await store.delete(artifact.reference);
  assert.deepEqual(requests.map(item => item.method), ["PUT", "GET", "GET", "DELETE"]);
  assert.ok(requests.every(item => item.path === put.path));

  // A second module instance starts with a fresh SDK client, like a restart.
  process.env.S3_ENDPOINT = "https://example.r2.cloudflarestorage.com.example.invalid";
  process.env.S3_REGION = "us-east-1";
  const ordinary = await import("../src/server/artifact-storage.ts?ordinary-s3");
  await ordinary.createArtifactStore(options).put("run/step.png", data, "image/png");
  const s3 = requests.at(-1);
  assert.equal(s3.headers["x-amz-checksum-sha256"], Buffer.from(hash, "hex").toString("base64"));
  assert.equal(s3.headers["content-md5"], undefined);
  console.log("Local, S3 and mocked R2 artifact uploads, downloads, integrity, signing and deletion passed.");
} finally {
  mock.restoreAll();
  await rm(directory, { recursive: true, force: true });
}
