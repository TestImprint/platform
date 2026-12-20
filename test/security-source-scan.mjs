import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { scanSource } from "../public/testimprint-source-scan.mjs";
import { parseSecurityReport } from "../src/lib/security-reports.ts";

const execute = promisify(execFile);
const script = resolve("public/testimprint-source-scan.mjs");
const scratch = await mkdtemp(join(tmpdir(), "testimprint-source-scan-"));
try {
const source = join(scratch, "source");
await mkdir(join(source, "src"), { recursive: true });
await mkdir(join(source, "node_modules"));
await mkdir(join(source, "dist"));

const githubA = "ghp_" + "A".repeat(36);
const githubB = "ghp_" + "B".repeat(36);
const stripe = "sk_live_" + "C".repeat(24);
const slack = "xoxb-" + "1234567890-" + "D".repeat(20);
const aws = "AKIA" + "E".repeat(16);
const temporaryAws = "ASIA" + "F".repeat(16);
const keyBody = "F".repeat(64);
const encryptedKeyBody = "G".repeat(64);
const traditionalKeyBody = "H".repeat(64);
const ignored = "ghp_" + "Z".repeat(36);
await writeFile(join(source, "src", "first.ts"), `const a = "${githubA}";\nconst b = "${stripe}";\n`);
await writeFile(join(source, "src", "second.ts"), `const a = "${githubB}";\nconst b = "${slack}";\n`);
await writeFile(join(source, ".env.local"), `AWS_ACCESS_KEY_ID=${aws}\nAWS_TEMPORARY_KEY_ID=${temporaryAws}\n`);
await writeFile(join(source, "identity.pem"), `-----BEGIN PRIVATE KEY-----\n${keyBody}\n-----END PRIVATE KEY-----\n`);
await writeFile(join(source, "encrypted.key"), `-----BEGIN ENCRYPTED PRIVATE KEY-----\n${encryptedKeyBody}\n-----END ENCRYPTED PRIVATE KEY-----\n`);
await writeFile(join(source, "traditional.pem"), `-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,1234567890ABCDEF\n\n${traditionalKeyBody}\n-----END RSA PRIVATE KEY-----\n`);
await writeFile(join(source, "node_modules", "ignored.js"), ignored);
await writeFile(join(source, "dist", "ignored.js"), ignored);
await writeFile(join(source, "photo.png"), Buffer.from([0, 1, 2, 3]));
const outside = join(scratch, "outside.ts");
await writeFile(outside, ignored);
await symlink(outside, join(source, "outside-link.ts"));

const output = join(source, "source-secrets.sarif");
await execute(process.execPath, [script, source, output]);
const reportText = await readFile(output, "utf8");
const report = JSON.parse(reportText);
assert.equal(report.version, "2.1.0");
assert.deepEqual(report.runs[0].invocations, [{ executionSuccessful: true }]);
assert.equal(report.runs[0].tool.driver.name, "TestImprint source and Dockerfile checks v2");
assert.equal(report.runs[0].tool.driver.semanticVersion, "2.0.0");
assert.deepEqual(report.runs[0].results.map(result => result.ruleId).sort(),
  ["SEC101", "SEC101", "SEC102", "SEC103", "SEC104", "SEC104", "SEC104", "SEC105", "SEC105"]);
assert.equal(report.runs[0].results.length, 9);
const paths = [".env.local", "encrypted.key", "identity.pem", "src/first.ts", "src/second.ts", "traditional.pem"];
assert.equal(report.runs[0].properties.securityScanScope,
  createHash("sha256").update(JSON.stringify(paths)).digest("hex"));
for (const secret of [githubA, githubB, stripe, slack, aws, temporaryAws, keyBody, encryptedKeyBody, traditionalKeyBody, ignored]) {
  assert(!reportText.includes(secret), "SARIF must not contain matched or ignored secret values");
}
assert(!reportText.includes("node_modules") && !reportText.includes("outside-link"));
assert((await stat(output)).size < 4 * 1024 * 1024);

// The server import retains one item per location, but stores neither the
// matched source nor the locations that came from the local SARIF artifact.
const identify = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const summary = parseSecurityReport("sarif", report, identify);
assert.equal(summary.total, 9);
assert.equal(summary.truncated, false);
const stored = JSON.stringify(summary);
for (const privatePart of [githubA, githubB, stripe, slack, aws, temporaryAws, keyBody, encryptedKeyBody, traditionalKeyBody,
  "src/first.ts", "identity.pem", "encrypted.key", ".env.local"]) {
  assert(!stored.includes(privatePart), "saved summary must discard source and location");
}
const firstRule = summary.findings.filter(finding => finding.id === "SEC101");
assert.equal(firstRule.length, 2);
assert.notEqual(firstRule[0].fingerprint, firstRule[1].fingerprint);

// A completed report is exclusive: an old artifact cannot be overwritten or
// mistaken for a fresh result after a failed rerun.
await assert.rejects(execute(process.execPath, [script, source, output]), error => {
  assert.equal(error.code, 2);
  assert.match(error.stderr, /Output file already exists/);
  assert(!error.stderr.includes(source));
  return true;
});
assert.equal(await readFile(output, "utf8"), reportText);

const tooLarge = join(scratch, "too-large");
await mkdir(tooLarge);
await writeFile(join(tooLarge, "oversize.ts"), Buffer.alloc(2 * 1024 * 1024 + 1, 65));
const missingArtifact = join(scratch, "missing.sarif");
await assert.rejects(execute(process.execPath, [script, tooLarge, missingArtifact]), error => {
  assert.equal(error.code, 2);
  assert.match(error.stderr, /size limit/);
  assert(!error.stderr.includes("oversize.ts") && !error.stderr.includes(tooLarge));
  return true;
});
await assert.rejects(stat(missingArtifact), { code: "ENOENT" });

const unexpectedBinary = join(scratch, "unexpected-binary");
await mkdir(unexpectedBinary);
await writeFile(join(unexpectedBinary, "config.cfg"), Buffer.from([65, 0, 66]));
await assert.rejects(scanSource(unexpectedBinary), /non-text file/);
await assert.rejects(scanSource(source, { files: 2 }), /too many files/);
await assert.rejects(scanSource(source, { entries: 2 }), /too many entries/);
const empty = join(scratch, "empty");
await mkdir(empty);
await assert.rejects(scanSource(empty), /no eligible files/);
await assert.rejects(scanSource(join(source, "outside-link.ts")), /real source directory/);

const dockerSource = join(scratch, "docker-source");
await mkdir(dockerSource);
const checksum = "a".repeat(64);
await writeFile(join(dockerSource, "Dockerfile"), [
  "# syntax=docker/dockerfile:1.7",
  "ARG SAFE_BUILD=value AWS_SECRET_ACCESS_KEY=private-build-value",
  "FROM alpine AS build",
  "USER root",
  "FROM alpine:3.21 AS runtime",
  "ENV SAFE=yes \\",
  "    # comment within a continued instruction",
  "    API_TOKEN=private-runtime-value",
  "ADD http://user:private-password@example.test/file.tar /file.tar",
  "ADD https://example.test/unverified.tar /unverified.tar",
  `ADD --checksum=sha256:${checksum} http://example.test/transport.tar /transport.tar`,
  `ADD --checksum=sha256:${checksum} [\"https://example.test/verified.tar\", \"/verified.tar\"]`,
  "USER root:root",
].join("\n") + "\n");
await writeFile(join(dockerSource, "Dockerfile.worker"), [
  "# escape=`",
  "from alpine as builder",
  "user root",
  "from alpine as runtime",
  "env SAFE=one `",
  "    PRIVATE_KEY=private-worker-value",
  `add --checksum=sha256:${checksum} \``,
  "    https://example.test/verified.tar /verified.tar",
  "user app",
].join("\n") + "\n");
const dockerOutput = join(scratch, "docker-findings.sarif");
await execute(process.execPath, [script, dockerSource, dockerOutput]);
const dockerText = await readFile(dockerOutput, "utf8");
const dockerReport = JSON.parse(dockerText);
assert.deepEqual(dockerReport.runs[0].results.map(result => result.ruleId).sort(),
  ["SEC106", "SEC106", "SEC106", "SEC107", "SEC108", "SEC108", "SEC109", "SEC109"].sort());
assert(dockerReport.runs[0].results.every(result => result.locations?.[0]?.physicalLocation?.region?.startLine > 0));
assert.equal(dockerReport.runs[0].properties.securityScanScope,
  createHash("sha256").update(JSON.stringify(["Dockerfile", "Dockerfile.worker"])).digest("hex"));
for (const privatePart of ["private-build-value", "private-runtime-value", "private-worker-value",
  "private-password", "example.test", "AWS_SECRET_ACCESS_KEY", "API_TOKEN", "PRIVATE_KEY"]) {
  assert(!dockerText.includes(privatePart), "Docker SARIF must contain no values, names or remote URL details");
}
const dockerSummary = parseSecurityReport("sarif", dockerReport, identify);
assert.equal(dockerSummary.total, 8);
assert(!JSON.stringify(dockerSummary).includes("Dockerfile"));

const malformedDocker = join(scratch, "malformed-docker");
await mkdir(malformedDocker);
const malformedFile = join(malformedDocker, "Dockerfile.test");
for (const content of [
  "FROM alpine\nUSER $APP_USER\n",
  "FROM alpine\nADD [\"https://example.test/file\", /file]\n",
  "FROM alpine\nADD https://example.test/file.git#main /file\n",
  "FROM alpine\nADD --checksum=sha256:bad https://example.test/file /file\n",
  "FROM alpine\nADD $SOURCE /file\n",
  "FROM alpine\nADD ${SOURCE} /file\n",
  "FROM alpine\nRUN <<EOF\necho hello\nEOF\n",
  "FROM alpine\nONBUILD ADD https://example.test/file /file\n",
  "FROM alpine\\\n",
  "# escape=+\nFROM alpine\n",
  "# escape=`\n# escape=\\\nFROM alpine\n",
]) {
  await writeFile(malformedFile, content);
  await assert.rejects(scanSource(malformedDocker), /Dockerfile syntax is unsupported or incomplete/);
}
const incompleteOutput = join(scratch, "incomplete-docker.sarif");
await assert.rejects(execute(process.execPath, [script, malformedDocker, incompleteOutput]), error => {
  assert.equal(error.code, 2);
  assert(!error.stderr.includes("malformed-docker") && !error.stderr.includes("$BASE"));
  return true;
});
await assert.rejects(stat(incompleteOutput), { code: "ENOENT" });

console.log("Source and Dockerfile scan passed: redacted SARIF, scoped rules, safe traversal, atomic output and incomplete-scan bounds.");
} finally {
  await rm(scratch, { recursive: true, force: true });
}
