# Runs

A **run** records an execution attempt against a target URL. A dispatched flow starts at `pending`, then becomes `running` and finishes as `passed`, `failed`, or `error`. Imported reports can also record `skipped` outcomes. Automatic retry attempts remain linked to the original logical run.

For a guided review of status, evidence, visual changes, and external reports, see [Reviewing test results](reviewing-results).

## Lifecycle

```
pending  ──> running  ──> passed
                     └──> failed
                     └──> error
```

- `pending` - created but not yet picked up by a runner. Cloud runs jump to `running` within a few seconds; private-location runs wait until the connector polls.
- `running` - actively executing. Step results stream in as each step completes.
- `passed` - this execution attempt completed successfully, including any successful in-run healing.
- `failed` - execution or a required runner check failed.
- `error` - execution could not complete reliably, or an external framework reported an execution error.

Execution is **terminal** when its status is `passed`, `failed`, `error`, or an imported `skipped`. A skipped result supplies no passing release evidence. Release decisions use the separate quality verdict, which also waits for quality finalization, automatic retries, and required visual review.

## Release gate

`GET /api/runs/:id` includes `qualityVerdict`:

```json
{
  "status": "pending",
  "terminal": false,
  "rootRunId": "run-original",
  "effectiveRunId": "run-retry",
  "attempt": 2,
  "attempts": 2,
  "quarantined": false,
  "reasons": ["visual_review_pending"]
}
```

The verdict belongs to the entire retry chain. Querying either the original run or a retry returns the same release decision. The original execution status stays unchanged, so an original `failed` run can have a `passed` quality verdict after its retry succeeds. Follow `effectiveRunId` to inspect the final attempt's evidence.

- `pending`: execution, retry, quality finalization, or a required visual approval remains outstanding. `terminal` is false.
- `passed`: the final attempt passed all required checks and any visual changes have been approved. `terminal` is true.
- `failed`: the final attempt failed, visual review was rejected, or a required quality check failed or could not produce evidence. `terminal` is true.

Poll until `qualityVerdict.terminal` is true and use `qualityVerdict.status === "passed"` for the release decision. The dashboard, CLI, SDK `runs.waitFor`, repository Action, and GitHub Checks use this decision. A passing execution status alone does not release a change. A quarantined failure remains a failed gate.

Required accessibility scan errors and missing performance measurements fail the gate; unavailable evidence is never treated as zero violations or a passing budget. The applicable quality policy is captured at dispatch with the execution definition, environment, and device configuration. Later edits do not change those queued inputs or their retries. Private connectors must supply the configured scan evidence when completing a job. Imported results also finalize before their gate can pass.

Machine-readable reasons include `execution_pending`, `quality_finalizing`, `visual_review_pending`, `visual_rejected`, `execution_failed`, `execution_error`, `performance_unavailable`, `performance_budget_failed`, `accessibility_unavailable`, and `accessibility_violations`.

Automatic retries and finalization are published atomically. Cloud workers hold renewable database leases; a stale worker cannot publish results after ownership changes. Interrupted quality finalization fails closed rather than replaying its partial decisions.

## Inspecting a run

Open any run from the dashboard for:

- **Header** - status, duration, steps passed, gate, attempt, browser, environment, target URL, runner type
- **Release gate** - appears as its own section when the gate failed, the test is quarantined, there was more than one attempt, or a check needs attention. It lists the reasons and links to the final retry's evidence
- **Run timeline** - one segment per step, sized by duration. Select a segment to open its step. Skipped steps are narrow stubs
- **Failed runs** open on the first failed step, with the message, expected value and captured actual value at the top of the inspector
- **Test steps** groups actions and checks with status and duration. Use **Compare** for screenshots and timing changes. **Copy step link** points teammates to a specific step.
- **Healing suggestions** - any heals proposed during the run, ready to approve / reject
- **AI analysis** - see [AI analysis](#ai-analysis) below
- **Share link** - see [Share links](#share-links)

## AI analysis

For failed runs, open **AI investigation** and select **Analyze failure** to request an analysis from the configured AI provider. It reads available failure context and produces:

- **Root cause** - what likely went wrong (selector drift, timing, missing data, etc.)
- **Suggested fixes** - concrete next steps
- **Confidence** - how sure the model is

Analysis is cached on the run. Use it as an investigation starting point and verify its suggestions against the retained evidence.

## Healing

When an eligible browser step fails, TestImprint can try a replacement selector by inspecting the DOM. If it finds one with sufficient confidence (`HEAL_CONFIDENCE_THRESHOLD`), it:

1. Re-executes the step with the new selector. If that succeeds, the step is marked `healed` and the run continues.
2. Records a `HealSuggestion` row regardless of whether the in-run heal worked.

The suggestion shows the original selector, the proposed selector, the reasoning, and a confidence score. You can:

- **Approve** - the flow is updated to use the new selector going forward, and the suggestion is marked `approved`. This fires the `heal.approved` event.
- **Reject** - the suggestion is dismissed. The flow is unchanged.

Healing only fires for failed steps. If a step passes outright, no suggestion is generated.

The healing queue at `/dashboard/healing` collects pending suggestions across the workspace so you can triage in one place. After approving a change, run the flow again to verify the updated definition.

## Screenshots

Failed browser steps can include an inline **Screenshot at failure**. Supported visual captures are also retained through the authenticated artifact/image store and can include current, baseline, and difference images. Capture availability depends on the runner, step, privacy rules, and retention; a successful or healed step can still have visual or structural evidence.

Use **Inspect** for retained before/after DOM or native hierarchy captures. Open **Failure timeline** or **Events** for correlated events. These are separate from pixel screenshots and a flow's authoring replay. Older runs and imported results may not have these captures. See [Snapshot Explorer and timeline](snapshot-explorer).

## Run analytics

**Runs** opens on the last seven UTC calendar days, including today. Choose **Last 30 days**, **Last 90 days**, or **All time** to see older attempts. The pass rate divides passed attempts by the sum of passed, failed and errored attempts. Average duration includes only those attempts with a recorded duration. Pending, running and skipped attempts contribute to neither metric.

Select a segment in the sequence of up to 11 recent runs, or a row in the table, to inspect that attempt. The side panel shows nearby runs of the same flow, including runs outside the current filters. If the next attempt passed, you can open it directly. Select **Open full run** to inspect steps and evidence. Press Escape to return to the list.

Choose **Trends** for daily outcomes and average durations in a 7, 30 or 90 day window. Gaps in the duration chart mean that no duration was recorded that day.

## Run history filters

Press `/` to focus search. **Filters** narrows the overview and table together. The status tabs narrow just the table so you can compare a subset against the same overall pass rate. Sort by **Created (UTC)** or **Duration**. The table shows 25 runs per page. You can bookmark the URL to keep the date range, filters, sort order and page.

- `flowId` - runs of a specific flow
- `suiteId` - runs from a specific suite (manual or scheduled)
- `status` - `passed`, `failed`, `error`, `skipped`, `running`, `pending`
- `triggerSource` - how the run started, such as `manual`, `schedule`, or `import`
- `executionMode` - `cloud`, `private`, `external` (imported)
- `search` - part of the target URL, flow name or run ID, including a short ID starting with `#`

## Share links

Sometimes you want to send a run to someone outside the workspace - a developer, a PM, or a stakeholder who shouldn't have full TestImprint access. Click **Share** on a run detail page to generate a public link.

- The link shows a read-only view of the run: status, steps, screenshots, durations.
- Environment secrets and API keys are not included in the public run payload. Inspect screenshots and other displayed evidence for application data before sharing.
- You can revoke a share link at any time. Its opaque token is checked against the saved link record; optional expiry also limits access.
- Multiple links per run are allowed if you want to share with different audiences.

Share links are great for filing bug reports - paste the link and the developer can see exactly what failed without needing access.

## Trigger sources

Each run records who or what dispatched it:

| Source     | Meaning                                                       |
|------------|---------------------------------------------------------------|
| `manual`   | A user clicked **Run** in the dashboard                       |
| `schedule` | A schedule fired and dispatched this run                      |
| `import`   | An external test result was ingested via `/api/import`        |

This is useful for analytics - for example, filtering "all failed scheduled runs in the last 7 days" gives you a clean monitoring signal that excludes one-off manual debugging.

## API

- `GET /api/runs?...` - list runs with filters
- `GET /api/runs/history` - paginated history, status counts, latest runs and daily trends
- `GET /api/runs/:id/context` - selected run and nearby attempts of its flow
- `GET /api/runs/:id` - full detail including step results
- `GET /api/runs/analytics?days=N` - daily aggregates
- `POST /api/runs/:id/analyze` - request AI analysis
- `POST /api/runs/:id/share` - generate a share link
- `GET /api/runs/:id/share` - list active share links
- `DELETE /api/runs/:id/share/:linkId` - revoke
- `GET /api/healing` - list heal suggestions (workspace-wide)
- `PATCH /api/healing/:id` - `{action:"approve"|"reject"}`

See [API reference](api-reference) and [Events](events) for full schemas.
