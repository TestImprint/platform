// Keep release evidence, packaged apps, recorded flows and local data intact.
// In particular, build/ contains more than reproducible compiler output.
import { lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (args.some(arg => arg !== "--dry-run")) {
  console.error("Usage: npm run clean [-- --dry-run]");
  process.exit(1);
}

const root = fileURLToPath(new URL("../", import.meta.url));
const dryRun = args.includes("--dry-run");
const caches = [".tanstack/tmp", "node_modules/.vite"];

// Check parents too. A linked target/ or test app could point outside the checkout.
function localDirectory(relative) {
  let current = root;
  for (const part of relative.split("/")) {
    current = join(current, part);
    const entry = lstatSync(current, { throwIfNoEntry: false });
    if (!entry) return false;
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error(`Refusing to clean through a link or non-directory at ${current}`);
    }
  }
  return true;
}

const found = caches.filter(localDirectory);
if (!found.length) console.log("No build caches to clean.");
for (const name of found) {
  if (!dryRun) rmSync(join(root, name), { recursive: true });
  console.log(dryRun ? "Would remove" : "Removed", name);
}
