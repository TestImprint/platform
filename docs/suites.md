# Suites and schedules

A **suite** groups flows for execution and manual cases for review. You can nest suites to organize the test library. A suite run executes only its own linked flows. Assigning a manual case or adding a child suite does not schedule additional runs.

## Creating a suite

Open **Test library → Suites → New suite**. Give it a name and optional description. Then add flows from the suite detail page, drag to reorder them, or remove flows that no longer belong.

When the suite runs, every flow in it is dispatched as its own run, in parallel by default. The suite itself is just a grouping; it doesn't create a single combined run. This means a suite of 12 flows produces 12 runs that each succeed or fail independently - useful for isolating which test broke.

## Organize cases and child suites

Open a suite and find **Manual test cases**. The list links to each case and shows its status and priority.

- Choose an **Unassigned case** and select **Add case**. Each case can belong directly to one suite. To move a case, select **Remove** on the current suite and add it to the destination. Removing it keeps the case in the workspace.
- Choose a **Parent suite** and select **Save parent**. Choose **Top level** to remove the parent. Suites can nest up to 12 levels. A parent cannot be one of the suite's own descendants.
- Follow **Parent suite** or **Child suites** links to browse the hierarchy.

From the **Suites** list, choose **Sync** to [compare cases and suites](test-case-import#sync-cases-and-suites) with Qase, Playwright, Cypress, JUnit XML or xUnit.net XML. The preview covers the workspace. Choose individual changes in either direction, check any required parent suites and confirm replacements. Flow assignments, schedules and execution history stay separate from definition sync.

## Running a suite manually

Choose **Run a suite** on the dashboard, then open the suite you want. In **Run suite**, choose the environments or ad-hoc URL and the target type. Expand **Browser & runner matrix** to change browser execution settings, **Data & run limits** for datasets and run limits, or **Managed test data & authentication** to select managed resources.

Check **Run selection** and choose **Run Suite**. Each flow runs against the applicable combinations in the matrix. You can monitor the resulting runs or use `testimprint suites run --wait` from the CLI.

## Schedules

A **schedule** runs a suite at a recurring interval. Open **Operations → Schedules** to see the next run across the workspace. Select **Active** or **Paused**, search by schedule or suite name, or sort by next run, last run, name or frequency.

Select a schedule to check its timing and execution settings. On a narrow screen, select the name to expand the details. **Scheduled runs** opens run history for the whole workspace. **Suite run history** shows scheduled runs for the selected suite across all its schedules.

### Create a schedule

1. Choose **New schedule** and select a suite with at least one flow. A schedule name is optional.
2. Set **Repeat every** to a preset or a custom interval from 5 minutes to 7 days. Enter a local **First run** time or leave it blank to wait one interval.
3. Check the suite's saved execution settings. Supply a target URL if needed and choose an available runner. Self-hosted workspaces can add a webhook under **Webhook alerts**.
4. Select **Start paused** if you want to review the settings before the first run. Choose **Create schedule**.

Schedules keep running after you sign out. The scheduler checks whether the last editor still has permission to manage schedules and execute runs. If either permission is missing, it pauses the schedule.

### How scheduling works

- A background ticker checks every 5 seconds (configurable via `SUITE_SCHEDULER_TICK_MS`) for schedules whose `nextRunAt` is in the past.
- Each due schedule is **claimed** atomically - even if multiple servers run the scheduler, only one will dispatch each tick.
- After dispatch, `nextRunAt` advances by `intervalMinutes`. If a schedule misses several windows (e.g. server downtime), it doesn't try to "catch up" with backfill runs - only the next window is honored.
- The schedule fires the `schedule.fired` event for any subscribed integrations.

### Pausing and resuming

**Pause** keeps the settings and the saved start time. If that time has passed, **Resume** asks for confirmation because a run may start immediately. To delay it, use **Edit schedule** to set a future **Next run** before resuming. Editing the name or frequency alone keeps the saved start time.

**Delete schedule** removes future runs after confirmation. The suite and existing run history remain available.

## Suite-level webhooks vs workspace integrations

There are two ways to get notifications:

1. **`webhookUrl` on the schedule** - fires a single, unsigned POST when the suite runs. Good for ad-hoc Zapier/n8n hooks tied to one schedule.
2. **Workspace [integrations](integrations)** - Slack, Discord, PagerDuty, email, or generic HMAC-signed webhooks that fire on `run.completed`, `run.failed`, `heal.suggested`, etc. Configured once, applied workspace-wide. This is the recommended path for production alerting.

You can use both - schedule-level webhooks for tooling integration and workspace integrations for human notifications.

## API

- `GET /api/suites`, `POST /api/suites`, `PATCH /api/suites/:id`, `DELETE /api/suites/:id`
- `POST /api/suites/:id/flows` - add a flow
- `DELETE /api/suites/:id/flows/:suiteFlowId`
- `GET /api/sync/members` lists case membership and suite parents.
- `PUT /api/sync/suites/:id/members` replaces the suite's direct list of manual cases.
- `PUT /api/sync/suites/:id/parent` changes the parent or moves the suite to the top level.
- `POST /api/suites/:id/run` - manual dispatch
- `GET /api/suites/:id/schedules`
- `POST /api/suites/:id/schedules`, `PATCH .../:scheduleId`, `DELETE .../:scheduleId`
- `GET /api/schedules` - list every schedule across all suites in the workspace

See the [suite and sync API reference](api-reference#case-and-suite-sync) for payload schemas.
