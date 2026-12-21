# Releases and test plans

Use **Releases** to collect the manual and automated evidence for a delivery. A release contains test plans and requirements. A test plan is one execution cycle with a deliberately selected set of test cases.

## Review progress

The overview starts with the active release that has the nearest target date. Choose a release by name at the top, or select the eye icon beside a release in the list to preview its results. Select **View release** to see the full scope and approval controls.

The chart counts selected cases in current plans. The requirement summary counts active requirements. The list includes all linked plans and requirements, so its totals can be higher. On a phone, expand **Plans and requirements** to see the breakdown.

Use the **Releases** and **Test plans** tabs to search and filter the newest 200 records of each kind. Filter plans by release or choose **Independent plans** to find cycles without a release.

## Build a release scope

1. Open **Releases**, select **New release**, and enter a name and optional target date.
2. Add a test plan. Choose an automation suite if some cases have linked flows, or leave the plan manual.
3. Select test cases and choose **Freeze selected cases**. TestImprint saves each case's current revision, manual steps, and linked flow definition.
4. Assign a workspace member to each case from the guided execution view.
5. Add the release's acceptance requirements in **Requirements** and link the cases that verify them.

To create an independent cycle, select **New test plan** on the Releases page and keep **Independent plan** selected.

## Reuse a manual plan

Use a template when you run the same checks for each build. A template remembers which cases to include and who normally tests each one. Each launch creates a separate test plan with its own evidence.

1. In **Releases → Templates**, choose **New template**. Name it, select cases and choose default assignees. You can also open an existing test plan and choose **Save as template** to start from its selection. Results, notes and evidence stay with the original plan.
2. Select the template and choose **New run**. Enter a name such as *Checkout regression, build 42*. Review the cases, change any assignments for this run and optionally choose a draft or active release.
3. Choose **Start run**. TestImprint freezes the current case revisions and opens the execution queue. Each case starts untested. If a case changed during preview, review the new version before starting. Replace or clear any assignee who left the workspace.
4. Follow **Template history** to compare runs. If build 42 failed and build 43 passed, both outcomes remain visible. History shows recorded results. Open a run to check its current readiness and any stale evidence.

Use **Edit template** to update future runs. Existing runs keep their scope, assignments and observations. To create, edit or launch a template you need **Edit test plans and releases**.

## Run a manual cycle

Open a test plan and select a case in its execution queue. Follow its frozen preconditions, instructions, expected outcomes, and cleanup steps. Record each step's outcome and observations, then save the overall case outcome with notes and evidence links.

Supported case outcomes are **untested**, **passed**, **failed**, **blocked**, **skipped**, and **retest**. A manual pass requires every frozen manual step to pass. Blocked and skipped results require a reason. Skipping a selected case does not satisfy release readiness.

Evidence links must be HTTP or HTTPS URLs without embedded credentials. Saving an execution appends a history entry with its author, timestamp, definition hash, step observations, notes, evidence links, and optional automated run. Re-execution preserves earlier entries. Concurrent updates return a conflict so another tester's work is not silently overwritten.

## Add automated evidence

Choose a suite in plan settings, then select an environment or target URL and run the suite. The suite's browser, device, environment, and dataset matrix is preserved. The latest launch becomes the plan's current automated batch.

Cases with linked flows read the canonical quality verdict of every matching logical root run in that batch. Retries remain part of the same logical run. Required visual review keeps evidence pending; failed accessibility/performance checks, execution failures, and quarantined evidence prevent a pass. One passing browser or data row cannot hide another failing row. Manual status cannot override the current batch's automated gate.

You can also attach a new run ID for a case's linked flow. The run must belong to the workspace, start after the case was selected, and execute the same frozen flow definition. Attaching a single passing run does not bypass failing rows in the current suite batch.

## Changed definitions

A case becomes **stale** when its current source definition differs from the revision selected for the plan, or when its source is deleted. Changes to a linked flow or shared fragment also change the case's effective definition. Stale evidence cannot approve a release.

Choose **Accept latest definition & retest** to freeze the current case revision and reset its current outcome to retest. Earlier execution history remains available. Review the corresponding requirement's latest definition as well, then collect new evidence. This makes changes to the accepted scope explicit.

## Approve and preserve

A plan is ready only when it contains at least one case and every selected case has current passing evidence. A release additionally requires every active requirement to have passing coverage in that release.

Completing ready plans and approving ready releases requires both **Edit test plans and releases** and **Manage quality**. Completed plans and released/archived releases lock evidence edits. Reopen them before changing scope or execution results. Archive completed work to retain its history. Only empty draft releases and plans without execution history can be deleted; cases with saved execution history remain part of their cycle.

**Edit test plans and releases** lets members change scope. **Review results** lets them record manual results. All members can read plans, snapshots, and evidence. Assignees must be members of the current workspace.

## API

| Endpoint | Purpose |
|---|---|
| `GET/POST /api/releases` | List or create release scopes |
| `GET/PATCH/DELETE /api/releases/:id` | Read readiness, edit, approve, or delete an empty draft |
| `GET/POST /api/test-plan-templates` | List templates by optional project or create one from case assignments or a source plan |
| `GET/PATCH /api/test-plan-templates/:id` | Preview current cases and run history or replace template defaults using the current version |
| `POST /api/test-plan-templates/:id/runs` | Freeze the preview as a named, active manual plan |
| `GET/POST /api/test-plans` | List or create execution cycles |
| `GET/PATCH/DELETE /api/test-plans/:id` | Read evidence or manage a cycle |
| `POST /api/test-plans/:id/cases` | Select and freeze test cases |
| `PATCH /api/test-plans/:id/cases/:caseId` | Assign, record step evidence, or attach a run |
| `POST /api/test-plans/:id/cases/:caseId/refresh` | Accept a changed definition and require retesting |
| `GET /api/test-plans/:id/cases/:caseId/history` | Read immutable saved execution entries |
| `DELETE /api/test-plans/:id/cases/:caseId` | Remove an unexecuted case from scope |
| `POST /api/test-plans/:id/run` | Dispatch the linked suite as a new plan batch |

To create a template, supply a `name` and either a `sourcePlanId` or a `cases` array of `testCaseId` and `assigneeId` pairs. Use `null` for an unassigned case. To launch, read the template, then send the run's `name`, optional `releaseId`, template `version` and all previewed cases. Send only `testCaseId`, `definitionHash` and your chosen `assigneeId` for each case. On a version or definition conflict (HTTP 409), fetch the preview again and confirm the changes.

List responses include up to 200 releases, plans or templates. Plans and templates contain at most 500 cases. Template details include all originating runs. Each case history request returns the newest 100 saved entries.
