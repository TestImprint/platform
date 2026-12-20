// Offline review only. Never load application configuration, replay browser
// actions, or print names, selectors, URLs, DOM text, expected values or errors.
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { advancedChildren } from "../src/lib/runner/advanced-types.ts";
import { validatePublishedStep } from "../src/lib/runner/assertions.ts";

if (process.argv.length !== 3 || !process.argv[2] || process.argv[2].startsWith("-")) {
  console.error("Usage: node --import tsx scripts/audit-assertions.mjs <sqlite-backup-path>");
  process.exit(1);
}

function inspect(steps, reasons, depth = 0) {
  if (!Array.isArray(steps) || depth > 8) {
    reasons.add("malformed-definition");
    return;
  }
  for (const raw of steps) {
    try {
      const step = validatePublishedStep(raw);
      if (step !== raw) reasons.add("legacy-text-assertion");
      if (step.action === "assert") {
        if (step.assertion_type === "count" && (!Number(step.value) || /\{\{/.test(step.value))) reasons.add("zero-or-dynamic-count");
        if (step.assertion_type === "absent") reasons.add("absence");
        if (step.assertion_type === "url") reasons.add("url");
        if (step.assertion_type === "visible" && step.value) reasons.add("visibility-with-text");
      }
      if (["dblclick", "right_click", "file_select"].includes(step.action)) reasons.add("recorder-action");
      if (step.action === "advanced") inspect(advancedChildren(step), reasons, depth + 1);
    } catch {
      reasons.add("invalid-action-or-assertion");
    }
  }
}

const database = new DatabaseSync(resolve(process.argv[2]), { readOnly: true, enableLoadExtension: false });
try {
  database.exec("PRAGMA query_only = ON; BEGIN");
  const totals = { flows: 0, fragments: 0, runsWithDefinitions: 0, runsWithoutDefinitions: 0 };
  const findings = [];
  function review(kind, row, fields) {
    const reasons = new Set();
    for (const field of fields) {
      try {
        const value = JSON.parse(row[field]);
        inspect(field === "executionDefinition" ? value.steps : value, reasons);
      } catch {
        reasons.add("malformed-definition");
      }
    }
    if (row.healed) reasons.add("healed-assertion");
    if (row.legacy) reasons.add("legacy-text-assertion");
    if (reasons.size) findings.push({
      kind, workspaceId: row.workspaceId, id: row.id,
      ...(kind === "run" && { flowId: row.flowId, status: row.status }),
      reasons: [...reasons].sort(),
    });
  }
  for (const row of database.prepare("SELECT id, workspaceId, steps, setupSteps, teardownSteps FROM Flow ORDER BY id").iterate()) {
    totals.flows++;
    review("flow", row, ["steps", "setupSteps", "teardownSteps"]);
  }
  for (const row of database.prepare("SELECT id, workspaceId, steps FROM FlowFragment ORDER BY id").iterate()) {
    totals.fragments++;
    review("fragment", row, ["steps"]);
  }
  const runs = database.prepare(`
    SELECT r.id, r.workspaceId, r.flowId, r.status, r.executionDefinition, s.healed, s.legacy
    FROM Run r LEFT JOIN (
      SELECT runId, MAX(status = 'healed' OR healedSelector IS NOT NULL) AS healed,
             MAX(action = 'assertion') AS legacy
      FROM StepResult WHERE action IN ('assert', 'assertion') GROUP BY runId
    ) s ON s.runId = r.id
    WHERE r.importedReportId IS NULL ORDER BY r.id`);
  for (const row of runs.iterate()) {
    if (row.executionDefinition) totals.runsWithDefinitions++;
    else totals.runsWithoutDefinitions++;
    review("run", row, row.executionDefinition ? ["executionDefinition"] : []);
  }
  console.log(JSON.stringify({ totals, findings }, null, 2));
} finally {
  database.close();
}
