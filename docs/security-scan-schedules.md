# Recurring native security scans

Self-hosted workspaces can schedule the native network scan against an operator-approved target. Configure targets with `QUALITY_LAB_NETWORK_TARGETS`, a JSON object keyed by workspace ID. Each target includes an ID, name, host, and explicit ports. Hostname targets also need pinned addresses. The schedule stores the target ID and a hash of this configuration. It never accepts a host, URL, or port list from the API caller.

Creating or editing a schedule requires both `quality:manage` and `runs:execute` permission. A schedule runs every 24 to 720 hours. The creator must explicitly authorize the target when creating, resuming, or changing it.

| Method | Path | Body |
| --- | --- | --- |
| `GET` | `/api/quality/security-schedules` | None. Returns `{ "records": [...] }`. |
| `POST` | `/api/quality/security-schedules` | `{ "targetId": "approved", "intervalHours": 24, "authorized": true, "name": "Daily scan" }` |
| `PATCH` | `/api/quality/security-schedules/:id` | `{ "version": 1, "status": "paused" }` or `{ "version": 2, "status": "active", "authorized": true }` |

The response includes each schedule's ID, name, status, version, timestamps, next run time, target ID, interval, last job ID, last attempt time, and pause reason. The target configuration hash and authorization flag stay server-side. Editing uses the current version and returns a conflict if another change won the race.

The scheduler enqueues a `network-scan` Quality Lab job when an active schedule becomes due. It checks the creator's current workspace membership and permissions and the target's current approval and configuration before dispatch. If either check fails, the schedule pauses. A versioned database claim prevents two workers from claiming the same due version. A queued job uses the same target validation and frozen configuration check as a manual native scan.

Before opening a connection, the worker rechecks the creator's permissions and confirms that the originating schedule remains active. Pausing a schedule prevents its queued scans from reaching the network; a scan that has already started continues under the worker's normal cancellation control. A workspace member with both scan permissions can cancel a queued or running scan from **Security → Scans**.

The scheduler records the next run time when it claims a due schedule. A process failure between that claim and job creation can miss that occurrence; the next interval remains scheduled. If job creation fails, the schedule pauses for review. Schedules do not run in hosted deployments.
