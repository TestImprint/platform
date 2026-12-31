import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { executeMutationAdapter } from "../src/lib/quality-lab/runtime.ts";

// The POSIX launcher exits on TERM. Its child owns no pipes that could delay
// the launcher's close event, and needs a separate group-wide kill.
if (process.platform !== "win32") {
  const cwd = await mkdtemp(join(tmpdir(), "testimprint-cancel-"));
  const controller = new AbortController();
  let pid;
  try {
    await writeFile(join(cwd, "launcher.cjs"), `
      require("node:child_process").spawn(process.execPath, ["child.cjs"], { stdio: "ignore" });
    `);
    await writeFile(join(cwd, "child.cjs"), `
      process.on("SIGTERM", () => {});
      require("node:fs").writeFileSync("ready", String(process.pid));
      setTimeout(() => process.exit(0), 20000);
    `);
    process.env.QUALITY_LAB_MUTATION_PROJECTS = JSON.stringify({
      fixture: { cwd, engine: "stryker", workspaceIds: ["local"], command: [process.execPath, "launcher.cjs"] },
    });
    const job = executeMutationAdapter({ _workspaceId: "local", project: "fixture", engine: "stryker" }, controller.signal);
    const cancelled = assert.rejects(job, /interrupted/);
    for (let attempt = 0; attempt < 200 && !pid; attempt++) {
      await delay(25);
      pid = Number(await readFile(join(cwd, "ready"), "utf8").catch(() => ""));
    }
    controller.abort();
    await cancelled;
    assert.ok(pid > 1, "The fixture must reach the cancellation point");
    for (let attempt = 0; attempt < 80; attempt++) {
      try { process.kill(pid, 0); }
      catch (error) {
        if (error.code !== "ESRCH") throw error;
        pid = undefined;
        break;
      }
      await delay(25);
    }
    assert.equal(pid, undefined, "A child survived cancellation after its launcher closed");
    console.log("Cancellation cleaned up the child after its launcher exited.");
  } finally {
    controller.abort();
    if (pid > 1) {
      try { process.kill(pid, "SIGKILL"); }
      catch (error) { if (error.code !== "ESRCH") throw error; }
    }
    await rm(cwd, { recursive: true, force: true });
  }
}
