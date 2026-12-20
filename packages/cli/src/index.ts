import { Command } from "commander";
import { ApiError } from "./api.js";
import { error } from "./output.js";

import { loginCommand, logoutCommand, whoamiCommand } from "./commands/auth.js";
import { projectsListCommand } from "./commands/projects.js";
import { flowsListCommand, flowsRunCommand } from "./commands/flows.js";
import { suitesListCommand, suitesRunCommand } from "./commands/suites.js";
import {
  runsListCommand,
  runsStatusCommand,
  runsWatchCommand,
} from "./commands/runs.js";
import { syncCommand } from "./commands/sync.js";
import { importCommand } from "./commands/import.js";
import { reportsBatchesCommand, reportsExportCommand, reportsListCommand } from "./commands/reports.js";
import { envGetCommand, envListCommand } from "./commands/env.js";

const program = new Command();

program
  .name("testimprint")
  .description("TestImprint command-line interface")
  .version("1.0.0-rc.6")
  .option("--api <url>", "Override the TestImprint API URL");

// Commander consumes the root --api option even when it appears after a subcommand.
program.hook("preAction", (_root, action) => { const api = program.opts<{ api?: string }>().api; if (api && !action.getOptionValue("api")) action.setOptionValue("api", api); });

/* ── auth ── */
program
  .command("login")
  .description("Authenticate the CLI with a TestImprint API key")
  .option("--key <key>", "API key (or use TESTIMPRINT_API_KEY)")
  .option("--api <url>", "TestImprint API URL")
  .action(async (opts) => loginCommand(opts));

program
  .command("whoami")
  .description("Show the authenticated user and active workspace")
  .option("--api <url>", "TestImprint API URL")
  .action(async (opts) => whoamiCommand(opts));

program
  .command("logout")
  .description("Remove the stored API key")
  .action(async () => logoutCommand());

/* ── flows ── */
program.command("projects").description("Manage workspace projects")
  .command("list")
  .description("List projects in the active workspace")
  .option("--api <url>", "TestImprint API URL")
  .action(async (opts) => projectsListCommand(opts));

const flows = program.command("flows").description("Manage flows");
flows
  .command("list")
  .description("List flows in the active workspace")
  .option("--api <url>", "TestImprint API URL")
  .option("--project <id-or-name>", "TestImprint project ID or name")
  .action(async (opts) => flowsListCommand(opts));
flows
  .command("run <id>")
  .description("Dispatch a run for a flow")
  .option("--env <name>", "Environment name (or id)")
  .option("--url <url>", "Ad-hoc target URL (alternative to --env)")
  .option("--browser <browser>", "Browser: chromium | firefox | webkit", "chromium")
  .option("--location <id>", "Private location id (cloud is default)")
  .option("--wait", "Wait for the run to finish; exit non-zero on failure")
  .option("--timeout <seconds>", "Wait timeout in seconds (default 300)", "300")
  .option("--api <url>", "TestImprint API URL")
  .action(async (id, opts) => flowsRunCommand(id, opts));

/* ── suites ── */
const suites = program.command("suites").description("Manage suites");
suites
  .command("list")
  .description("List suites in the active workspace")
  .option("--api <url>", "TestImprint API URL")
  .option("--project <id-or-name>", "TestImprint project ID or name")
  .action(async (opts) => suitesListCommand(opts));
suites
  .command("run <id>")
  .description("Dispatch a run for every flow in a suite")
  .option("--env <name>", "Environment name (or id)")
  .option("--url <url>", "Ad-hoc target URL (alternative to --env)")
  .option("--browser <browser>", "Browser", "chromium")
  .option("--location <id>", "Private location id")
  .option("--wait", "Wait for all runs to finish; exit non-zero on any failure")
  .option("--timeout <seconds>", "Wait timeout in seconds (default 600)", "600")
  .option("--api <url>", "TestImprint API URL")
  .action(async (id, opts) => suitesRunCommand(id, opts));

/* ── runs ── */
const runs = program.command("runs").description("Inspect runs");
runs
  .command("list")
  .description("List recent runs")
  .option("--limit <n>", "Max results", "20")
  .option("--status <status>", "Filter by status")
  .option("--flow <id>", "Filter by flow id")
  .option("--suite <id>", "Filter by suite id")
  .option("--api <url>", "TestImprint API URL")
  .option("--project <id-or-name>", "TestImprint project ID or name")
  .action(async (opts) => runsListCommand(opts));
runs
  .command("status <id>")
  .description("Show a single run")
  .option("--json", "Emit raw JSON")
  .option("--api <url>", "TestImprint API URL")
  .action(async (id, opts) => runsStatusCommand(id, opts));
runs
  .command("watch <id>")
  .description("Poll a run until terminal; exit non-zero on failure")
  .option("--timeout <seconds>", "Wait timeout in seconds (default 300)", "300")
  .option("--api <url>", "TestImprint API URL")
  .action(async (id, opts) => runsWatchCommand(id, opts));

/* ── import ── */
program
  .command("import <file>")
  .description("Import normalized JSON or JUnit XML results. Use '-' for stdin; format is detected automatically.")
  .option("--framework <name>", "Override framework label (junit | pest | phpunit | playwright | cypress | jest | mocha | vitest | custom)")
  .option("--format <format>", "Input format: junit | json (auto-detected by default)")
  .option("--report-id <id>", "Stable CI/report identity for idempotent uploads")
  .option("--generation-id <id>", "Link results to their frozen automation export")
  .option("--suite <name>", "Group runs under this suite name")
  .option("--env <label>", "Environment label to record on the runs")
  .option("--api <url>", "TestImprint API URL")
  .option("--project <id-or-name>", "TestImprint project ID or name")
  .action(async (file, opts) => importCommand(file, opts));

/* ── reports ── */
program
  .command("sync <source>")
  .description("Preview or apply case and suite changes for qase, playwright, cypress, junit or xunit")
  .option("--api <url>", "TestImprint API URL")
  .requiredOption("--project <name>", "Qase code or local project name")
  .option("--dir <path>", "Upload matching local specs or XML to TestImprint for comparison")
  .option("--direction <direction>", "Select pull, push or both")
  .option("--apply <revision>", "Apply the reviewed revision, skipping conflicts and missing items")
  .option("--output <path>", "New directory for linked files outside the source folder")
  .option("--json", "Print machine-readable output")
  .action(async (source, options) => syncCommand(source, options));

const reports = program.command("reports").description("Inspect imports and export JUnit XML");
reports.command("list").description("List imported result reports").option("--api <url>", "TestImprint API URL").action(async (options) => reportsListCommand(options));
reports.command("batches <suite-id>").description("List explicit execution/import batches for a suite").option("--api <url>", "TestImprint API URL").action(async (suiteId, options) => reportsBatchesCommand(suiteId, options));
reports.command("export").description("Export a run or one explicit suite batch as JUnit XML")
  .option("--run <id>", "Run ID")
  .option("--suite <id>", "Suite ID")
  .option("--batch <id>", "Suite execution/import batch ID")
  .option("--format <format>", "Output format: junit", "junit")
  .option("-o, --output <path>", "Output file, or '-' for stdout", "-")
  .option("--force", "Replace an existing output file")
  .option("--api <url>", "TestImprint API URL")
  .action(async (options) => reportsExportCommand(options));

/* ── env ── */
const env = program.command("env").description("Inspect environments");
env
  .command("list")
  .description("List workspace environments")
  .option("--api <url>", "TestImprint API URL")
  .action(async (opts) => envListCommand(opts));
env
  .command("get <name>")
  .description("Show variables for an environment")
  .option("--shell", "Emit `export KEY=value` lines for `eval`")
  .option("--reveal", "Decrypt secret values (owner only)")
  .option("--json", "Emit JSON")
  .option("--api <url>", "TestImprint API URL")
  .action(async (name, opts) => envGetCommand(name, opts));

program.parseAsync(process.argv).catch((err) => {
  if (err instanceof ApiError) {
    error(err.message);
    process.exit(1);
  }
  error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
