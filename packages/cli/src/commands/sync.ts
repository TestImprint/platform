import { lstat, mkdir, readdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { createApiClient } from "../api.js";
import { resolveConfig } from "../config.js";
import { info, success, warn } from "../output.js";

type Options = {
  api?: string; project?: string; dir?: string; output?: string;
  direction?: string; apply?: string; json?: boolean;
};
type File = { path: string; content: string };
type Row = {
  key: string; state: string; kind: string; reason?: string; pullBlocked?: string; pushBlocked?: string;
  local: { title: string } | null; remote: { title: string } | null; changes: string[];
};
type Preview = { rows: Row[]; revision: string; warnings: string[] };
type Result = { pulled: number; pushed: number; errors: string[]; warnings: string[]; files: File[] };
const text = (s: string) => s.replace(/\p{Cc}/gu, " ");
const extensions: Record<string, RegExp> = {
  playwright: /\.(spec|test)\.(?:[cm]?[jt]s|[jt]sx)$/i,
  cypress: /\.(cy|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i,
  junit: /\.xml$/i, xunit: /\.xml$/i,
};

async function readDirectory(dir: string, source: string) {
  const root = resolve(dir);
  const files: File[] = [];
  let size = 0;
  if (!(await lstat(root)).isDirectory()) throw new Error("Choose a test directory without symlinks.");
  async function walk(folder: string, depth: number) {
    if (depth > 24) throw new Error("Select a more specific test directory.");
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink() || entry.name === "node_modules") continue;
      const filename = resolve(folder, entry.name);
      if (entry.isDirectory()) { await walk(filename, depth + 1); continue; }
      if (!entry.isFile() || !extensions[source].test(entry.name)) continue;
      size += (await lstat(filename)).size;
      if (size > 4 * 1024 * 1024 || files.length >= 50) throw new Error("Choose up to 50 matching files totaling 4 MiB.");
      const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(filename));
      files.push({ path: relative(root, filename).split(sep).join("/"), content });
    }
  }
  await walk(root, 0);
  if (!files.length) throw new Error("No matching test files. Omit --dir to export a new project.");
  return files;
}

async function writeDirectory(root: string, files: File[], source: string) {
  for (const file of files) {
    const parts = file.path.split("/");
    const path = resolve(root, ...parts);
    if (!extensions[source].test(file.path) || /[\\:\p{Cc}]/u.test(file.path) ||
      parts.some(part => !part || part.startsWith(".")) || !path.startsWith(root + sep)) {
      throw new Error("Unexpected file name in sync response.");
    }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, file.content, { flag: "wx", mode: 0o600 });
  }
}

export async function syncCommand(source: string, options: Options) {
  const local = source !== "qase";
  if (local && !Object.hasOwn(extensions, source)) throw new Error("Choose qase, playwright, cypress, junit or xunit.");
  const project = options.project?.trim();
  if (!project) throw new Error("Provide --project with the Qase code or a consistent local project name.");
  if (!local && (options.dir || options.output)) throw new Error("Directory options apply only to local files.");
  const direction = options.direction ?? "both";
  if (!["pull", "push", "both"].includes(direction)) throw new Error("Choose pull, push or both.");
  const client = createApiClient(resolveConfig({ apiUrl: options.api }));
  const input = local ? { source, project, files: options.dir ? await readDirectory(options.dir, source) : [] } : { source, code: project };
  const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body), redirect: "error" as const });
  const preview = await client.request<Preview>("/api/sync/preview", post(input));
  const selected = preview.rows.filter(r => (r.state === "push" || r.state === "pull") &&
    (direction === "both" || direction === r.state) && !(r.state === "pull" ? r.pullBlocked : r.pushBlocked));
  const actions = selected.map(row => ({ key: row.key, direction: row.state }));
  if (!options.apply) {
    if (options.json) { info(JSON.stringify({ ...preview, actions })); return; }
    for (const message of preview.warnings) warn(text(message));
    const keys = new Set(actions.map(a => a.key));
    for (const row of preview.rows) {
      if (row.state === "same") continue;
      const title = row.local?.title ?? row.remote?.title ?? row.key;
      const reason = row.reason ?? row.pushBlocked ?? row.pullBlocked ?? row.changes.join(", ");
      info(text([keys.has(row.key) ? "*" : "-", row.state, row.kind, title, reason].join(" ")).trimEnd());
    }
    info(`${actions.length} selected. Review conflicts in TestImprint. No changes applied.`);
    info(`Revision ${preview.revision}`);
    return;
  }
  if (preview.revision !== options.apply) throw new Error("Inputs changed. Preview again before applying.");
  if (!options.direction) throw new Error("Specify --direction pull, push or both when applying.");
  if (!actions.length) throw new Error("No safe changes selected. Check conflicts and missing items in TestImprint.");
  if (local && !options.output) throw new Error("Use --output with a new directory to save linked files.");
  const output = options.output && resolve(options.output);
  if (output) {
    if (options.dir && output.startsWith(resolve(options.dir) + sep)) throw new Error("Choose an output path outside the input directory.");
    await mkdir(output, { mode: 0o700 });
  }
  let result: Result;
  try {
    result = await client.request<Result>("/api/sync/apply", post({ ...input, revision: preview.revision, actions }));
    if (output) await writeDirectory(output, result.files, source);
  } catch (error) {
    if (output) await rmdir(output).catch(() => {});
    warn("Check the workspace and any output files before retrying.");
    throw error;
  }
  const { pulled, pushed, errors, warnings } = result;
  if (options.json) info(JSON.stringify({ pulled, pushed, errors, warnings, output }));
  else {
    for (const message of [...warnings, ...errors]) warn(text(message));
    info(`Pulled ${pulled}, pushed ${pushed}.`);
    if (output) success("Review linked files in " + text(output) + " and keep the IDs for the next sync.");
  }
  if (errors.length) process.exitCode = 1;
}
