/**
 * CI quality gate — dispatches a TestImprint suite, streams per-run progress to
 * stdout, prints a PR-comment-ready markdown summary, and exits non-zero if
 * any run didn't pass.
 *
 * Required env vars:
 *   TESTIMPRINT_API_KEY      Bearer token (qvk_...)
 *   TESTIMPRINT_SUITE_ID     The suite to run, e.g. "smoke" or a CUID
 *   TESTIMPRINT_ENV          Environment slug, e.g. "staging"
 *
 * Optional:
 *   TESTIMPRINT_API_URL      Defaults to http://localhost:3001
 *   TESTIMPRINT_BROWSER      "chromium" | "firefox" | "webkit" (default chromium)
 *   TESTIMPRINT_TIMEOUT_S    Per-run wait timeout in seconds (default 600)
 *
 * Run with:
 *   npm install && TESTIMPRINT_API_KEY=qvk_... TESTIMPRINT_SUITE_ID=... TESTIMPRINT_ENV=staging npm start
 */

import { TestImprintClient, TestImprintError } from "@testimprint/sdk";
import type { RunDetail } from "@testimprint/sdk";

function envRequired(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing required env var: ${name}`);
    process.exit(2);
  }
  return v;
}

const apiKey = envRequired("TESTIMPRINT_API_KEY");
const suiteId = envRequired("TESTIMPRINT_SUITE_ID");
const envName = envRequired("TESTIMPRINT_ENV");
const browserValue = process.env.TESTIMPRINT_BROWSER ?? "chromium";
const browser = (["chromium", "firefox", "webkit"] as const).includes(
  browserValue as "chromium" | "firefox" | "webkit",
)
  ? (browserValue as "chromium" | "firefox" | "webkit")
  : "chromium";
const timeoutMs = (Number(process.env.TESTIMPRINT_TIMEOUT_S) || 600) * 1000;

const client = new TestImprintClient({ apiKey });

async function main() {
  // 1. Confirm we're authenticated and report which workspace we're targeting.
  const me = await client.auth.whoami();
  console.log(`▸ Authenticated as ${me.user.email} in workspace "${me.workspace.name}"`);

  // 2. Resolve the saved environment by slug. This validates that the env
  //    actually exists before we burn a suite dispatch on a typo.
  const env = await client.environments.findByName(envName);
  console.log(`▸ Targeting environment ${env.name} (${env.baseUrl})`);

  // 3. Look up the suite so we can use its name in the summary, and so a
  //    typo in TESTIMPRINT_SUITE_ID fails fast.
  const suite = await client.suites.get(suiteId);
  console.log(`▸ Dispatching suite "${suite.name}" with ${suite.suiteFlows?.length ?? 0} flow(s)`);

  // 4. Kick off the suite — every flow is dispatched as its own run.
  const dispatch = await client.suites.dispatch(suiteId, {
    environmentId: env.id,
    browser,
  });

  // 5. Wait on each run in parallel, streaming status changes per run.
  const startedAt = Date.now();
  const finals = await Promise.all(
    dispatch.runs.map(async (r, i) => {
      const tag = `[${i + 1}/${dispatch.runs.length}]`;
      try {
        const final = await client.runs.waitFor(r.id, {
          timeoutMs,
          onUpdate: (run) =>
            console.log(`  ${tag} ${run.flow?.name ?? run.id}: ${run.status}`),
        });
        return { runId: r.id, final };
      } catch (err) {
        return {
          runId: r.id,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }),
  );

  const wallClockMs = Date.now() - startedAt;

  // 6. Build a PR-comment-ready summary.
  printSummary({
    suite: suite.name ?? suite.id ?? suiteId,
    env: env.name ?? env.id ?? envName,
    finals,
    wallClockMs,
  });

  // 7. Exit non-zero on any non-passing run so the CI step fails.
  const allPassed = finals.every((f) => f.final?.status === "passed");
  if (!allPassed) process.exit(1);
}

function printSummary(opts: {
  suite: string;
  env: string;
  finals: Array<{ runId: string; final?: RunDetail; error?: string }>;
  wallClockMs: number;
}) {
  const passed = opts.finals.filter((f) => f.final?.status === "passed").length;
  const failed = opts.finals.filter((f) => f.final && f.final.status !== "passed").length;
  const errored = opts.finals.filter((f) => f.error).length;

  console.log();
  console.log("═══════════════════════════════════════════════════════════");
  console.log(` TestImprint CI Gate — ${opts.suite} @ ${opts.env}`);
  console.log("═══════════════════════════════════════════════════════════");
  console.log();
  console.log(`Wall-clock: ${(opts.wallClockMs / 1000).toFixed(1)}s`);
  console.log(`Passed:     ${passed}`);
  console.log(`Failed:     ${failed}`);
  if (errored) console.log(`Errored:    ${errored}`);
  console.log();

  // Markdown table — copy this straight into a GitHub PR comment.
  console.log("```markdown");
  console.log("| Status | Flow | Duration | Run |");
  console.log("|--------|------|----------|-----|");
  for (const f of opts.finals) {
    if (f.error) {
      console.log(`| ⚠️ ERR | (failed to poll) | — | \`${f.runId}\` |`);
      continue;
    }
    if (!f.final) continue;
    const icon = f.final.status === "passed" ? "✅" : "❌";
    const flowName = (f.final.flow?.name ?? f.final.flowId ?? "unknown flow")
      .replace(/\|/g, "\\|")
      .slice(0, 60);
    const dur = f.final.duration ? `${f.final.duration}ms` : "—";
    console.log(`| ${icon} ${f.final.status} | ${flowName} | ${dur} | \`${f.final.id}\` |`);
  }
  console.log("```");
  console.log();
}

main().catch((err) => {
  if (err instanceof TestImprintError) {
    console.error(`✗ TestImprint API error (HTTP ${err.status}): ${err.message}`);
    if (err.body) console.error("  body:", JSON.stringify(err.body));
  } else {
    console.error(`✗ Unexpected error:`, err);
  }
  process.exit(2);
});
