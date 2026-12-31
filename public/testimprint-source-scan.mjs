#!/usr/bin/env node
// Scan a chosen local source directory and write a redacted SARIF 2.1.0 report.
// Source and matched values stay in this process. An incomplete scan writes no report.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, opendir, realpath, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const defaultLimits = Object.freeze({ files: 10_000, entries: 50_000, fileBytes: 2 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024, findings: 1_000, durationMs: 30_000 });
const ignoredDirectories = new Set([
  ".git", ".hg", ".svn", "node_modules", "vendor", "bower_components", "dist", "build",
  "out", "target", "coverage", ".next", ".nuxt", ".output", ".cache", ".venv",
  "venv", "__pycache__", "Pods", "DerivedData", "storybook-static",
]);
// Known non-text formats are outside this source scan. An unexpected non-text
// file among the remaining files fails the scan instead of silently shrinking it.
const binaryExtensions = new Set([
  ".7z", ".a", ".avif", ".bin", ".bmp", ".class", ".db", ".dll", ".dmg",
  ".eot", ".exe", ".gif", ".gz", ".ico", ".icns", ".jar", ".jpeg", ".jpg",
  ".mov", ".mp3", ".mp4", ".o", ".otf", ".pdf", ".png", ".psd", ".pyc",
  ".so", ".sqlite", ".sqlite3", ".tar", ".tiff", ".ttf", ".wasm", ".wav",
  ".webp", ".woff", ".woff2", ".zip",
]);

const rules = [
  { id: "SEC101", name: "GitHub token", score: 8, pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{20,255})\b/g },
  { id: "SEC102", name: "Stripe live secret key", score: 8, pattern: /\bsk_live_[A-Za-z0-9]{24,255}\b/g },
  { id: "SEC103", name: "Slack token", score: 8, pattern: /\bxox[baprs]-[A-Za-z0-9-]{20,255}\b/g },
  { id: "SEC104", name: "PEM private key", score: 9 },
  { id: "SEC105", name: "AWS access key ID", score: 4, pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: "SEC106", name: "Credential-like Docker build variable", score: 8 },
  { id: "SEC107", name: "Explicit root user in final Docker stage", score: 6 },
  { id: "SEC108", name: "Unencrypted remote Docker ADD", score: 8 },
  { id: "SEC109", name: "Remote Docker ADD without a checksum", score: 6 },
];
const dockerInstructions = new Set([
  "ADD", "ARG", "CMD", "COPY", "ENTRYPOINT", "ENV", "EXPOSE", "FROM", "HEALTHCHECK",
  "LABEL", "MAINTAINER", "ONBUILD", "RUN", "SHELL", "STOPSIGNAL", "USER", "VOLUME", "WORKDIR",
]);
const dockerInstructionLimit = 256 * 1024;
const dockerKey = /^[A-Za-z_][A-Za-z0-9_]*$/;
const credentialKey = /(?:^|_)(?:secret|password|passwd|pwd|token|api_?key|access_?key|private_?key|credential|credentials)(?:_|$)/i;

function dockerfileName(name) { return name === "Dockerfile" || /^Dockerfile\.[^/]+$/.test(name); }
function dockerFail() { fail("Dockerfile syntax is unsupported or incomplete. No report was produced."); }
function credentialName(name) {
  return credentialKey.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2"));
}

function fail(message) { throw new Error(message); }
function checkTime(deadline) {
  if (Date.now() > deadline) fail("Source scan exceeded its time limit.");
}
function within(root, candidate) {
  return candidate === root || candidate.startsWith(root.endsWith(sep) ? root : root + sep);
}
function pathUri(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}
function normalizedPath(root, file) {
  const path = relative(root, file).split(sep).join("/");
  if (!path || path.startsWith("../") || path === ".." || isAbsolute(path)) fail("Source path escaped the selected directory.");
  return path;
}

async function listFiles(root, deadline, limits) {
  const files = [];
  const pending = [root];
  let entries = 0;
  let bytes = 0;
  while (pending.length) {
    checkTime(deadline);
    const directory = pending.pop();
    const before = await lstat(directory);
    if (!before.isDirectory() || before.isSymbolicLink() || !within(root, await realpath(directory))) {
      fail("Source directory changed or escaped the selected directory.");
    }
    const dir = await opendir(directory);
    const children = [];
    for await (const child of dir) {
      checkTime(deadline);
      if (++entries > limits.entries) fail("Source scan contains too many entries.");
      children.push(child.name);
    }
    for (const name of children.sort()) {
      checkTime(deadline);
      const full = join(directory, name);
      const stat = await lstat(full);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (!ignoredDirectories.has(name)) pending.push(full);
      } else if (stat.isFile()) {
        if (binaryExtensions.has(extname(name).toLowerCase())) continue;
        if (files.length >= limits.files) fail("Source scan contains too many files.");
        if (stat.size > limits.fileBytes) fail("A source file exceeds the size limit.");
        bytes += stat.size;
        if (bytes > limits.totalBytes) fail("Source scan exceeds the total byte limit.");
        files.push({ full, relative: normalizedPath(root, full), stat });
      } else {
        fail("Source contains an unsupported file type.");
      }
    }
    const after = await lstat(directory);
    if (after.dev !== before.dev || after.ino !== before.ino || !after.isDirectory()) {
      fail("Source directory changed during the scan.");
    }
  }
  if (!files.length) fail("Source scan found no eligible files.");
  return files.sort((a, b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0);
}

async function readSource(file, root, deadline, limits) {
  checkTime(deadline);
  if (!within(root, await realpath(file.full))) fail("Source file escaped the selected directory.");
  // O_NOFOLLOW prevents a file swapped to a symlink during traversal from
  // causing this process to read outside the selected tree.
  const handle = await open(file.full, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.dev !== file.stat.dev || stat.ino !== file.stat.ino ||
        stat.size !== file.stat.size || stat.size > limits.fileBytes) {
      fail("Source file changed during the scan.");
    }
    const chunks = [];
    let size = 0;
    for (;;) {
      checkTime(deadline);
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, limits.fileBytes + 1 - size));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > limits.fileBytes || size > stat.size) fail("Source file changed during the scan.");
      chunks.push(chunk.subarray(0, bytesRead));
    }
    if (size !== stat.size) fail("Source file changed during the scan.");
    const buffer = Buffer.concat(chunks, size);
    if (buffer.includes(0)) fail("Source contains a non-text file outside the binary exclusions.");
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
    catch { fail("Source contains a non-UTF-8 file outside the binary exclusions."); }
  } finally {
    await handle.close();
  }
}

function addResult(results, rule, path, line, column, limits) {
  if (results.length >= limits.findings) fail("Source scan contains too many findings.");
  const messages = {
    SEC106: "A Docker build variable name suggests a credential. Use a build secret instead.",
    SEC107: "The final Docker build stage explicitly selects the root user. Review runtime privileges.",
    SEC108: "A Docker ADD instruction fetches a file over unencrypted HTTP. Use HTTPS.",
    SEC109: "A Docker ADD instruction fetches a remote file without a SHA-256 checksum.",
  };
  results.push({ ruleId: rule.id, level: "error", message: { text: messages[rule.id] ?? "Potential credential found. Verify and rotate it if active." },
    locations: [{ physicalLocation: { artifactLocation: { uri: pathUri(path) }, region: { startLine: line, startColumn: column } } }],
  });
}

function scanText(text, path, results, limits, deadline) {
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    checkTime(deadline);
    const line = lines[index];
    for (const rule of rules) {
      if (!rule.pattern) continue;
      rule.pattern.lastIndex = 0;
      for (const match of line.matchAll(rule.pattern)) {
        addResult(results, rule, path, index + 1, match.index + 1, limits);
      }
    }
    const begin = /^\s*-----BEGIN ((?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY)-----\s*$/.exec(line);
    if (!begin) continue;
    let encoded = 0;
    let end = false;
    let bodyStarted = false;
    for (let next = index + 1; next < lines.length && next <= index + 200; next++) {
      checkTime(deadline);
      const body = lines[next].trim();
      if (body === `-----END ${begin[1]}-----`) { end = encoded >= 64; break; }
      if (!bodyStarted && (body === "" || /^(?:Proc-Type|DEK-Info): [A-Za-z0-9, -]{1,160}$/.test(body))) continue;
      if (!/^[A-Za-z0-9+/=]{1,128}$/.test(body)) break;
      encoded += body.length;
      bodyStarted = true;
    }
    if (end) addResult(results, rules[3], path, index + 1, line.indexOf("-----BEGIN") + 1, limits);
  }
}

function dockerWords(source, escape, deadline) {
  if (source.length > dockerInstructionLimit) dockerFail();
  const words = [];
  let word = "";
  let quote = "";
  let started = false;
  for (let index = 0; index < source.length; index++) {
    if ((index & 4095) === 0) checkTime(deadline);
    const char = source[index];
    if (char === escape) {
      if (++index >= source.length) dockerFail();
      word += source[index];
      started = true;
    } else if (quote) {
      if (char === quote) quote = "";
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) { words.push(word); word = ""; started = false; }
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) dockerFail();
  if (started) words.push(word);
  return words;
}

function logicalDockerInstructions(text, deadline) {
  const lines = text.split(/\r?\n/);
  const instructions = [];
  let escape = "\\";
  let directiveOpen = true;
  const seenDirectives = new Set();
  let content = "";
  let startLine = 0;
  let continued = false;
  for (let index = 0; index < lines.length; index++) {
    checkTime(deadline);
    const line = lines[index];
    const trimmed = line.trim();
    if (!continued && !trimmed) { directiveOpen = false; continue; }
    if (/^\s*#/.test(line)) {
      if (!continued && directiveOpen) {
        const directive = /^\s*#\s*(syntax|escape|check)\s*=\s*(\S+)\s*$/i.exec(line);
        if (!directive && /^\s*#\s*(?:syntax|escape|check)\s*=/i.test(line)) dockerFail();
        if (directive) {
          const key = directive[1].toLowerCase();
          if (seenDirectives.has(key)) dockerFail();
          seenDirectives.add(key);
        }
        if (directive?.[1].toLowerCase() === "escape") {
          if (directive[2] !== "\\" && directive[2] !== "`") dockerFail();
          escape = directive[2];
        } else if (directive?.[1].toLowerCase() === "syntax") {
          if (!/^docker\/dockerfile:1(?:[.\w-]*)$/.test(directive[2])) dockerFail();
        } else if (!directive) directiveOpen = false;
      }
      continue;
    }
    if (continued && !trimmed) dockerFail();
    directiveOpen = false;
    if (!continued) startLine = index + 1;
    const end = line.trimEnd();
    let trailing = 0;
    for (let offset = end.length - 1; offset >= 0 && end[offset] === escape; offset--) trailing++;
    const extendsLine = trailing % 2 === 1;
    const part = (extendsLine ? end.slice(0, -1) : end).trim();
    if (!part || content.length + part.length > dockerInstructionLimit) dockerFail();
    content += (content ? " " : "") + part;
    if (extendsLine) { continued = true; continue; }
    instructions.push({ content, line: startLine });
    content = "";
    continued = false;
  }
  if (continued || !instructions.length) dockerFail();
  return { instructions, escape };
}

function dockerAdd(body, escape, deadline) {
  let rest = body.trimStart();
  let checksum;
  while (rest.startsWith("--")) {
    checkTime(deadline);
    const match = /^--([a-z][a-z-]*)(?:=([^\s]+))?(?:\s+|$)/i.exec(rest);
    if (!match || !new Set(["checksum", "chown", "chmod", "link", "keep-git-dir", "unpack", "exclude"]).has(match[1].toLowerCase())) dockerFail();
    if (match[1].toLowerCase() === "checksum") {
      if (checksum !== undefined || !match[2]) dockerFail();
      checksum = match[2];
    }
    rest = rest.slice(match[0].length).trimStart();
  }
  let operands;
  if (rest.startsWith("[")) {
    try { operands = JSON.parse(rest); } catch { dockerFail(); }
    if (!Array.isArray(operands) || operands.length < 2 || operands.some(value => typeof value !== "string" || !value)) dockerFail();
  } else operands = dockerWords(rest, escape, deadline);
  if (operands.length < 2) dockerFail();
  const sources = operands.slice(0, -1);
  if (sources.some(source => source.includes("$"))) dockerFail();
  const remote = sources.filter(source => /^https?:\/\//i.test(source));
  if (sources.some(source => /^(?:git|ssh):\/\//i.test(source) || /^git@/i.test(source))) dockerFail();
  if (!remote.length) {
    if (checksum) dockerFail();
    return null;
  }
  if (remote.length !== 1 || sources.length !== 1) dockerFail();
  const source = remote[0];
  if (source.includes("$") || source.includes("#") || /\.git(?:$|[/?])/i.test(source)) dockerFail();
  let url;
  try { url = new URL(source); } catch { dockerFail(); }
  if (!url.hostname || (url.protocol !== "http:" && url.protocol !== "https:")) dockerFail();
  if (checksum !== undefined && !/^sha256:[a-f0-9]{64}$/i.test(checksum)) dockerFail();
  return { http: url.protocol === "http:", noChecksum: checksum === undefined };
}

function scanDockerfile(text, path, results, limits, deadline) {
  const { instructions, escape } = logicalDockerInstructions(text, deadline);
  let sawFrom = false;
  let finalUser = null;
  for (const instruction of instructions) {
    checkTime(deadline);
    const match = /^([A-Za-z][A-Za-z0-9]*)\s+([\s\S]+)$/.exec(instruction.content);
    if (!match) dockerFail();
    const operation = match[1].toUpperCase();
    const body = match[2];
    if (!dockerInstructions.has(operation) || /<<-?\s*['"]?[A-Za-z_][\w-]*/.test(body)) dockerFail();
    if (!sawFrom && operation !== "ARG" && operation !== "FROM") dockerFail();
    if (operation === "FROM") {
      const words = dockerWords(body, escape, deadline);
      if (words[0]?.startsWith("--platform=")) words.shift();
      if ((words.length !== 1 && !(words.length === 3 && words[1].toUpperCase() === "AS")) ||
          !words[0] || words[0].includes("#") ||
          (words.length === 3 && !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(words[2]))) dockerFail();
      sawFrom = true;
      finalUser = null;
    } else if (operation === "ARG" || operation === "ENV") {
      const words = dockerWords(body, escape, deadline);
      if (!words.length) dockerFail();
      let names;
      if (operation === "ENV" && !words[0].includes("=")) {
        if (words.length < 2) dockerFail();
        names = [words[0]];
      } else {
        names = words.map(word => word.split("=", 1)[0]);
        if (operation === "ENV" && words.some(word => !word.includes("="))) dockerFail();
      }
      if (names.some(name => !dockerKey.test(name))) dockerFail();
      if (names.some(credentialName)) addResult(results, rules[5], path, instruction.line, 1, limits);
    } else if (operation === "USER") {
      const words = dockerWords(body, escape, deadline);
      if (words.length !== 1 || /[$#]/.test(words[0])) dockerFail();
      const [user, group, extra] = words[0].split(":");
      if (!user || extra !== undefined || (group !== undefined && !group)) dockerFail();
      finalUser = { root: user === "root" || /^0+$/.test(user), line: instruction.line };
    } else if (operation === "ADD") {
      const result = dockerAdd(body, escape, deadline);
      if (result?.http) addResult(results, rules[7], path, instruction.line, 1, limits);
      if (result?.noChecksum) addResult(results, rules[8], path, instruction.line, 1, limits);
    } else if (operation === "ONBUILD") {
      dockerFail();
    }
  }
  if (!sawFrom) dockerFail();
  if (finalUser?.root) addResult(results, rules[6], path, finalUser.line, 1, limits);
}

export async function scanSource(sourceDirectory, overrides = {}) {
  const limits = { ...defaultLimits, ...overrides };
  if (Object.values(limits).some(value => !Number.isSafeInteger(value) || value < 0)) fail("Invalid scan limits.");
  if (!Number.isInteger(constants.O_NOFOLLOW)) fail("Source scan requires no-follow file access.");
  const selected = resolve(sourceDirectory);
  const rootStat = await lstat(selected);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail("Choose a real source directory.");
  const root = await realpath(selected);
  const deadline = Date.now() + limits.durationMs;
  const files = await listFiles(root, deadline, limits);
  const results = [];
  for (const file of files) {
    const source = await readSource(file, root, deadline, limits);
    scanText(source, file.relative, results, limits, deadline);
    if (dockerfileName(file.relative.split("/").at(-1))) scanDockerfile(source, file.relative, results, limits, deadline);
  }
  checkTime(deadline);
  // A new or replaced file during the scan makes a clean result unreliable.
  const finalFiles = await listFiles(root, deadline, limits);
  if (finalFiles.length !== files.length || finalFiles.some((file, index) => {
    const first = files[index];
    return file.relative !== first.relative || file.stat.dev !== first.stat.dev ||
      file.stat.ino !== first.stat.ino || file.stat.size !== first.stat.size ||
      file.stat.mtimeMs !== first.stat.mtimeMs;
  })) fail("Source changed during the scan.");
  const scope = createHash("sha256").update(JSON.stringify(files.map(file => file.relative))).digest("hex");
  return { version: "2.1.0", $schema: "https://json.schemastore.org/sarif-2.1.0.json", runs: [{
    tool: { driver: { name: "TestImprint source and Dockerfile checks v2", semanticVersion: "2.0.0",
      rules: rules.map(({ id, name, score }) => ({ id, name, properties: { "security-severity": score } })) } },
    invocations: [{ executionSuccessful: true }], properties: { securityScanScope: scope }, results,
  }] };
}

async function main() {
  const [source, output, extra] = process.argv.slice(2);
  if (!source || !output || extra) fail("Usage: node testimprint-source-scan.mjs <source-dir> <output.sarif>");
  const target = resolve(output);
  let exists = false;
  try { await lstat(target); exists = true; }
  catch (error) { if (error?.code !== "ENOENT") throw error; }
  if (exists) fail("Output file already exists.");
  const report = await scanSource(source);
  const body = JSON.stringify(report);
  if (Buffer.byteLength(body) > 4 * 1024 * 1024) fail("SARIF report exceeds the 4 MiB upload limit.");
  const temporary = join(dirname(target), `.testimprint-source-scan-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, body, { flag: "wx", mode: 0o600 });
    // Linking publishes the complete file only if the requested output is absent.
    await link(temporary, target);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main(); }
  catch (error) {
    // Never include filesystem paths or file contents in diagnostics.
    console.error(error instanceof Error && /^Usage:|^Source |^A source |^SARIF |^Choose |^Output file already exists\.|^Invalid scan limits\./.test(error.message)
      ? error.message : "Source scan failed. No report was produced.");
    process.exitCode = 2;
  }
}
