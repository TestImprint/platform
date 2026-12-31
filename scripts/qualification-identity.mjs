import { createHash } from "node:crypto";
import { join, posix } from "node:path";
import { readFile, readdir } from "node:fs/promises";

// Match the app, workspace and documentation sources shipped by Dockerfile.
// Never traverse the checkout root, local databases, build output or evidence.
const inputs = [
  "package.json", "package-lock.json", "prisma/schema.prisma",
  "index.html", "tsconfig.json", "vite.config.ts", "postcss.config.mjs",
  "Dockerfile", ".dockerignore", "docker-entrypoint.sh", "docker-compose.yml",
  "scripts/automation-snapshot.mjs", "scripts/qualify-runtime.mjs",
  "scripts/qualification-identity.mjs", "scripts/qualification-plan.mjs", "scripts/qualification-evidence.mjs",
];

export async function fingerprint(root = ".") {
  const files = [...inputs];
  async function collect(dir) {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const path = posix.join(dir, entry.name);
      if (entry.name === "node_modules" || entry.name === ".DS_Store" || path === "docs/superpowers" ||
          /^packages\/[^/]+\/dist$/.test(path) || /^\.env($|\.)/.test(entry.name)) continue;
      if (entry.isDirectory()) await collect(path);
      else if (entry.isFile()) files.push(path);
      else throw new Error("Unsupported candidate input " + path);
    }
  }
  for (const dir of ["src", "public", "docs", "prisma/migrations", "packages", "examples"]) await collect(dir);
  const hash = createHash("sha256");
  for (const file of files.sort()) {
    const bytes = await readFile(join(root, file));
    hash.update(JSON.stringify([file, bytes.length])).update(bytes);
  }
  return hash.digest("hex");
}
