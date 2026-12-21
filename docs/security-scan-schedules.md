# Recurring native security scans

Self-hosted workspaces can schedule the native network scan against an operator-approved target. Configure targets with `QUALITY_LAB_NETWORK_TARGETS`, a JSON object keyed by workspace ID. Each target includes an ID, name, host, and explicit ports. Hostname targets also need pinned addresses. The schedule stores the target ID and a hash of this configuration. It never accepts a host, URL, or port list from the API caller.

Creating or editing a schedule requires both `quality:manage` and `runs:execute` permission. A schedule runs every 24 to 720 hours. Only the creator may change the interval or target, or resume a schedule. Creating, resuming or changing the target requires explicit approval. Another workspace member with both permissions may pause a schedule. If the creator has left, pause the old schedule and create a replacement under the new owner.

| Method | Path | Body |
| --- | --- | --- |
| `GET` | `/api/quality/security-schedules` | None. Returns up to 200 records and an optional `nextCursor`. Pass it as `?cursor=<nextCursor>` to retrieve the next page. |
| `POST` | `/api/quality/security-schedules` | `{ "targetId": "approved", "intervalHours": 24, "authorized": true, "name": "Daily scan" }` |
| `PATCH` | `/api/quality/security-schedules/:id` | `{ "version": 1, "status": "paused" }` or `{ "version": 2, "status": "active", "authorized": true }` |

The response includes each schedule's ID, name, status, version, timestamps, next run time, target ID, interval, last job ID, last attempt time, and pause reason. The response also includes `canResume` for the current viewer. The internal target hash and approval record stay server-side. Editing uses the current version and returns a conflict if another change won the race.

The console binds confirmation to the selected workspace and target configuration. API clients can send the target's opaque `configHash` from the capabilities response as `targetConfigHash` when creating or resuming. A changed revision returns HTTP 409 and requires fresh confirmation. A name-only edit preserves an already queued occurrence.

**Upgrading from RC7** requires the creator to confirm existing schedules again. Previously queued occurrences with no recorded approver cannot run. Older schedules pause on their next due check. To renew one immediately, pause it and confirm it again as its creator.

The scheduler enqueues a `network-scan` Quality Lab job when an active schedule becomes due. It checks the creator's current workspace membership and permissions and the target's current approval and configuration before dispatch. If either check fails, the schedule pauses. A versioned database claim prevents two workers from claiming the same due version. A queued job uses the same target validation and frozen configuration check as a manual native scan.

Before opening a connection, the worker rechecks the creator's permissions and confirms that the originating schedule remains active. Pausing a schedule prevents its queued scans from reaching the network; a scan that has already started continues under the worker's normal cancellation control. A workspace member with both scan permissions can cancel a queued or running scan from **Security → Scans**.

The scheduler records the next run time when it claims a due schedule. A process failure between that claim and job creation can miss that occurrence; the next interval remains scheduled. If job creation fails, the schedule pauses for review. Schedules do not run in hosted deployments.
