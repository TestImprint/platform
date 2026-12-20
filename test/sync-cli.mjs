import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

const run = promisify(execFile);
const directory = await mkdtemp(join(tmpdir(), "ti-cli-sync-"));
const requests = [];
const revision = "1".repeat(64);
const original = 'test("Visible", async () => {});';
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  requests.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(req.url === "/api/sync/preview" ? {
    revision, warnings: [], rows: [
      { kind: "case", key: "one", state: "pull", remote: { title: "Visible" }, changes: [] },
      { kind: "case", key: "two", state: "push", local: { title: "Second" }, changes: [] },
      { kind: "case", key: "three", state: "conflict", local: { title: "Conflicting" }, changes: [] },
    ],
  } : { pulled: 1, pushed: 1, files: [{ path: "sub/cart.spec.ts", content: "// linked\n" + original }], warnings: [], errors: [] }));
});
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const dir = join(directory, "tests"), output = join(directory, "linked");
  await mkdir(join(dir, "sub"), { recursive: true });
  const file = join(dir, "sub", "cart.spec.ts");
  await writeFile(file, original);
  await writeFile(join(dir, "helper.ts"), "ignored");
  await symlink(file, join(dir, "link.spec.ts"));
  const cli = (...args) => run(process.execPath, [
    "--import", "tsx", "packages/cli/src/index.ts", "sync", "playwright", "--project", "Checkout", "--dir", dir, "--json", ...args,
  ], { env: { ...process.env, HOME: directory, TESTIMPRINT_API_KEY: "fixture", TESTIMPRINT_API_URL: "http://127.0.0.1:" + server.address().port } });
  const preview = JSON.parse((await cli()).stdout);
  assert.equal(preview.actions.length, 2);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].auth, "Bearer fixture");
  assert.deepEqual(requests[0].body.files, [{ path: "sub/cart.spec.ts", content: original }]);
  await assert.rejects(cli("--apply", "stale", "--direction", "both", "--output", output), /Inputs changed/);
  await assert.rejects(cli("--apply", revision, "--direction", "both", "--output", dir), /EEXIST/);
  await cli("--apply", revision, "--direction", "both", "--output", output);
  assert.equal(requests.filter(r => r.path === "/api/sync/apply").length, 1);
  assert.deepEqual(requests.at(-1).body.actions, [{ key: "one", direction: "pull" }, { key: "two", direction: "push" }]);
  assert.equal(await readFile(file, "utf8"), original);
  assert.equal(await readFile(join(output, "sub", "cart.spec.ts"), "utf8"), "// linked\n" + original);
  console.log("CLI sync passed selective folder upload, preview, stale and conflicting edits, and exclusive linked output.");
} finally {
  server.close();
  await rm(directory, { recursive: true, force: true });
}
