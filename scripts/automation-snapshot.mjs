// Run in a trusted local checkout. Reads committed blobs directly, skipping
// symlinks, submodules and filters. No remote access or test execution.
import { execFileSync } from "node:child_process";

const [source, project, prefix = ""] = process.argv.slice(2);
if (!["playwright", "cypress"].includes(source) || !project?.trim() || project.length > 80 || prefix.startsWith("/") || prefix.split("/").includes("..")) {
  throw new Error("Usage: node automation-snapshot.mjs playwright|cypress PROJECT [relative-directory] > snapshot.json");
}
const git = (...args) => execFileSync("git", args, {
  maxBuffer: 8 * 1024 * 1024,
  env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0" },
});
const commit = git("rev-parse", "--verify", "HEAD").toString().trim();
const decode = bytes => new TextDecoder("utf8", { fatal: true }).decode(bytes);
const entries = decode(git("ls-tree", "--full-tree", "-rz", commit)).split("\0");
const directory = prefix.replace(/\/+$/, "");
const tests = source === "playwright" ? /\.(spec|test)\.(?:[cm]?[jt]s|[jt]sx)$/i : /\.(cy|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i;
let size = 0;
const files = [];
for (const line of entries) {
  const entry = line.match(/^100(?:644|755) blob ([0-9a-f]{40,64})\t(.+)$/);
  if (!entry) continue;
  const [, hash, path] = entry;
  if ((directory && !path.startsWith(directory + "/")) || !tests.test(path) || path.split("/").some(segment => segment.startsWith(".") || segment === "node_modules")) continue;
  const length = Number(git("cat-file", "-s", hash));
  if (files.length >= 50 || (size += length) > 4 * 1024 * 1024) throw new Error("Select a narrower directory and use a separate project name. Limit 50 files and 4 MiB.");
  files.push({ path, content: decode(git("cat-file", "blob", hash)) });
}
if (!files.length) throw new Error("No matching committed specs in this directory.");
process.stdout.write(JSON.stringify({ source, project, commit, files }) + "\n");
