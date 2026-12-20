import { mkdir } from "node:fs/promises";
import { join } from "node:path";

// Suites that always capture screenshots share a default output tree.
// An explicit directory is used as-is for existing CI and review workflows.
export async function screenshotDirectory(suite) {
  const output = process.env.UI_SCREENSHOT_DIR || join("build", "screenshots", suite);
  await mkdir(output, { recursive: true });
  return output;
}
