// These are acceptance criteria. Never infer a pass from the presence of a plan.
export const releaseName = "TestImprint 1.0.0";
export function qualificationSteps(instruction, expectedResult) {
  return [
    { instruction, expectedResult },
    {
      instruction: "Record the build, operator, outcome and supporting evidence. Link any blocker and its retest.",
      expectedResult: "Another reviewer can reproduce the decision from the attached evidence.",
    },
  ];
}

export const plans = [
  ["Core regression", [
    ["VERDICT", "Assertions detect real failures",
      "Replay positive and negative count, absence, URL, visibility and legacy AI assertions. Change the page so that a success message is hidden.",
      "Every invalid control fails for the intended reason. Unsupported actions cannot click or pass. No assertion is silently healed."],
    ["RECORD", "Record and maintain a browser test",
      "Record checkout, review selectors, add an assertion, edit a step, replay in a suite and inspect the saved definition.",
      "The replay uses the approved definition and reports the first failing step with evidence. Old runs retain their original definition."],
    ["PROJECTS", "Keep project results separate",
      "Create two projects with identically named suites. Import by name, import by id, repeat an upload and try an ambiguous upload.",
      "The selected project receives the upload once. Ambiguous imports fail. Existing assigned tests stay in their original project."],
    ["PLAN", "Manual evidence gates releases",
      "Link a requirement to a case. Execute it, edit the case, then refresh and rerun it.",
      "The release stays blocked while evidence is missing or stale. Each revision and previous verdict is available."],
    ["TRIAGE", "Investigate, assign and verify a failure",
      "Cause a regression twice. Assign one owner, verify a fix, then reproduce it. Repeat after an interrupted worker.",
      "Failed runs link to the inbox, recurrence reopens the issue, and worker recovery counts each affected run once."],
    ["API", "API tests and CI reporting agree",
      "Run a request with a business assertion. Export JUnit, import it from CI and compare outcomes in Runs, the SDK and CLI.",
      "Passed, failed, skipped and infrastructure errors stay distinct. Required checks without evidence cannot pass."],
    ["JOBS", "Schedules and private runs recover",
      "Schedule a suite in a named time zone, pause and resume it, interrupt a disposable runner, and review the queue and deliveries.",
      "No duplicate dispatch, stuck jobs or false success. Retries and notifications match the final verdict."],
    ["UX", "Complete the primary workflows without help",
      "Use a keyboard and narrow viewport to switch workspace and project, create a test, find its run and navigate to Failures and Releases.",
      "Focus stays visible, names remain readable and every icon has a label. The collapsed preference survives reload."],
  ]],
  ["Operations and release", [
    ["ACCESS", "Workspace permissions protect evidence",
      "Use separate owner, editor, viewer and restricted API identities. Review role changes, revocation and cross-workspace requests.",
      "Only permitted actions succeed. Exports, notifications, trace data and logs omit secrets. No demo credentials ship."],
    ["BUILD", "Produce and verify a signed appliance",
      "Build from a clean tag. Check the published checksum and signature with the trusted public key. Import and boot a fresh VM.",
      "First-run enrollment succeeds, required services are healthy, and a tampered release is rejected."],
    ["RECOVERY", "Recover three consecutive upgrades",
      "Repeat the supported upgrade and recovery procedure three times on disposable copies. Compare database, encrypted values, artifacts and identity after restore.",
      "All three cycles pass on the candidate. Keep versions, timings, checksums and per-cycle evidence."],
    ["LOAD", "Reach 99% controlled execution reliability",
      "Run the benchmark with a single unchanged candidate and inspect all 100 queued results, including expected failures.",
      "At least 99 end with the correct evidence and verdict. Zero false passes."],
    ["SOAK", "Sustain 14 continuous days of execution",
      "Run the continuous monitor on a stable candidate and review heartbeat timing, resource use, retries and errors.",
      "Fourteen uninterrupted days with both controls, no unexplained failures or false passes, no source drift and no missing samples."],
    ["SUPPORT", "Operate from the published guide",
      "Have a new operator follow the installation, update, rollback, recovery and troubleshooting guides. Produce a redacted support bundle.",
      "Supported versions, limits and recovery steps are clear. The operator completes each task without private instructions."],
    ["GA", "Review the final release candidate",
      "Check the same candidate against the full regression suite, defect register, dependency report and pilot evidence.",
      "All required regressions pass. No unresolved critical defects, high or critical dependency findings or known false passes. Each pilot has signed off."],
  ]],
  ["QA pilot", [
    ["QA", "QA completes a regression cycle",
      "Use a real QA project to record a test, link manual coverage, run a suite, triage a deliberate regression and verify its fix.",
      "A QA lead records the candidate, run links, findings, retest and decision using their own account."],
  ]],
  ["Product pilot", [
    ["PRODUCT", "Product makes a release decision",
      "Use an actual acceptance criterion. Review an uncovered requirement, inspect failure evidence and decide whether to ship after verification.",
      "A Product lead independently finds the blocker, explains the decision and records the candidate and evidence."],
  ]],
  ["Dev pilot", [
    ["DEV", "Dev verifies a CI change",
      "Publish a real CI report, open the failure, link the change and rerun after fixing it. Check the release decision from CI.",
      "A developer records the build and run links, fix, verification result and decision using their own account."],
  ]],
];
