import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Run a copy in a throwaway checkout, including the symlink failure case.
const root = mkdtempSync(join(tmpdir(), "testimprint-clean-"));
const script = join(root, "scripts/clean.mjs");
const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
try {
  mkdirSync(dirname(script));
  copyFileSync(new URL("../scripts/clean.mjs", import.meta.url), script);
  const cache = "node_modules/.vite";
  const keep = [
    "build/qualification/report.json", "build/recorder/terminal/recording.json",
    "node_modules/preserved/index.js", "dist/index.html",
    "prisma/dev.db", "backups/snapshot", ".env", "unrelated/tmp/file",
  ];
  for (const file of [...keep, cache + "/compiled", ".tanstack/tmp/generated"]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "fixture");
  }
  const preview = run("--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(preview.stdout.includes(cache));
  assert.notEqual(run("build").status, 0);
  assert.ok(existsSync(join(root, cache)));

  const link = join(root, ".tanstack");
  rmSync(link, { recursive: true });
  symlinkSync(join(root, "unrelated"), link, "junction");
  assert.match(run().stderr, /Refusing to clean/);
  assert.ok(existsSync(join(root, cache)));
  rmSync(link);

  const cleaned = run();
  assert.equal(cleaned.status, 0, cleaned.stderr);
  assert.ok(!existsSync(join(root, cache)));
  assert.equal(run().status, 0);
  for (const file of keep) assert.ok(existsSync(join(root, file)), file);
  console.log("Cache cleanup preserved release files, recordings and local data.");
} finally {
  rmSync(root, { recursive: true, force: true });
}
