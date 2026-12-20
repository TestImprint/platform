# First verified test and failure triage

The dashboard guide follows three milestones: record a flow against your application, add an assertion that checks the expected outcome, and pass the required quality gates. Seeded demo flows and runs do not count toward these milestones.

If your application requires credentials, create an environment in Settings, store credentials as secret variables, and reference them in the recorded flow. Select the environment when running the flow. Failed attempts link directly to the run evidence so you can correct the flow and retry.

`GET /api/onboarding/status` returns the guide flags, the latest real flow/run, and activation timestamps (`firstFlowAt`, `firstRunAt`, `firstPassedAt`, and `timeToFirstPassMs`, measured from workspace creation). `POST /api/onboarding/events` records the first occurrence of each guide action per user and workspace. Supported names are `recorder_opened`, `flow_opened`, `environment_opened`, `run_opened`, and `ci_opened`.

## Failure inbox

Open **Failures** in the sidebar. The **Unresolved** view includes open and acknowledged failures, with the most recently seen first. Search by failure title or test name, filter by priority, or choose **Assigned to me** or **Unassigned**. The status counts reflect those filters across all pages. Choose **All** to include resolved and ignored failures.

Select a failure to review its notes, affected runs, and linked defects. On narrow screens, use **Back to list** to return to the filtered queue. **Copy link to failure** creates a direct link that workspace members can open even after the failure is resolved.

Editors, admins, and owners can choose **Triage failure** to assign an owner, set priority, attach an issue URL, and save investigation notes. Switching between failures keeps unfinished edits while the inbox stays open. Choose **Save triage** before leaving the page. Viewers can inspect the evidence.

Use **Compare to last passing** to find the latest earlier passing quality verdict for the same flow, environment, and browser. Use **Rerun affected flow** to start verification in that context. This creates a new run; private runs require the original location to remain active.

To resolve a failure, select a verification run created after the latest occurrence. The flow, environment identity, target origin, and browser must match, and the complete quality verdict must pass. If the cluster spans several contexts, every affected context needs a passing run after its most recent failure. Pending visual review, failed checks, and quarantined runs cannot serve as resolution evidence. The inbox preserves links to the passing evidence. If the failure recurs, it reopens automatically while keeping its owner, issue link, and notes.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/quality/clusters?status=unresolved&mine=true&counts=true&cursor=…` | Filter and paginate the inbox. Optional filters include `priority`, `search`, and either `mine` or `unassigned`. Counts exclude the status and cursor filters. |
| `GET /api/quality/assignees` | List eligible workspace members |
| `PATCH /api/quality/clusters/:id` | Update `assigneeId`, `priority`, `issueUrl`, `notes`, or `status` |
| `POST /api/quality/clusters/:id/rerun` | Start a verification run |
| `GET /api/quality/compare/last-passing/:runId` | Compare with the previous passing verdict |

Resolving requires `{ "status": "resolved", "resolutionRunId": "…" }`. Invalid or stale evidence returns `400`; a new occurrence arriving during verification returns `409`. Clearing an assignee or issue link uses `null`. Other available statuses are `open`, `acknowledged`, and `ignored`.

The [run quality verdict](runs) is shared with the CLI and GitHub checks. See [GitHub integration](github-checks) for App installation and automatic pull-request execution, and [operations](operations) for durable queue recovery and deployment checks.
