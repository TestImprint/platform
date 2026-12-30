# Reviewing test results

Start in [Runs](/dashboard/runs) and select an execution. In the side panel, confirm the target, environment, browser or device, and time. Select **Open full run** for the steps and evidence. A result from a different environment or an earlier definition may not verify the change you are reviewing.

Workspace members with read access can inspect evidence. Review decisions, new executions, and definition changes require the corresponding permissions; a viewer cannot approve or edit evidence merely by opening its page.

## Read the attempt and the release gate

The status badge in **Run Detail** describes that execution attempt. **Release gate** shows the shared quality verdict for the logical run, including its automatic retry attempts and required checks.

| What you see | What to do |
| --- | --- |
| Execution `pending` or `running` | Wait for execution. A private run may be waiting for its connector or device. |
| Release gate `pending` | Read the reason. Execution, retries, quality finalization, or required visual approval may still be outstanding. |
| Release gate `failed` | Inspect the stated reasons and the final attempt's evidence. A required scan that could not run is a failure to supply evidence, not a clean scan. |
| Release gate `passed` | The final attempt satisfied the required checks. Review its context and any release-specific scope before using it as approval evidence. |
| External execution `skipped` | No passing execution was supplied. A skipped test does not satisfy release readiness. |

For example, an original attempt can remain **failed** after a successful retry gives the logical run a passing gate. Select **View final retry evidence** when it appears. Conversely, an execution marked **passed** can still have a pending gate while visual changes await review.

Quarantine remains visible as context. It does not turn a failing test into passing release evidence. Plans and requirements also check their accepted definitions and all required matrix rows; one successful browser or dataset row cannot hide a failure elsewhere. See [Releases and test plans](releases) and [Requirements coverage](requirements).

## Confirm what was executed

Expand **Captured definition** to inspect the saved revision, step count, definition hash, composition, and available device settings. Dispatch captures the execution definition, environment, device configuration, and quality policy. Later edits apply to future runs; retries retain their captured inputs.

This is especially useful when today's flow editor differs from an older run. A legacy run may have no retained definition snapshot. Do not infer its historical steps from the current editor. See [Versions and frozen runs](version-history).

For a device run, also review **Device Lab execution**, its device/OS/app information, and **Evidence and cleanup notes** when present. A device marked as needing cleanup must be inspected before reuse.

## Find the first useful failure

The viewer selects the first failed step. Review its message, duration, expected result, and screenshot. Select **Inspect** for the selector and frozen state. **Results** shows available API responses, assertion outcomes, and child actions. Use **Copy step link** to direct another workspace member to this evidence.

If the release gate failed but the steps look successful, return to its reason list. Required accessibility, performance, or visual checks can explain the blocked result. Missing measurements are not evidence that a budget passed.

Open **AI investigation** and select **Analyze failure** to request a suggested explanation and next action. Compare it with the captured evidence before changing the test or application. A confidence score is an estimate, not a verified root cause.

## Inspect snapshots and the timeline

In **Test steps**, choose a step. Switch between **Before**, **After** and **Diff** to see what changed. If the inspector is closed, select **Show inspector**. Use **Find a captured element** or click the preview to inspect an element’s selector, text, attributes, and bounds.

![Snapshot Explorer showing the capture after the Click order step, with the clicked button outlined and its details in the inspector](/docs/images/snapshot-explorer.png "Demo checkout captured 2026-12-30. Choose Before, After or Diff above the preview, then select an element to inspect it. State changes lists what the step altered.")


Use **Fit width** to see the whole page, **Actual size** to check details, or **Expand preview** for more room.

Under **State changes**, choose **Against before state** to inspect the action's observed changes, or **Against last passing run** to compare with compatible passing evidence. A suitable passing capture must exist for the matching target, environment, browser/device cohort, and step. An unavailable comparison is not a matching pass.

The preview reconstructs retained DOM or native hierarchy data. Scripts, requests, and interactions are disabled. External fonts, images, frames, and some content can differ from the original; use screenshots for pixel-level evidence. A native before hierarchy does not imply that a separate before screenshot exists.

Open **Failure timeline** or **Events** to inspect step boundaries, navigation, console/page errors, requests, API actions, and supported native events. Filter by event type or selected step. When recording timing is available, event times can seek a session video; alignment is approximate.

To turn an observed state into a test, select an element and choose **Review assertion**. Check the draft, replace changing literal values with variables where needed, then select **Add assertion to flow**. This creates a definition change. If the source changed meanwhile, refresh and review the draft again. See [Snapshot Explorer and timeline](snapshot-explorer).

## Compare screenshots and review visual changes

Use **Compare** to drag between available images or review a matching step from the last passing run. The **Slower** filter flags increases of at least 250 ms and 50% together. Step visual-difference controls open the retained visual comparison when images are available. For pending decisions, open [Quality Center](/dashboard/quality) → **Visual review** and inspect **Baseline** beside **Current**.

Choose **Approve baseline** only when the new appearance is expected: this accepts the change and promotes the current image as its comparison baseline. Choose **Reject** for an unexpected change. Review each affected step; approving an image does not excuse a functional failure or a missing required scan.

Quality Center → **Compare** compares two runs' status, timing, and visual movement. For a whole-journey investigation, select **Investigate** in Run Detail to open the snapshot workbench in Testing Lab. Structural differences identify observed divergence; they do not establish its cause.

## Review healing and verify a fix

A **healed** step means the runner continued using a replacement selector. Inspect the original and proposed selectors, reasoning, confidence, and surrounding evidence. Confirm that the replacement points to the intended control.

Use **Approve** or **Reject** on the run's suggestion, or open [Healing](/dashboard/healing) to review the workspace queue. Approving a suggestion updates the flow for future executions. It does not rewrite the captured definition of the run you are reading or independently prove that the application is correct.

Use **Re-run** to collect new evidence after a fix. A new run uses the current flow; automatic retries retain the original captured definition. For recurring failures, use Quality Center → **Failure inbox** to assign ownership, retain investigation notes, and resolve the failure using a qualifying verification run. See [Failure triage](workflows#failure-inbox).

## Check artifacts and missing evidence

Device runs can expose **Session artifacts** and, where available, **Session video and device logs**. Download only the files relevant to your investigation. A flow's **Replay** tab shows its retained authoring recording when available; it is separate from a later run's snapshots and device recording.

Capture support, privacy rules, storage budgets, and retention affect what is available. Older runs, imported results, and unsupported targets may have no snapshots or video. Expired or corrupted artifacts are unavailable; absence does not establish that the application passed. Read capture and cleanup notes before drawing a conclusion.

Before using **Share**, inspect the evidence for application data. Public run links can expose their read-only run view and retained images to anyone holding the link. Other private inspector artifacts still require their normal access. Use an appropriate expiry and revoke links when finished; secret masking does not replace review of screenshot content.

## Review external reports

Open [Settings → Reporters](/dashboard/settings?tab=reporters) to inspect **Report import history** or upload a fresh report. In an imported run, **External test evidence** can show the framework, class/file, dataset, stable test ID, reported issues, retry history, and standard output/error that the producer supplied.

JUnit XML preserves external outcomes and metadata. It does not supply executable browser actions or prove that TestImprint captured a DOM. **Re-run** is disabled for external-only results; use **Upload new results** after executing the original framework again.

Use **Download run JUnit XML** for one run. For a suite, select **Suite launch batch** before **Download suite JUnit XML** so the export represents one execution/import batch. See [JUnit, Pest and PHPUnit reports](junit-reporting) for outcome and identity rules.

## Review generated automation before downloading

From a flow, select **Export automation** and choose your framework, language and project options. Select **Generate project preview** to check the full flow. If the dialog lists workspace checks that require TestImprint, **Export compatible steps** previews only the actions and assertions using your selected options. Unsupported steps still block the export.

Review edits in the file editor and keep credentials in runtime environment variables. Select **Download project ZIP** when the preview is supported. If the source flow or options changed, generate a fresh preview. Editing a generated file does not update the flow in TestImprint.

**Export compatible steps** selects **Export actions and assertions only**. TestImprint still applies the original quality and retry policies to imported results. You can inspect the generation and bundle identifiers and see whether the downloaded files were edited. See [Automation code generation](automation-codegen) for target-specific capabilities.
