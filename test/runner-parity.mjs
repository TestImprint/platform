// runner-parity.mjs - End-to-end test for the flow runner.
//
// Seeds a user + flow directly in the DB with a steps array mirroring what
// the extension (and Tauri recorder) emit, spawns the runner, then asserts
// that every recorded step replays successfully against the fixture page.
//
// Prereq: the dev server (Vite on :5173 serving /recorder-fixture.html) must
// be running. The runner uses Prisma against DATABASE_URL.
//
// Run: `node test/runner-parity.mjs`

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const APP = "http://localhost:5173";
const FIXTURE = `${APP}/recorder-fixture.html`;

const c = {
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  d: (s) => `\x1b[2m${s}\x1b[0m`,
};

const results = [];
function assert(name, cond, detail = "") {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? c.g("✓") : c.r("✗")} ${name}${detail ? c.d(" - " + detail) : ""}`);
}

// ─── Steps mimicking what the extension records on the fixture page ─────────
function buildSteps() {
  const base = {
    tag_name: "",
    text_content: "",
    url: FIXTURE,
    source: "extension",
  };
  const ts = Date.now();
  const uid = () =>
    (globalThis.crypto?.randomUUID?.() ?? `s-${Math.random().toString(36).slice(2)}`);

  return [
    // 1. The run should open targetUrl before replaying any steps.
    { id: uid(), action: "capture", selector: "h1", capture_name: "fixtureHeading", timestamp: ts, ...base },
    // 2. Explicit navigate coverage still matters when flows contain recorded navigations.
    { id: uid(), action: "navigate", selector: "body", value: FIXTURE, timestamp: ts + 1, ...base },
    // 3. Click targets (selector-quality coverage).
    { id: uid(), action: "click", selector: "#simple-id",                     timestamp: ts + 2, ...base },
    { id: uid(), action: "click", selector: '*[data-testid="primary-cta"]',   timestamp: ts + 3, ...base },
    { id: uid(), action: "click", selector: 'button[aria-label="Close dialog"]', timestamp: ts + 4, ...base },
    // 4. Text + password inputs.
    { id: uid(), action: "input", selector: 'input[name="username"]', value: "alice", timestamp: ts + 5, ...base },
    { id: uid(), action: "input", selector: 'input[name="password"]', value: "",      timestamp: ts + 6, ...base, sensitive: true },
    // 5. Select.
    { id: uid(), action: "select", selector: 'select[name="country"]', value: "jp", timestamp: ts + 7, ...base },
    // 6. Checkbox - state-based (recorder emits value="checked" from change handler).
    { id: uid(), action: "click", selector: 'input[name="subscribe"]', value: "checked", timestamp: ts + 8, ...base },
    // 7. Radio - state-based.
    { id: uid(), action: "click", selector: 'input[name="plan"][value="pro"]', value: "checked", timestamp: ts + 9, ...base },
    // 8. Search input + Enter (should target the input, triggering form submit).
    { id: uid(), action: "input",    selector: 'input[name="q"]', value: "hello",  timestamp: ts + 10,  ...base },
    { id: uid(), action: "keypress", selector: 'input[name="q"]', value: "Enter",  timestamp: ts + 11, ...base },
    // 9. SPA pushState click. The follow-up synthetic "navigate" step that the
    //    recorder also emits is deliberately omitted - page.goto(/page-2) would
    //    404 against the fixture server, which is a separate runner concern.
    { id: uid(), action: "click", selector: "#push-state", timestamp: ts + 12, ...base },
    // 10. Cloud/manual editor actions. These mirror steps users can add or edit
    //    after recording in the cloud recorder and flow detail editor.
    { id: uid(), action: "capture", selector: "#path", capture_name: "currentPath", timestamp: ts + 13, ...base },
    {
      id: uid(),
      action: "js",
      selector: "",
      value: 'document.body.dataset.cloudJs = "ready"; document.body.dataset.capturedPath = "{{currentPath}}";',
      timestamp: ts + 14,
      ...base,
    },
    { id: uid(), action: "wait", selector: 'body[data-cloud-js="ready"]', value: "1000", timestamp: ts + 15, ...base },
    { id: uid(), action: "assert", selector: 'body[data-captured-path="/page-2"]', assertion_type: "exists", timestamp: ts + 16, ...base },
    { id: uid(), action: "assert", selector: "#path", assertion_type: "text_contains", value: "/page-2", timestamp: ts + 17, ...base },
    { id: uid(), action: "assert", selector: "button", assertion_type: "count", value: "6", timestamp: ts + 18, ...base },
    { id: uid(), action: "input", selector: 'textarea[name="bio"]', value: "Current path: {{currentPath}}", timestamp: ts + 19, ...base },
    { id: uid(), action: "assert", selector: 'textarea[name="bio"]', assertion_type: "value_equals", value: "Current path: /page-2", timestamp: ts + 20, ...base },
  ];
}

// ─── Main ───────────────────────────────────────────────────────────────────
async function main() {
  console.log(c.y("→ Checking fixture server"));
  try {
    const res = await fetch(FIXTURE);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    console.error(c.r(`Fixture unreachable at ${FIXTURE}: ${e.message}`));
    console.error(c.d("Start the dev server with `npm run dev` and retry."));
    process.exit(2);
  }

  const prisma = new PrismaClient();

  console.log(c.y("→ Seeding test user + flow"));
  // A deterministic email so reruns reuse the same user.
  const email = "runner-parity@testimprint.test";
  const user = await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      email,
      password: "unused-password-hash",
      workspace: "runner-parity",
      name: "Runner Parity",
    },
  });

  const steps = buildSteps();
  const flow = await prisma.flow.create({
    data: {
      name: `runner-parity-${Date.now()}`,
      source: "extension",
      steps: JSON.stringify(steps),
      stepCount: steps.length,
      userId: user.id,
    },
  });
  console.log(c.d(`  flow id: ${flow.id} (${steps.length} steps)`));

  console.log(c.y("→ Creating run"));
  const run = await prisma.run.create({
    data: {
      flowId: flow.id,
      userId: user.id,
      targetUrl: FIXTURE,
      environment: "test",
      browser: "chromium",
      status: "pending",
    },
  });
  console.log(c.d(`  run id: ${run.id}`));

  console.log(c.y("→ Spawning runner (blocking)"));
  const runnerScript = path.join(ROOT, "src/lib/runner/execute.ts");
  const proc = spawnSync("npx", ["tsx", runnerScript, run.id], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    shell: true,
    encoding: "utf8",
  });
  if (proc.stdout) console.log(c.d(proc.stdout.trim().split("\n").map((l) => "    " + l).join("\n")));
  if (proc.stderr && proc.stderr.trim()) {
    console.log(c.d(proc.stderr.trim().split("\n").map((l) => "    " + l).join("\n")));
  }
  assert("runner exited cleanly", proc.status === 0, `exit=${proc.status}`);

  // ─── Load results ─────────────────────────────────────────────────────────
  const finalRun = await prisma.run.findUnique({
    where: { id: run.id },
    include: { stepResults: { orderBy: { stepIndex: "asc" } } },
  });

  console.log(c.d(`\n  run status: ${finalRun.status} (${finalRun.duration}ms)`));
  console.log(c.d(`  step results:`));
  for (const r of finalRun.stepResults) {
    const mark = r.status === "passed" || r.status === "healed" ? c.g("✓") : c.r("✗");
    console.log(
      c.d(`    ${mark} [${String(r.stepIndex).padStart(2, "0")}] ${r.action.padEnd(9)} ` +
      `${r.selector.slice(0, 50).padEnd(50)} → ${r.status}`) +
      (r.errorMessage ? c.r(`\n        ${r.errorMessage.split("\n")[0].slice(0, 200)}`) : ""),
    );
  }

  // ─── Per-action assertions ────────────────────────────────────────────────
  const byAction = (action) => finalRun.stepResults.filter((r) => r.action === action);
  const allPassed = (arr) => arr.length > 0 && arr.every((r) => r.status === "passed" || r.status === "healed");

  assert("run marked passed",                        finalRun.status === "passed");
  assert("step count matches recorded steps",        finalRun.stepResults.length === steps.length, `${finalRun.stepResults.length}/${steps.length}`);
  assert("targetUrl → initial page loaded before first step", allPassed(finalRun.stepResults.filter((r) => r.stepIndex === 0 && r.action === "capture" && r.selector === "h1")));
  assert("navigate → page loaded",                   allPassed(byAction("navigate")));
  assert("click → id selector",                      allPassed(finalRun.stepResults.filter((r) => r.selector === "#simple-id")));
  assert("click → data-testid selector",             allPassed(finalRun.stepResults.filter((r) => r.selector.includes("data-testid"))));
  assert("click → aria-label selector",              allPassed(finalRun.stepResults.filter((r) => r.selector.includes("aria-label"))));
  assert("input → text + password",                  allPassed(byAction("input")));
  assert("select → value",                           allPassed(byAction("select")));
  assert("checkbox → setChecked(true)",              allPassed(finalRun.stepResults.filter((r) => r.selector.includes("subscribe"))));
  assert("radio → setChecked(true)",                 allPassed(finalRun.stepResults.filter((r) => r.selector.includes("plan"))));
  assert("keypress → Enter targets input",           allPassed(byAction("keypress")));
  assert("click → SPA button",                       allPassed(finalRun.stepResults.filter((r) => r.selector === "#push-state")));
  assert("capture → stores text variable",           allPassed(byAction("capture")));
  assert("js → interpolates captured variable",      allPassed(byAction("js")));
  assert("wait → selector readiness",                allPassed(byAction("wait")));
  assert("assert → exists/text/count/value",         allPassed(byAction("assert")));

  // ─── Cleanup ──────────────────────────────────────────────────────────────
  await prisma.run.delete({ where: { id: run.id } }).catch(() => {});
  await prisma.flow.delete({ where: { id: flow.id } }).catch(() => {});
  await prisma.$disconnect();

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(
    "\n" + "━".repeat(40) + "\n" +
    `${passed} passed, ${failed} failed, ${results.length} total`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(c.r("FATAL: " + err.stack));
  process.exit(2);
});
