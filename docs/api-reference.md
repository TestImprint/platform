# API reference

The TestImprint REST API powers the dashboard, the [CLI](cli), and any custom integrations you build. This page is the authoritative endpoint catalog.

## Base URL

`https://your-instance.example.com` (or whatever you've deployed to). Local development is `http://localhost:3001`.

## Authentication

Every endpoint under `/api` (except `/api/auth/signup`, `/api/auth/signin`, public preview endpoints, and connector endpoints) requires authentication. See [Security → Authentication](security#authentication).

```http
# Browser sessions
Cookie: session=<jwt>

# CLI / CI / programmatic
Authorization: Bearer qvk_...
```

All authenticated endpoints scope to the active workspace. Switching workspaces changes which records are visible.

## Conventions

Testing Lab operations are cataloged in the downloadable [OpenAPI specification](/api/openapi.yaml). Feature guides document their validated configuration and state transitions:

- [Investigations, snapshot comparisons, coverage and traces](testing-lab)
- [Advanced flow blocks, files, network replay and permission matrices](runner-lab)
- [Messaging, preview environments, contracts, load and component testing](testing-services)
- [Discussions, reviewed drafts, phone companions, exploratory sessions and evidence packs](team-lab)

Signed message receivers and scoped companion capabilities authenticate independently of browser sessions. Their tokens grant only the specific inbox delivery or frozen manual assignment; they do not grant workspace access.

- Request bodies are JSON: `Content-Type: application/json`, except multipart app uploads.
- Successful responses are JSON; `204 No Content` is used for deletes
- Errors return `{"error": "human readable message"}` with `4xx`/`5xx` status
- Timestamps are ISO 8601 strings
- IDs are opaque strings (usually CUIDs; uploaded app build IDs may be UUIDs).

---

## Auth

### `POST /api/auth/signup`
Create a new account. The optional `workspace` names a new personal workspace and defaults to the part of the email before `@`. To join an existing workspace, pass the link's token as `inviteToken` with the matching email. The server uses the invitation's workspace and role, ignores `workspace` and creates no personal workspace. An invalid invitation fails signup.
```json
{ "email": "you@example.com", "password": "...", "workspace": "Acme Co" }
```

### `POST /api/auth/signin`
Include the optional `inviteToken` to accept a matching invitation and activate its workspace when signing in.
```json
{ "email": "you@example.com", "password": "..." }
```

### `POST /api/auth/signout`
Clears the session cookie.

### Single sign-on

See [workspace setup](workspaces#single-sign-on-with-microsoft-entra-id). The sign-in page discovers linked providers with `GET /api/auth/sso?email=…`. An optional `inviteToken` restricts choices to the invited workspace. A signed-in member can list available connections and their own link status with `GET /api/auth/sso/mine`.

Owners manage connections at `/api/quality/admin/sso` (GET and POST) and `/api/quality/admin/sso/:id` (PATCH and DELETE). Secret values are write-only. Each response includes the provider-specific `callbackUrl`. The browser starts a test at `/api/auth/sso/:id/test` and links an existing account at `/api/auth/sso/:id/link`. Tests require the owner's cookie session. Enabling a tested provider uses PATCH with `{"enabled":true}`.

### `GET /api/auth/me`
Returns the current user and `activeWorkspace` with the base role and current `permissions` list. Requires a user session.

### `GET /api/auth/whoami`
Returns `{user, workspace: {id, name, slug, role, permissions}, scopes}`. A key needs both the route scope and its creator’s workspace permissions.

### `PATCH /api/auth/me`
Update profile (`name`, `email`, `image`, or boolean `compactMode`). The account view preference also appears on GET and applies across workspaces without changing permissions.

### `GET /api/auth/api-keys`
Owner only. List API keys without secrets. With a key, this requires the `admin` scope. Creating or revoking keys requires an owner session.

### `POST /api/auth/api-keys`
```json
{ "name": "ci-staging", "scopes": ["read", "run"] }
```
The API returns the secret **once**. Choose the scopes the caller needs from `read`, `write`, `run` and `admin`. Omitting `scopes` grants all scopes (`*`). Invalid or empty scope lists are rejected.

### `DELETE /api/auth/api-keys/:id`
Revoke a key.

---

## Workspaces

### `GET /api/workspaces`
Workspaces you belong to. An API key only sees its own workspace. Creating or switching workspaces and accepting invitations require a user session.

### `POST /api/workspaces`
```json
{ "name": "New workspace" }
```

### `PATCH /api/workspaces/:id`
Owner only. Rename.

### `POST /api/workspaces/switch`
```json
{ "workspaceId": "..." }
```
Re-mints JWT pinned to the new workspace.

### `GET /api/workspaces/:id/members`
Returns the member list. Owners see `permissionOverrides` and the resulting `permissions` on every row. Other members see those fields on their own row.

### `PATCH /api/workspaces/:id/members/:memberId`
Only an owner of the active workspace can edit a non-owner membership. Use the membership ID from the list. API keys also need `admin` scope.

```json
{ "role": "viewer", "permissionOverrides": { "runs:execute": true, "runs:review": true } }
```

Send one or both fields. A supplied `permissionOverrides` object replaces all prior overrides. Each [configurable key](workspaces#custom-permissions) accepts `true` to grant or `false` to deny. Omitted keys inherit the role default. Send `{"permissionOverrides":{}}` to reset. Changing the role without supplying overrides clears them. Repeating the same role preserves them.

Returns the membership ID, user ID, join date, role, overrides and permissions. Invalid fields or owner edits return `400`. Unauthorized changes return `403` and missing or out-of-workspace memberships return `404`.

### `DELETE /api/workspaces/:id/members/:memberId`
Owner only.

### `GET /api/workspaces/:id/invitations`
Owner only. Lists unaccepted invitations, including expired ones. Tokens are omitted. Use the invitation's `id` for the individual actions below.

### `POST /api/workspaces/:id/invitations`
Owner only. Returns a single-use token for `/invite/<token>`. Share the link privately. No email is sent. The role defaults to `editor`.
```json
{ "email": "teammate@example.com", "role": "viewer" }
```

### `POST /api/workspaces/:id/invitations/bulk`

The active workspace owner can [invite up to 100 people](workspaces#inviting-multiple-people) with a cookie session. Send `{"emails":["a@example.org","b@example.org"],"role":"viewer","preview":true}` to review. Use `preview:false` to issue single-use links for eligible addresses. The role applies to the batch and defaults to viewer. Each returned row identifies its email and status. Only created rows have an `invitation.token`. No email is sent. Share each link privately.

### `GET /api/workspaces/:id/invitations/:invitationId/link`
Returns the pending invitation and its current `token` for `/invite/<token>`. Viewing leaves the URL and expiration unchanged. An expired link returns `410`.

### `POST /api/workspaces/:id/invitations/:invitationId/regenerate`
Send no request body. Replaces the token for a pending invitation, even if the previous link expired. The old link stops working immediately. The invitation ID, recipient and role stay the same. The replacement expires in 14 days. No email is sent.

Both link actions require the active workspace owner's user session. An API key cannot authorize either action. A successful response returns `200` with `id`, `email`, `role`, `createdAt`, `expiresAt` and `token`. The server sets `Cache-Control: private, no-store` and records the action in the audit log without the token. Keep the token private.

Missing, revoked and accepted invitations return `404`. If the recipient already belongs to the workspace, the server returns `409`.

### `DELETE /api/workspaces/:id/invitations/:invitationId`
Owner only.

### `GET /api/workspaces/invitations/:token`
Public. Preview an invitation (workspace name, inviter, email).

### `POST /api/workspaces/invitations/:token/accept`
Auth required. Email of the authenticated user must match the invitation.

### Workspace ownership

These routes require a browser session. Send JSON for all POSTs. Successful mutations return `{ "ok": true }`. Use the active workspace for normal transfers. The recipient ID is the admin’s user ID.

| Method and path | Use |
| --- | --- |
| `GET /api/workspaces/:id/ownership` | Owner or admin. Returns the authentication method, key count, SSO policy and any unexpired request for this user. |
| `POST /api/workspaces/:id/ownership` | The owner sends `recipientId`, `confirmation` (the exact slug) and `password`. One request can be pending for 24 hours. |
| `POST /api/workspaces/:id/ownership/:transferId/accept` | The selected admin sends `confirmation` and `password`. |
| `POST /api/workspaces/:id/ownership/:transferId/decline` | The selected admin sends `{}` to decline. |
| `POST /api/workspaces/:id/ownership/:transferId/cancel` | The owner sends `{}` to cancel. |
| `GET /api/admin/workspaces?q=&page=1` | Super admins can search names and slugs. Each page lists up to 20 workspaces with owners and eligible admins. |
| `POST /api/admin/workspaces/:id/recover-owner` | Super admin only. Send `ownerId`, `recipientId`, `confirmation`, `reason` (10–500 characters) and a local `password`. Takes effect immediately. |

For normal transfers, omit the password when `auth` is `recent-sso`. If it is `sign-in-with-sso`, sign in again through this workspace’s provider first. Recovery always requires a local password. A stale transfer, changed owner or ineligible recipient cannot complete the handoff. See [Transfer ownership](workspaces#transfer-ownership) before replacing integration keys.

---

## Projects

Projects organize related items inside one workspace. Everyone with workspace access can see the projects. Use a separate workspace when teams need access isolation.

| Method and path | Behavior |
| --- | --- |
| `GET /api/projects` | List projects with counts and an `unassigned` summary. |
| `POST /api/projects` | Supply a unique name and optional description. Names ignore case and surrounding spaces. |
| `PATCH /api/projects/:id` | Change a name or description. |
| `DELETE /api/projects/:id` | Unassign the items and keep their history. |
| `POST /api/projects/move` | Supply a nullable `projectId` and up to 500 IDs across `flowIds`, `suiteIds`, `testCaseIds`, `releaseIds` and `requirementIds`. Optional `includeSuiteTests` and `includeLinkedCases` follow eligible links. Review the moved and skipped counts. |

Use the `projectId` query parameter to filter tests, suites, cases, runs, release plans and requirements. Omit the filter for all projects or pass `none` for unassigned items. Report uploads accept a project by ID or name. See [JUnit reporting](junit-reporting) for matching rules.

## Flows

### `GET /api/flows`
Lists flow summaries in the active workspace. Add `?view=library` for the test type, external test key, suite memberships and up to ten recent runs per flow, newest first.

### `GET /api/flows/:id/preview`
Returns step labels for the selected test. Supply `?runId=<id>` to include the first failed step and the available step outcomes and HTTP status codes from that execution. Results must belong to the same test and workspace. Steps changed since the saved execution snapshot have no outcome attached.

### `POST /api/flows`
```json
{ "name": "Login flow", "steps": [/* FlowStep[] */] }
```

### `GET /api/flows/:id`

### `PATCH /api/flows/:id`
Update name, steps, or both.

### `DELETE /api/flows/:id`

### `POST /api/flows/:id/run`
```json
{
  "environmentId": "env_...",      // optional
  "targetUrl": "https://...",      // alternative to environmentId
  "browser": "chromium",
  "locationId": "loc_..."          // optional, for private runs
}
```

---

## Suites

### `GET /api/suites`, `POST /api/suites`, `PATCH /api/suites/:id`, `DELETE /api/suites/:id`

### `POST /api/suites/:id/flows`
```json
{ "flowId": "flow_..." }
```

### `DELETE /api/suites/:id/flows/:suiteFlowId`

### `POST /api/suites/:id/run`
Browser dispatch uses the same environment/URL fields as a flow run. Device Lab matrices use `executionConfig.mobileDeviceIds` (an array), rather than the single-flow `mobileDeviceId`. See the mobile matrix example below.

### `GET /api/suites/:id/schedules`, `POST /api/suites/:id/schedules`
Creating or updating a schedule requires `schedules:manage` and `runs:execute`. Removal requires `schedules:manage`. Schedule lists omit webhook URLs unless the caller has `schedules:manage`. API keys also need `write` in addition to `read` to see these URLs.

Example schedule request
```json
{
  "name": "Hourly smoke",
  "intervalMinutes": 60,
  "environmentId": "env_...",
  "browser": "chromium",
  "active": true,
  "webhookUrl": "https://hooks.example.com/..."
}
```

Schedules inherit the saved suite execution matrix. Native Device Lab matrices, and profiles with saved environment IDs, can omit an ad-hoc URL when creating a schedule. Use `active:false` to save without activating execution.

### `PATCH /api/suites/:id/schedules/:scheduleId`, `DELETE .../:scheduleId`

### `GET /api/schedules`
List every schedule across the workspace.

---

## Runs

### `GET /api/runs?flowId=&suiteId=&status=&triggerSource=&executionMode=&search=&limit=`
Returns an array of recent runs. Search matches the target URL or flow name.

### `GET /api/runs/history`
Returns a page of 25 runs plus the overview for the same workspace. Filter by `days` (7 by default, 30, 90 or `all`), `flowId`, `suiteId`, `triggerSource`, `executionMode` and `search`. Search also matches partial run IDs. Encode a leading `#` as `%23`. Calendar days use UTC. Sort by `createdAt` (default) or `duration` with `direction=asc` or `desc` (default). Missing durations sort last. Pages start at 1.

The `status` filter affects `rows`, `total` and `page` only. The response also includes `pageSize`, `today`, `counts` by status, `recent` (up to 11 runs), `avgDuration` in milliseconds and daily `buckets`. Missing averages are null. The all-time response omits daily aggregation and returns an empty `buckets` array.

### `GET /api/runs/:id/context`
Returns the selected run and up to three earlier and three later attempts of the same flow, newest first. Responds with 404 when the run is unavailable in the active workspace.

### `GET /api/runs/analytics?days=N`
Daily aggregates: `{date, passed, failed, error, avgDuration}`.

### `GET /api/runs/:id`
Full detail with step results. Device Lab runs include `mobileDeviceId`, `appBuildId`, and immutable `mobileTarget` plus redacted `mobileResult` as JSON-encoded strings. The target contains device identity, platform version, mode, app checksum/reference, provider endpoint options, and the device cohort; it contains no provider credentials. `mobileResult.cleanupRequired` indicates uncertain session cleanup. Device/session ownership tokens are omitted from all public run responses. Run lists omit the larger target/result payloads.

### `POST /api/runs/:id/analyze`
Request AI failure analysis. Idempotent - repeated calls return the cached analysis.

### `POST /api/runs/:id/share`
Generate a public share link. Creating, listing and revoking links require `runs:share`. API keys also need `write` for all three actions.

### `GET /api/runs/:id/share`
List active share links for a run.

### `DELETE /api/runs/:id/share/:linkId`
Revoke a share link.

### `GET /api/public/runs/:token`
Public. Read-only run view (no auth).

---

## Healing

### `GET /api/healing`
List heal suggestions in the workspace.

### `PATCH /api/healing/:id`
```json
{ "action": "approve" | "reject" }
```

---

## Workspace AI settings

Use a signed-in session for these routes. See [AI providers](integrations#workspace-ai-providers). `GET /api/ai/status` exposes the effective provider and model. Settings routes also require **Manage integrations**.

- `GET /api/ai/settings` lists the source, workspace ID and saved providers without keys.
- `PUT /api/ai/settings` saves and activates a connection. Include `workspaceId`, `provider`, `model`, `apiKey` and boolean `automatic` (defaults to false). A saved provider can reuse its own key when omitted. Send only `workspaceId` and `provider` set to `disabled` or `server` to switch off AI or restore server defaults.
- `POST /api/ai/settings/test` takes the same connection fields and checks a sample structured request without saving changes.
- `DELETE /api/ai/settings` accepts `workspaceId` and `provider`. Removing the active connection disables AI.

## Test cases

### Import and export test files

`GET /api/test-cases/io/sources` lists source IDs, extensions and availability. [Framework files](test-case-import#import-test-files) use `playwright`, `playwright-ts`, `pytest`, `xunit-csharp`, `nunit`, `mstest`, `cypress`, `junit` or `xunit` (XML).

Send a preview to `POST /api/test-cases/io/import` with the Edit test cases permission.

```json
{
  "sourceType": "pytest",
  "preview": true,
  "files": [{ "path": "test_store.py", "content": "def test_cart():\n    assert 1 + 1 == 2\n" }]
}
```

The response includes `revision`, `warnings` and `cases`. Resend the same files and format with `preview: false`, the returned `revision` and selected IDs in `caseIds`. Set `includeSuites: true` to preserve suite membership with the Edit suites permission. Set `replaceMatching: true` only to replace selected, unprotected matches. HTTP 409 requires a fresh preview. Omitting both selection and replacement imports all new cases and skips matches. Files must be UTF-8, up to 50 files and 4 MiB combined.

`GET /api/test-cases/io/export?format=pytest` downloads skipped templates. Use the same framework IDs, `json` (default) or `csv`. Optional comma-separated `ids` and `suiteId` filters intersect within the active workspace.

### `GET /api/test-cases?status=&priority=&tag=&search=&limit=`

### `POST /api/test-cases`
```json
{
  "title": "...",
  "description": "...",
  "status": "active",
  "priority": "high",
  "tags": ["smoke", "critical"],
  "flowId": "flow_..."
}
```

### `POST /api/test-cases/from-flow/:flowId`

### `GET /api/test-cases/coverage`
`{total, passing, failing, untested}` for active cases.

### `GET /api/test-cases/:id`, `PATCH /api/test-cases/:id`, `DELETE /api/test-cases/:id`

The detail response includes ordered steps. Optional, read-only `qaseDepth` is 0 for a Qase root, 1–20 for descendants, and null or absent when unknown. [Grouped view](test-case-import#review-grouped-steps) can infer groups locally for older cases. Only confirmed nesting is stored. Deleting a parent promotes its descendants one level.

### `POST /api/test-cases/:id/manual-preview`

Requires `cases:write` and `write` scope. For a verified Qase case, send `{"workspaceId":"workspace_example","provider":"anthropic"}`. The optional `provider` checks that the active provider still matches the one you reviewed (`anthropic`, `openai`, `openrouter` or `deepseek`). The request cannot switch providers.

The server uses the locally saved title, instructions and expected results. Check for sensitive text before submitting. TestImprint omits appended Qase data fields and masks common sensitive values before sending text to the configured provider. The response contains `steps` (1–50 objects with `instruction` and nullable `expectedResult`) and `warnings`. Verify suggestions against the source. Previewing runs no tests and saves no changes.

HTTP 409 indicates a workspace or provider mismatch or a missing verified link. HTTP 413 indicates more than 1,000 source steps or 24 KiB of text. HTTP 422 means no usable instructions remain. HTTP 502 or 503 indicates a failed preview or unavailable provider.

To [save a separate draft](test-case-import#draft-manual-steps-with-ai), send the active `workspaceId`, a reviewed `title`, `"status":"draft"` and ordered `steps` to `POST /api/test-cases`. If the save is unconfirmed, check for the draft before retrying.

### `POST /api/test-cases/:id/results`
```json
{ "status": "passed" | "failed", "notes": "..." }
```

### `POST /api/test-cases/:id/steps`, `PATCH .../steps/:stepId`, `DELETE .../steps/:stepId`

## Case and suite sync

[Sync](test-case-import#sync-cases-and-suites) compares definitions in the active workspace with one source at a time. The membership lookup requires `read` scope. Updating suite membership or parentage requires `suites:write`. Preview, apply and ZIP download require both `cases:write` and `suites:write`. All these operations require `write` API key scope.

### Preview a comparison

Send the source to `POST /api/sync/preview`. Choose one input form.

| Source | Request body |
|---|---|
| Enabled Qase connection | `{"source":"qase","code":"SHOP"}` |
| Local comparison | `{"source":"junit","project":"Storefront","files":[{"path":"cart.xml","content":"<testsuite name='Cart'><testcase name='Pay'/></testsuite>"}]}` |
| New file export | `{"source":"playwright","project":"Storefront","files":[]}` |

Local formats are `playwright`, `cypress`, `junit` and `xunit`. Reuse the same format and project name (1–80 characters, case-insensitive) for subsequent comparisons. Upload the current UTF-8 contents with distinct relative paths up to 240 characters. The limit is 50 files totaling 4 MiB. An empty or omitted `files` list starts a fresh export. Sync supports up to 1,000 cases and suites combined per side and 12 levels of suites.

The preview returns `revision`, `warnings` and `rows`. Each row has an opaque `key`, a `kind` of `case` or `suite`, a `state`, changed field names in `changes`, and the `local` (workspace) and `remote` (Qase or files) definitions. An absent side is `null`. Use `dependsOn` to show required parent suites. Check `reason`, `pullBlocked` and `pushBlocked` before offering a direction.

### Apply selected changes

Send the **same source input**, the returned 64-character `revision` and 1–1,000 `actions` to `POST /api/sync/apply`. Copy each selected row's `key` and choose one direction, for example `{"key":"remote:case:7","direction":"pull"}`. A pull writes to TestImprint. A push writes to Qase or produces updated files. Required parent suites are included automatically.

Choose a direction explicitly for each `conflict` or omit it. Leave `same`, `missing` and `blocked` rows out. Deletions never propagate. HTTP 409 for a stale comparison requires a fresh preview.

Inspect `pulled`, `pushed`, `files`, `errors` and `warnings` even on HTTP 200. Qase allows up to 50 writes per sync, including required parents. A failed write stops later writes and keeps successful changes. A pending or unknown delivery blocks resubmission. Check the Qase project before proceeding.

For local files, retain the returned versions and their embedded IDs. To download a ZIP, send the returned `files` array as the only property of a JSON object to `POST /api/sync/download`. It returns `application/zip` as `testimprint-sync.zip`. The server cannot replace the files on the caller's disk.

### Manage suite membership

| Endpoint | Behavior |
|---|---|
| `GET /api/sync/members` | Returns `suites` with `id`, `name`, `parentId` and `cases` with `id`, `title`, `suiteId`. Unassigned items have a null parent or suite ID. |
| `PUT /api/sync/suites/:id/members` | Replace direct membership with `{"caseIds":["case_b"],"previousCaseIds":["case_a"]}`. Each list accepts up to 1,000 distinct local IDs. Include the optional previous set to detect concurrent edits. An empty `caseIds` unassigns all cases. Remove a case from its current suite before assigning it elsewhere. |
| `PUT /api/sync/suites/:id/parent` | Send `{"parentId":"suite_a"}` to nest a suite or `{"parentId":null}` for the top level. Circular parent relationships are rejected. |

Both updates return `{"ok":true}`. Manual membership and hierarchy do not change which flows a suite executes.

---

## Environments

Editing environments and variables requires `environments:manage`. Only owners can reveal secret values, and API keys also need `admin` to do so.

### `GET /api/environments`, `POST /api/environments`
```json
{ "name": "staging", "label": "Staging", "baseUrl": "https://...", "isDefault": true }
```

### `PATCH /api/environments/:id`, `DELETE /api/environments/:id`

### `GET /api/environments/:id/variables`
Secret values are returned as `null` with `preview: "••••••••"`.

### `POST /api/environments/:id/variables`
```json
{ "key": "TEST_USER_EMAIL", "value": "...", "isSecret": false }
```

### `PATCH /api/environments/:id/variables/:varId`, `DELETE .../variables/:varId`

### `POST /api/environments/:id/variables/:varId/reveal`
Owner only. Returns plaintext value.

---

## Integrations

Viewing or managing webhook integrations and their deliveries requires `integrations:manage`. API keys also need `admin`. All members can view the event catalog with read access.

### `GET /api/integrations`, `POST /api/integrations`
```json
{
  "name": "Eng Slack",
  "type": "slack",
  "url": "https://hooks.slack.com/...",
  "events": ["run.failed", "heal.suggested"]
}
```
Create returns the integration **secret once** for HMAC verification.

### `PATCH /api/integrations/:id`, `DELETE /api/integrations/:id`

### `POST /api/integrations/:id/test`
Send a synthetic `run.completed` payload.

### `GET /api/integrations/:id/deliveries?limit=N`

### `GET /api/integrations/events`
Returns the available event names.

### Qase

Each workspace can have one [Qase connection](test-case-import#qase-import). Supply the 2–10 letter project code, such as `SHOP`. The server normalizes it to uppercase. Pass the Qase token only when saving the connection. The API never returns it.

| Endpoint | API key scope | Request and response |
|---|---|---|
| `GET /api/qase/connection` | `read` | Returns `connection` with `code`, `title`, `enabled`, `updatedAt`, or `null` if disconnected. |
| `POST /api/qase/connection` | `admin` | Send `{code, token}` to verify, save and enable the project. The token accepts 1–2048 printable ASCII characters without spaces. |
| `POST /api/qase/verify` | `admin` | Checks the saved token against the project without changing the enabled state. |
| `PATCH /api/qase/connection` | `admin` | Send `{"enabled":false}` to pause or `{"enabled":true}` to verify and resume. |
| `DELETE /api/qase/connection` | `admin` | Removes the stored connection and token. Returns `{"connection":null}`. |
| `GET /api/qase/cases?code=SHOP&offset=0&limit=100&search=cart` | `write` | Optional `limit` is 1–100 (default 20), `offset` is 0–100000 and `search` accepts up to 200 characters. Returns `total`, `offset`, `limit` and `cases` with each case's ID, title, priority, step count and `existing` flag. |
| `POST /api/qase/import` | `write` | Send `{"code":"SHOP","caseIds":[7,9]}` for 1–20 distinct Qase case numbers or [import by page](#import-qase-cases-by-page) for up to 100 per request. Existing cases are skipped unless `replaceMatching` is true. |
| `POST /api/qase/cases/:testCaseId/restore-nesting` | `write` | Use the local case ID. No body required. Reads the linked case from the enabled Qase project once. Returns `steps` with `id`, `position`, `instruction`, `expectedResult` and `qaseDepth`. |
| `GET /api/qase/cases/:testCaseId/publications` | `read` | Returns `connected` and stored `publications` with `resultId`, `runId` and `status` (`sent`, `pending`, or `unknown`). |
| `POST /api/qase/publish` | `write` | Send `{"code":"SHOP","testCaseId":"tc_example","resultId":"result_example","runId":21}`. Returns `{"status":"sent","duplicate":false}`. Repeat submissions of a confirmed result to the same run return `duplicate:true` without sending again. |

Managing and verifying connections requires `integrations:manage`. Browsing remote cases, importing and restoring nesting require `cases:write`. Publishing requires `runs:review`. The remaining reads use local workspace data. A scoped API key must also have the scope listed above.

Restoring nesting changes only the depth of each step. It preserves IDs, text, positions and definition history. An invalid link, a disabled or changed connection, or a difference in instructions, expected results or order returns HTTP 409 without updating steps.

Use **local** TestImprint case and result IDs with a **Qase** run ID. Qase case numbers and run IDs must be integers from 1 to 2147483647. Publishing requires a passed or failed result on a case with a verified link to the enabled Qase project. TestImprint derives the outcome from the saved result and sends only the remote case number and status. For an unconfirmed submission, check publication history and the destination run before taking further action. A `pending` or `unknown` record blocks another submission with HTTP 409. For two-way definition changes, use [case and suite sync](#case-and-suite-sync).

#### Import Qase cases by page

Pass the active `workspaceId` and the connection's exact `updatedAt` timestamp as `connectionUpdatedAt`. Both are optional query parameters when listing cases and required in a page import. For each page, send its original `offset`, `limit` and any `search` with the distinct IDs selected from that page to `POST /api/qase/import`.

```json
{
  "workspaceId": "workspace_example",
  "connectionUpdatedAt": "2026-10-01T12:00:00.000Z",
  "code": "SHOP",
  "page": { "offset": 0, "limit": 100, "search": "cart" },
  "caseIds": [7, 9],
  "replaceMatching": false
}
```

TestImprint reloads the page before writing. HTTP 409 means the workspace or connection changed, or the selected cases no longer match that page. Refresh and review the selection. Even on HTTP 200, inspect `total`, `created`, `replaced`, `skipped` and `errors`. Each error's zero-based `index` points into `caseIds`. The skipped count includes errors and unattempted cases. If `stopped` is true, pause further batches and check the errors. Successful writes stay saved.

### ClickUp

Use the [defect tracking endpoints](defects#api) with `provider` set to `clickup`. Send a connection name, a personal API token and `config` to `POST /api/defects/connections`. The config takes a positive numeric string `listId` of up to 20 digits and an optional `reopenStatus` of up to 100 characters.

| Endpoint | Action |
|---|---|
| `POST /api/defects/connections/:id/verify` | Check List access and any configured reopen status. |
| `POST /api/defects/clusters/:id/issues` | Pass `{connectionId, includeEvidenceLinks: false}` to create or reuse the linked ClickUp task. |
| `POST /api/defects/links/:id/refresh` | Refresh task status or look up an unconfirmed creation by its marker. |
| `POST /api/defects/links/:id/reopen` | Move a closed task to the configured open status for an active failure. |

---

## Workspace add-ons

Recorder add-ons supply selector preferences and review rules as JSON. Changes apply to new Cloud Recorder sessions and newly opened browser tests. Each workspace can install up to **20** add-ons and enable **one configuration per capability**. Request bodies are limited to **16 KiB** (16,384 bytes).

All members can list add-ons. Members with `addons:manage` can install, update, enable, roll back, or remove them. API keys also need `read` for listing or `admin` for changes. Legacy keys with `*` cover both scopes. Changes are audited.

### `GET /api/addons`

Returns `200` with `{"addons": []}` for an empty workspace. Each installed add-on includes its `manifest`, an `enabled` boolean, `previousVersion` (a string or `null`), and an ISO 8601 `updatedAt` timestamp. Results are sorted by manifest ID.

### `POST /api/addons`

Send the manifest directly. The server rejects unknown fields and unsupported capabilities.

```json
{
  "formatVersion": 1,
  "id": "qa-team.selector-advisor",
  "version": "1.0.0",
  "name": "Selector Advisor",
  "capabilities": ["recorder.suggestSelector"],
  "recorder": {
    "preferredAttributes": ["data-qa", "data-cy", "data-testid"],
    "warnOnPositionalSelectors": true,
    "warnOnMultipleMatches": true
  }
}
```

Use 1–8 unique, supported test attributes in preference order. See `AddonRecorderRules` in the [OpenAPI specification](/api/openapi.yaml) for the full list. A new ID returns `201`. A changed manifest with the same ID returns `200` and retains the preceding revision. Both return the installed add-on **disabled**. An identical manifest or a 21st installation returns `409`.

Each definition declares a single capability and its matching settings object. Keep the same metadata fields as the example above. Give each add-on a distinct ID.

| Capability | Required settings | Constraints |
| --- | --- | --- |
| `recorder.suggestSelector` | `recorder` | Use the example above. |
| `recorder.repeatClicks` | `"repeatClicks": {"windowMs": 1000}` | Integer from 100 to 5,000. |
| `recorder.navigationWatch` | `"navigationWatch": {"warnOnHttp": true, "warnOnHostChange": true}` | At least one warning must be on. |
| `recorder.assertionCoach` | `"assertionCoach": {"checkAfterLastAction": true}` | Set to false to accept a browser assertion anywhere in the step list. |

### `PATCH /api/addons/:id`

Use the manifest ID in the path. Send exactly one of `{"enabled":true}`, `{"enabled":false}`, or `{"rollback":true}`. Rollback swaps the current and previous revisions and disables the restored add-on. Success returns `200` with the installed add-on. A missing previous revision or a conflict with another enabled add-on of the same capability returns `409`.

### `DELETE /api/addons/:id`

Removes both revisions from the active workspace and returns `200` with `{"ok":true}`. An unknown ID on PATCH or DELETE returns `404`. Invalid JSON or configuration returns `400`, and oversized requests return `413`. Errors include an `error` string.

---

## Imports

### `POST /api/import`
Report imports require `runs:execute` and `flows:write` because they can create external flows. Reports that specify a suite also require `suites:write`. API keys need `run`. See [Imports](imports) for the payload shape.

---

## Private locations

### `GET /api/locations`, `POST /api/locations` (returns enrollment token once), `PATCH /api/locations/:id`

### `POST /api/locations/:id/rotate-enrollment-token`

Connector endpoints (used by the agent, not the dashboard):

- `POST /api/connectors/enroll`
- `POST /api/connectors/heartbeat`
- `POST /api/connectors/jobs/claim`
- `POST /api/connectors/jobs/:runId/complete`

## Device Lab

Device Lab uses real devices, emulators, simulators, and cloud Appium providers. Browser viewport emulation remains available through `/api/device-profiles`. See [Device Lab](device-lab) for driver setup and recovery instructions.

Device, provider and build management requires `integrations:manage` and `admin` scope. Reservations and dispatch require `runs:execute` and `run` scope. Members can read inventory and history (`read` scope). Responses never include provider credentials, encrypted credential blobs, app storage paths, or device/session lease tokens.

| Endpoint | Request / response |
| --- | --- |
| `GET /api/device-lab/devices` | `{devices:[...]}` with `available`, `busy`, or `offline` status |
| `POST /api/device-lab/devices` | Register `{name,platform,kind,driver,capabilities,privateLocationId?,providerId?,udid?,platformVersion?,browserName?,enabled?}` → `{device}` |
| `PATCH /api/device-lab/devices/:id` | Partial device input → `{device}`; leased devices cannot be edited |
| `DELETE /api/device-lab/devices/:id` | `204`; blocked while leased or referenced by pending/running work |
| `GET /api/device-lab/providers` | `{providers:[...]}` with public `config`, `enabled`, and `hasCredentials` |
| `POST /api/device-lab/providers` | `{name,provider,config,privateLocationId?,credentials?,enabled?}` → `{provider}` |
| `PATCH /api/device-lab/providers/:id` | Partial input → `{provider}`; provider type/location are immutable |
| `DELETE /api/device-lab/providers/:id` | `204`; remove referring device registrations first |
| `POST /api/device-lab/providers/:id/verify` | `{ok,verified,message,devices?}`; cloud verification is a read-only catalog request and enables the provider; Appium returns `verified:false` because its connector checks reachability |
| `GET /api/device-lab/apps` | `{apps:[...]}`; includes checksum and safe source metadata |
| `POST /api/device-lab/apps` | JSON remote/preinstalled registration or multipart upload → `{app}` |
| `DELETE /api/device-lab/apps/:id` | `204`; builds referenced by run history must be retained |
| `GET /api/device-lab/sessions` | `{sessions:[...]}`; latest 200 run/reservation session records |
| `POST /api/device-lab/sessions` | `{deviceId,durationMinutes?}` → `{session}`; exclusive reservation, 1–60 minutes, default 15 |
| `DELETE /api/device-lab/sessions/:id` | `204`; reservation owner/admin only; active run sessions are released by workers |

A device has `platform: "android" | "ios"`, `kind: "physical" | "emulator" | "simulator" | "cloud"`, and `driver: "playwright-android" | "appium"`. Capabilities are `{web:boolean,native:boolean,browsers:["Chrome" | "Safari"]}`. Local devices need a location and UDID and remain offline until connector inventory reports them. Playwright Android supports Android web only. Cloud targets require a verified cloud Appium provider; available denotes a configured target, with actual capacity allocated at session creation.

Providers are `appium`, `browserstack`, or `saucelabs`. Appium config requires `{serverUrl}` and a private location. Cloud endpoints are allowlisted; Sauce config may select `region: "us-west-1" | "eu-central-1"`. `projectName` and `buildName` are optional. Dedicated credentials are `{username,accessKey}` and are encrypted server-side. Saving changed cloud config/credentials disables that provider until verification succeeds again.

For an app file, send multipart fields `name`, `platform`, `file`, and optional `appPackage`/`bundleId`. The maximum file size is **200MB (209715200 bytes)**; the app upload request limit is 256MB. Android requires ZIP-based APK bytes; physical/cloud iOS requires IPA; iOS simulators require a simulator ZIP. Do not send `remoteRef` with a file. JSON registration supports `{name,platform,remoteRef}` with a BrowserStack `bs://...` or Sauce `storage:...` reference, or a platform-matching preinstalled `appPackage`/`bundleId` for private devices. Arbitrary download URLs are rejected. Uploading locally does not contact cloud services; an explicitly dispatched cloud native run uploads its selected local build when needed.

### Mobile flow dispatch and steps

Single-flow mobile dispatch uses the registered device's location/provider automatically. Native runs can omit a browser URL/environment; mobile web runs still need an environment or target URL.

```json
{
  "mobileDeviceId": "device-id",
  "mobileMode": "native",
  "appBuildId": "build-id",
  "mobileOptions": { "orientation": "PORTRAIT", "noReset": false }
}
```

`mobileOptions` also accepts `autoGrantPermissions` and `autoAcceptAlerts`. Native mode requires a registered app build and only mobile/API steps. Mobile web mode runs browser steps on the device; iOS uses Safari/WebKit and Android uses Chrome/Chromium. Appium targets cannot provide Playwright network mocks, WCAG scans, or page performance measurements; use Playwright Android mobile web for those requirements. The device target, provider endpoint/options, app provenance, expanded steps, and environment secrets are frozen when queued. Ownership is acquired later, so queued work cannot share a busy device.

A native action uses `action:"mobile"` and a `mobile` block alongside the usual FlowStep fields:

```json
{
  "id": "sign-in",
  "action": "mobile",
  "selector": "",
  "tag_name": "",
  "timestamp": 0,
  "url": "",
  "source": "mobile",
  "mobile": {
    "command": "tap",
    "selector": { "using": "accessibility id", "value": "Sign in" }
  }
}
```

Supported commands are `tap`, `doubleTap`, `longPress`, `type`, `clear`, `swipe`, `wait`, `assert`, `capture`, `back`, `home`, `hideKeyboard`, `rotate`, `launchApp`, `terminateApp`, `switchContext`, `acceptAlert`, and `dismissAlert`. Selectors support accessibility ID, resource ID, XPath, CSS, Android UIAutomator, and iOS predicate/class chain strategies. `type`, `clear`, `assert`, and `capture` require a selector; tap gestures can instead use `from:{x,y}`. A swipe needs a direction or `from`/`to` coordinates. Coordinates range from 0–10000, timeouts from 100–60000ms, and gesture durations from 100–10000ms. Assertions specify `{kind:"exists"|"visible"|"text"|"value",operator?:"equals"|"contains",expected?}`. Captures require `captureName`; rotation requires `orientation`; context switching requires `context`. Mark secret inputs with `secret:true` to protect their evidence.

### Mobile suite matrices

`GET /api/quality/suites/:id/execution` reads a suite profile and `PUT` replaces it. The profile and suite run `executionConfig` accept `mobileDeviceIds`, `mobileMode`, `appBuildId`, and `mobileOptions`. Mobile targets replace the browser/emulated-device axis; environment and dataset axes still multiply the matrix. Do not combine mobile IDs with `deviceProfileIds`. Native builds must match every selected target's platform. The total remains capped by `maxRuns` (maximum 250).

```json
{
  "executionConfig": {
    "browsers": [],
    "mobileDeviceIds": ["android-device-id"],
    "mobileMode": "native",
    "appBuildId": "android-build-id",
    "mobileOptions": { "orientation": "PORTRAIT" },
    "maxRuns": 50
  }
}
```

### Mobile connector protocol

These endpoints require the enrolled private connector bearer token and are scoped to its workspace/location. Enable mobile discovery/claim with `TESTIMPRINT_MOBILE_ENABLED=1`. `POST /api/connectors/jobs/claim` accepts `{mobile:true}`; browser-only agents omit it. A mobile job adds `mobileTarget` (an object), `mobileConnection` (trusted connector transport credentials), and `claimToken`. Never log or persist connection credentials as evidence.

- `POST /api/connectors/mobile/inventory`: `{devices:[{udid,name,platform,platformVersion,kind,driver,capabilities}]}` → `{devices:[...]}`. At most 200 booted devices. Missing hardware goes offline; reports cannot move another location's UDID, change an in-use identity, or re-enable a disabled device.
- `POST /api/connectors/mobile/heartbeat`: `{runId,claimToken}` → `{ok,expiresAt}`. Renew every 15 seconds; the lease lasts 60 seconds.
- `POST /api/connectors/mobile/jobs/:runId/evidence`: `{claimToken,stepIndex?,stepId?,category,mimeType,fileName,data,encoding,redacted?}` → `{artifact:{id,category,mimeType,byteSize,checksum,downloadPath,screenshotPath?}}`. Media categories are `screenshot`, `video`, `device-log`, and `page-source`, with **8MB per decoded artifact and 40MB cumulatively per run**; structured `dom-snapshot` and `execution-events` categories use the separate Run Inspector limits below. The shared limit counts these four categories across ownership generations, excludes generated visual diffs, and is enforced atomically across concurrent uploads. Limit rejections return `413` and leave no artifact row or stored bytes. Binary bytes use `encoding:"base64"`; textual evidence can use UTF-8 and must set `redacted:true`. The connector redacts first, then the server masks frozen environment secrets. MIME/category and step indexes/IDs are validated against the frozen definition. Downloads require authenticated run artifact access.
- `GET /api/connectors/mobile/jobs/:runId/app`: send `X-Mobile-Claim-Token` and connector bearer authentication. Returns only that run's selected local binary, `Cache-Control:no-store`, and `X-Content-SHA256`; validate against the frozen app checksum. Do not forward connector credentials to external URLs. The legacy `claimToken` query parameter remains accepted but the header keeps ownership tokens out of URLs.
- `POST /api/connectors/jobs/:runId/complete`: mobile results additionally require `claimToken` and may include `mobileResult`, `metrics`, and `accessibility`. Step identity/action must match the frozen plan; passing requires all steps to pass. `mobileResult` must be an object whose serialized UTF-8 JSON is at most 128KB. `actualDevice` accepts at most 64 scalar fields (string/number/boolean/null); `evidenceErrors` and `cleanupErrors` accept at most 100 strings of at most 2000 characters each. `cleanupRequired` must be boolean and `error` is limited to 4000 characters. Additional bounded metadata is preserved. Malformed diagnostics return `400` without finalizing the run. `mobileResult.cleanupRequired:true` disables the device.

A device lease is exclusive across run workers and manual reservations. Expired/stale tokens return `409` and cannot persist evidence/results or release a replacement owner's device. Lost run leases finalize as execution errors and disable the device until an administrator confirms cleanup and re-enables/rescans it. Device actions are never automatically replayed. Manual reservation expiry releases ownership without disabling otherwise healthy hardware.

### Native quality and lifecycle commands

`MobileStepDefinition.command` also supports `measureStartup`, `assertMemory`, `assertNoCrashes`, `setNetwork`, `setPermission`, `backgroundApp`, and `resumeApp`. Startup requires a readiness selector plus `maxDurationMs` (100–120000), with optional `startupMode:"cold"|"warm"`. Memory uses `maxMemoryMb` (greater than zero, at most 32768 MiB). Network profiles are `online`, `offline`, `slow-3g`, `fast-3g`, or `lte`. Permission changes specify `{name,state:"grant"|"deny"|"reset"}`. Background duration is 0–300 seconds.

Results appear in `mobileResult.nativeQuality` as `{schemaVersion:1,startedAt,finishedAt?,checks,capabilities}`. Each check identifies its step, kind, status (`passed`, `failed`, `unsupported`, `error`), timestamps, measurement source, and optional metric/details. Startup can include driver latency; memory is Android total proportional set size in MiB. Unsupported checks fail closed rather than passing. Capabilities vary by platform, driver, and provider. See [Native quality](native-quality).

## Interactive Device Studio and setup diagnostics

Studio requires an Appium target and uses the same exclusive device lease as runs and reservations. Control requires `runs:execute` and `run` scope. Only the session creator, admins and workspace owners can control a session. Other members can inspect safe session state. Saving a flow additionally requires `flows:write` and `write` scope. Client and worker heartbeats must both remain live. Commands are ordered and deduplicated by `requestId`; uncertain commands are never replayed automatically. See [Device Studio](device-studio) and [Device setup](device-setup).

| Endpoint | Request / response |
| --- | --- |
| `GET /api/device-lab/studio/sessions` | Latest 30 `{sessions:[...]}`; list snapshots/step arrays are omitted, `recordedStepCount` remains |
| `POST /api/device-lab/studio/sessions` | `{deviceId,mode,requestId,appBuildId?,targetUrl?,minutes?:15,options?}` → `{session}`; 1–60 minutes |
| `GET /api/device-lab/studio/sessions/:id` | `{session}` with frozen target, phase, safe snapshot/source, recorded steps, `canControl`, pending command count |
| `POST /api/device-lab/studio/sessions/:id/heartbeat` | Renew the controlling user's lease → `{expiresAt}` |
| `POST /api/device-lab/studio/sessions/:id/commands` | `{requestId,type:"snapshot"|"action"|"stop",action?}` → `202 {command:{id,status,sequence}}` |
| `POST /api/device-lab/studio/sessions/:id/save` | `{name}` → `201 {flow:{id,name}}`; wait for outstanding commands first |
| `DELETE /api/device-lab/studio/sessions/:id/recording` | Clear recorded steps; `204` |
| `DELETE /api/device-lab/studio/sessions/:id/recording/:stepId` | Remove one recorded step; `204` |
| `GET /api/device-lab/studio/setup/:locationId` | With `integrations:manage`, read `{location,report,reportedAt?,pending}` |
| `POST /api/device-lab/studio/setup/:locationId` | With `integrations:manage` and `admin` scope, queue `{providerId?}` → `202 {queued:true}` |

Studio accepts interactive commands; startup/memory/network/permission/lifecycle quality commands run in automated flows. Secret `variableName` values use uppercase letters, digits, and underscores. An action is `{type:"mobile",mobile:MobileStepDefinition,record?,variableName?}` or `{type:"navigate",url,record?}`. Sensitive typing is recorded as a variable placeholder, not the entered secret. Screenshots can be withheld while sensitive content may be visible. Private driver state is encrypted and is never returned to browser users.

Connector Studio endpoints use the enrolled bearer token and require their location's current session/command tokens:

- `POST /api/connectors/studio/claim` → `{job:null|{commandId,sessionId,sessionToken,claimToken,type,target,connection,driverState?,payload,appDownloadUrl?}}`.
- `POST /api/connectors/studio/heartbeat` with `{sessionId,sessionToken}` → `{expiresAt}`.
- `POST /api/connectors/studio/commands/:id/complete` with `{claimToken,sessionToken,result}`. Result can include a bounded snapshot, encrypted-only driver-state payload, actual-device metadata, error, `sensitiveInput`, and `cleanupRequired`.
- `GET /api/connectors/studio/sessions/:id/app` requires `X-Studio-Session-Token` plus `X-Studio-Command-Token` and returns private app bytes with `X-Content-SHA256`; checksum must match the frozen app.
- `POST /api/connectors/studio/sessions/:id/disconnect` with `{sessionToken,cleanupRequired,error?}` confirms cleanup or quarantines uncertain hardware.
- `POST /api/connectors/studio/setup/claim` → `{job:null|{id,claimToken,connection?}}`.
- `POST /api/connectors/studio/setup/:id/complete` with `{claimToken,report}`. Report includes timestamped bounded checks and discovered devices with `verifiedSession:false`; prerequisites do not imply a successful automation session.

## Run Inspector: snapshots and execution timeline

Run Inspector combines before/after passive DOM or native hierarchy trees with console, request, navigation, API, device, quality, and step events. Captures are tied to the executed definition revision, attempt, environment and device cohort. Original scripts are not replayed. Sensitive values are redacted and downloads remain authenticated.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/runs/:id/inspector` | `{provenance,snapshots,events,artifacts,warnings}`; up to 6000 deduplicated chronological events |
| `GET /api/runs/:id/inspector/snapshots/:snapshotId` | `{snapshot,provenance}`; retained passive tree, not executable HTML |
| `GET /api/runs/:id/inspector/snapshots/:snapshotId/compare?against=before|passing` | `{available,mode,reason?}` or matching baseline IDs plus `{delta:{added,removed,changed,items}}` |
| `POST /api/runs/:id/inspector/assertions` | `{snapshotId,nodeId,assertion?:"exists"|"visible"|"text_equals"|"value_equals",apply?:false}` → an assertion draft; `apply:true` creates a revision only when the live flow still matches the captured revision |

Read scope is sufficient for inspection. Assertion draft/application requires `flows:write` and `write` API scope. Masked/empty values cannot become value assertions, and setup/dependency/fragment captures require review in their own definition editor. Missing/expired captures return an explicit reason or `404`/`410`; capture warnings do not fabricate evidence.

`StepSnapshot` contains `{schemaVersion:1,kind:"dom"|"native",phase,stepIndex,stepId,elapsedMs,capturedAt,url,title,viewport,scroll,rootId,nodes,targetNodeIds,truncated,warnings}`. Each node records a bounded tag/attribute/style map, rectangle, passive children, and optional selector/text. Snapshots are limited to 3000 nodes. `ExecutionEventChunk` is `{schemaVersion:1,startedAt,events}`; events carry elapsed time, kind, level, message, optional frozen step reference, and bounded scalar data.

Generic private browser/API jobs now receive `claimToken` in `ConnectorJob`. Renew their 45-second execution lease through `POST /api/connectors/jobs/:runId/heartbeat` with `{claimToken}`. Upload inspector evidence through `POST /api/connectors/jobs/:runId/evidence` with `{claimToken,evidence:{category:"dom-snapshot"|"execution-events",mimeType:"application/json",fileName,data,encoding:"utf8",stepIndex?,stepId?,metadata?,redacted?}}` → `201 {artifactId}`. Completion requires the current claim token on newly leased jobs.

Mobile connector evidence accepts the same `dom-snapshot` and `execution-events` categories directly on `/api/connectors/mobile/jobs/:runId/evidence`. Structured captures are limited to **2MB decoded per snapshot/chunk**, **32MB of compressed inspector artifacts per run**, and **1000 inspector artifacts**. These budgets are separate from the existing 8MB media-file / 40MB media-run limits. Step IDs and indexes must match the frozen plan. All mutation paths fence the active execution/device token.

## Managed test data and reusable authentication

See [Managed test data](managed-test-data) for factory definitions, account reset semantics, and recovery. Configuration/reset operations require `quality:manage` and `admin` API scope. Reads use `read`. The public API never returns account variables, encrypted contexts, storage state, or ownership tokens.

| Endpoint | Behavior |
| --- | --- |
| `GET/POST /api/data-lifecycle/factories` | `{factories:[...]}` / create `{name,enabled?,definition:{variables,setupActions?,cleanupActions?}}` → `{factory}` |
| `PATCH/DELETE /api/data-lifecycle/factories/:id` | Partial update or remove; active run definitions remain frozen |
| `GET/POST /api/data-lifecycle/pools` | `{pools:[...accounts metadata...]}` / create `{name,enabled?,resetActions?}` → `{pool}` |
| `PATCH/DELETE /api/data-lifecycle/pools/:id` | Partial update or delete; leased accounts must finish cleanup first |
| `POST /api/data-lifecycle/accounts` | `{poolId,name,variables,enabled?}` stores encrypted credentials → `{account}` metadata |
| `DELETE /api/data-lifecycle/accounts/:id` | Delete an unleased account |
| `POST /api/data-lifecycle/accounts/:id/confirm-reset` | Administrator confirms external reset of an unowned `reset_pending` account |
| `GET/POST /api/data-lifecycle/sessions` | `{profiles:[...metadata...]}` / create `{name,enabled?,origins,storageState}` |
| `PATCH/DELETE /api/data-lifecycle/sessions/:id` | Replace encrypted state/allowed origins or remove profile |
| `GET /api/data-lifecycle/leases` | Latest 100 redacted per-run setup/cleanup ledgers |
| `POST /api/data-lifecycle/leases/:id/retry-cleanup` | Explicitly retry unfinished actions after inspecting uncertain effects |

Use `parameters.__testimprint.managedData:{factoryIds,accountPoolIds,sessionProfileId?}` on flow dispatch, or the same parameters inside a suite `executionConfig`. Empty selections keep ordinary queue behavior. Factories generate fresh values per run and account pools reserve one clean account exclusively. Combined context is encrypted, limited to 200 variables / 2MB, and held by a 90-second renewable lease. Session state is a 1MB maximum cookies/local-storage object whose domains/origins must match an explicit allowlist and the run target.

Cleanup runs after success/failure using an independent signal. A live foreground owner cannot be preempted by background cleanup. Expired workers queue cleanup without replaying setup. Accounts stay unavailable until reset is confirmed. Uncertain non-idempotent `POST`/`PATCH` cleanup requires explicit administrator retry unless the API uses an idempotency header; safe HTTP methods can retry automatically. Successful actions stay skipped. Flow deletion returns `409` while any data lease remains unreleased.

Connector cleanup uses:

- `POST /api/connectors/data-lifecycle/jobs/:runId/action` with `{token,phase:"setup"|"cleanup",index,ok,started?,variables,secretValues,error?}` before/after each action.
- `POST /api/connectors/data-lifecycle/jobs/:runId/cleanup` with `{token,ok,error?}` to finish normal cleanup.
- `POST /api/connectors/data-lifecycle/cleanup/claim` → `{task:null|{id,runId,claimToken,data,targetUrl}}`; only the original private location may claim a task.
- `POST /api/connectors/data-lifecycle/cleanup/:id/complete` with `{claimToken,ok,error?}`. Separate cleanup claims last five minutes and renew with acknowledgements; stale claims cannot release accounts.

## Change-aware pull request selection

See [Change-aware selection](change-aware-selection). Rules map paths/modules to flows in one workspace suite and add mandatory smoke tests. GitHub App mappings accept `impactEnabled:true`; the server fetches changed files through the authorized installation, includes both sides of renames, verifies the PR SHA/count, and bounds retrieval to 1000 files. Unmapped paths, missing rules, API errors, truncation, or commit changes select the full suite.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/impact/rules?suiteId=...` | `{rules:[...]}` |
| `POST /api/impact/rules` | `{suiteId,name,pathPattern,moduleName?,flowIds,mandatorySmoke?,enabled?}` → `{rule}` |
| `PATCH /api/impact/rules/:id` | Replace the same rule input |
| `DELETE /api/impact/rules/:id` | Remove rule |
| `POST /api/impact/preview` | Read-only `{suiteId,files,complete?:true}` → `{mode,selectedFlowIds,changedFiles,reasons,skipped,fallbackReason?}`; does not dispatch |

Rule mutations require `quality:manage` and `admin` scope. Reads and preview use `read`. Selection reasons and skips are frozen server-side in `Run.parameters.__testimprint.impactSelection`; clients do not supply a trusted selection override. The selected runs still use the full canonical quality gate.

---

## Stats

### `GET /api/stats`
Dashboard counts: `{totalRuns, passedRuns, failedRuns, pendingHeals, approvedHeals, rejectedHeals, suiteCount, flowCount}`.

---

## Onboarding

### `GET /api/onboarding/status`
Booleans for the onboarding checklist.

### `POST /api/onboarding/dismiss`, `POST /api/onboarding/restore`

### `POST /api/onboarding/seed`, `DELETE /api/onboarding/seed`
Populate or remove demo data.

---

## Error codes

| Status | Meaning                                                          |
|--------|------------------------------------------------------------------|
| `400`  | Invalid input. Body usually has a specific error message.        |
| `401`  | Not authenticated, or invalid session/key.                       |
| `403`  | Authenticated but not authorized (e.g. non-owner action).        |
| `404`  | Not found, or in a different workspace.                          |
| `410`  | Gone - typically expired or already-used invitations.            |
| `429`  | Rate limited (rare; only on a few endpoints).                    |
| `5xx`  | Server error. Check server logs.                                 |

---

## OpenAPI spec

The full OpenAPI 3.1 spec is served alongside this docs site:

| Format | URL |
|--------|-----|
| JSON | [`/api/openapi.json`](/api/openapi.json) |
| YAML | [`/api/openapi.yaml`](/api/openapi.yaml) |
| Interactive playground | [`/api-playground.html`](/api-playground.html) |

The interactive playground is Swagger UI with **try-it-out** enabled — every endpoint is callable from the browser, using your existing session cookie or a Bearer API key you paste into the **Authorize** dialog.

### Codegen

The spec is plain OpenAPI 3.1, so any client generator works. A few common ones:

```bash
# Typed TypeScript client
npx openapi-typescript /api/openapi.json -o ./src/testimprint-types.ts

# Full SDK from the spec (Java, Python, Go, etc.)
docker run --rm -v "$PWD:/local" openapitools/openapi-generator-cli generate \
  -i /local/openapi.json -g typescript-fetch -o /local/sdk

# Stoplight / Spectacular / Postman / Bruno — all consume the same JSON
```

### Spec source

The canonical document lives at `docs/openapi.yaml` in the repository. Keep the spec and route changes in sync.


## Release workflows, versions, devices, and native defects

| Area | Endpoints | Guide |
|---|---|---|
| Release readiness | `/api/releases`, `/api/releases/:id` | [Releases and plans](releases) |
| Execution cycles | `/api/test-plans`, `/api/test-plans/:id`, case selection, guided results/history, `/run` | [Releases and plans](releases#api) |
| Requirements coverage | `/api/requirements`, `/api/requirements/:id`, reviewed case links/refresh | [Requirements](requirements#api) |
| Definition revisions | `GET /api/definitions/:type/:id`, `POST .../restore` | [Versions and frozen runs](version-history#api) |
| Device profiles | `/api/device-profiles`, `/api/device-profiles/:id` | [Devices](devices#api) |
| Native issue trackers | `/api/defects/connections`, cluster issue links/create, link refresh/reopen | [Defect tracking](defects) |

Each resource is scoped to the active workspace. Managing releases and test plans requires `planning:write`. Approvals additionally require `quality:manage`. Recording evidence requires `runs:review`. All members can inspect evidence. API keys also require the matching `read`, `write`, `run`, or `admin` scope.

Flow steps support a nested `api` request definition with status, JSON, schema and XML assertions, plus captures for request chaining. Use `api.assertions.xml` for XPath checks, `api.assertions.namespaces` for prefix mappings and `api.assertions.soapFault` to require a SOAP response with (`expect`) or without (`reject`) a fault. Omit the fault setting for automatic detection. HTTP status checks still apply. See [API testing](api-testing) and the `ApiRequestDefinition` OpenAPI schema. A flow dispatch accepts `deviceProfileId`; suite execution profiles accept `deviceProfileIds`. Run details include captured definition/device provenance, and API step results include redacted request/response evidence. Encrypted environment snapshots are internal execution data and are not returned by run endpoints.

## Security reports and release gates

Cloud and self-hosted workspaces support the routes below unless a route says otherwise. API keys need `read` for reads and the listed scope for writes. Session-only actions require a signed-in user. Browser clients can send `X-Workspace` with the expected workspace ID to receive `409` if another tab has changed workspaces.

### Import and read evidence

| Endpoint | Behavior |
| --- | --- |
| `GET /api/quality/policy` | Read the workspace policy, including the current checks and vulnerability threshold. |
| `PUT /api/quality/security-policy` | Requires `quality:manage` and `admin` scope. Send one or more of `securityMode`, `securityChecks` and `vulnerabilityThreshold`. Omitted settings stay unchanged. |
| `GET /api/quality/security-runs` | Read up to ten finalized runs with [response checks](quality-lab#automated-response-checks). Each entry includes `eligible` for test run assessments and the checks recorded under the policy saved when the run was queued. |
| `POST /api/quality/security-sboms` | Requires `runs:execute` and `write` scope. Submit `{name,commitSha?,report}` with a CycloneDX 1.6 or 1.7 JSON document of at most 4 MiB. Returns an inventory snapshot with `status: "reported"`; it cannot pass a vulnerability or release gate. |
| `GET /api/quality/security-sboms`, `GET /api/quality/security-sboms/:id` | Read recent inventory summaries or one redacted component list in the active workspace. Raw SBOM data and exact package coordinates are omitted. |
| `GET /api/quality/security-sboms/:id/components/:index` | Session only; requires `runs:execute`. Reveal one exact stored npm name and version locally so a reviewer can decide whether to send it to OSV. |
| `POST /api/quality/security-sboms/:id/advisories` | Session only; requires `runs:execute`. Send `{index,authorized:true}` to look up one exact supported npm package version in OSV. Returns advisory IDs or an explicit unavailable/partial status. This does not change any saved verdict. |
| `POST /api/quality/security-reports` | Requires `runs:execute` and `write` scope. Submit an [assessment](quality-lab#assess-recorded-responses) or [existing report](quality-lab#vulnerability-reports) as JSON with `name`, `format` and `report`. Use the exact commit for release approval. |
| `GET /api/quality/security-reports?report=<id>` | Returns the current `threshold` and the latest 20 `reports`, newest first. The optional `report` parameter appends a specific older summary. An invalid ID returns `400`. An unknown ID or one from another workspace returns `404`. |
| `GET /api/navbar/activity` | Session only. Notifications include up to five `security` entries for failed imports in the last seven days. Each links to `/dashboard/security?report=<id>`. Open and in-progress security assignments link the assignee to the original report and zero-based `finding` index. Add `?runsOnly=1` to omit notifications. |

For example, this request body enables reporting for two response checks and fails imported reports containing high or critical findings.

```json
{"securityMode":"report","securityChecks":["https","nosniff"],"vulnerabilityThreshold":"high"}
```

`securityMode` accepts `off`, `report` or `enforce`. Choose one or more distinct checks from `https`, `nosniff`, `csp`, `referrer`, `hsts`, `framing`, `coop` and `no-store`. The defaults remain `off` with `https`, `nosniff` and `csp` selected. The assessment and report threshold accepts `report`, `critical`, `high`, `moderate` or `low`. Cloud excludes general `PUT /api/quality/policy` and Quality Lab jobs. Security policy, defect and guidance requests have a 4 KiB body limit.

### Submit a security report

Use a name of 1–100 characters. The optional top-level `commitSha` accepts 7–64 hexadecimal characters. Omit it for `run-checks`, which takes its commit from the run. Each format uses a different `report` value.

| `format` | `report` |
| --- | --- |
| `run-checks` | An object containing only `runId`. The server reads the recorded checks from an eligible, passed browser or API run in this workspace. |
| `har` | A browser-generated summary with `profile` (`web`, `api` or `sensitive`), `scopeVersion`, `scopeKey`, `documents`, `apiResponses` and `checks`. Keep the HAR file local. |
| `nessus` | An XML string containing one Nessus v2 report with at least one item per host and up to 20,000 items. The server counts each plugin once at its highest severity. |
| `sarif` or `npm-audit` | A JSON object containing a SARIF 2.1.0 or npm audit v2 report. |

For example, use a run ID from `GET /api/quality/security-runs` with `eligible: true`.

```json
{"name":"Checkout staging","format":"run-checks","report":{"runId":"run_id"}}
```

Response assessments require 1–20,000 responses. For HAR, send one row per profile check with `id`, `passed`, `failed` and `unavailable`. Counts must cover exactly the applicable responses, with zero unavailable. The server validates the submitted counts without contacting the site. The raw capture stays in the browser.

The browser sends `scopeVersion: 4` for HAR summaries. The `scopeKey` is a 64-character lowercase hex digest that counts each occurrence of a selected request, regardless of order. Send `null` for `scopeKey` if any selected request or a recorded redirect leading to it has a query, has a body or might have a body. Summaries with a null key, version 2 or 3, or no version still receive a threshold decision. They cannot establish a comparison.

For `run-checks`, the server uses the recorded scope from the run. Comparisons require `scopeVersion: 4` and `observedScope`. The runner checks every request in a redirect chain, including the first and last requests. It omits the digest if any request has a query, has a body or might have a body. The comparison data excludes query values and request bodies. A query in the run’s starting URL also prevents comparison. Runs with version 3 or earlier evidence remain eligible for threshold decisions when their checks are complete.

Imported files must fit within 4 MiB. The encoded JSON request limit is 4 MiB plus 4 KiB, including escaped XML and metadata. A successful submission returns `201` even when the threshold fails. Use `status` (`passed`, `failed` or `reported`), `threshold` and `blocking` to decide how CI proceeds. Each summary keeps its original decision and severity counts. The server retains up to 100 redacted finding labels. `truncated` indicates that additional findings contributed to the totals.

Nessus summaries include `hostCount` and each plugin’s `affectedHosts` count. Response assessments include `assessment` with the profile, response counts, `checkedRules` and `passedRules`. Each failed rule appears once in `findings` with a `failedResponses` count.

Nessus plugin summaries also retain up to 20 exact CVE IDs from the report's `<cve>` elements. `cvesTruncated` marks a plugin with more IDs. Native network scan reports use `format: "network"`; they are generated by the scan worker and cannot be submitted through `POST /api/quality/security-reports`. `coverageComplete: false` means a port or TLS check was unavailable, so the result cannot pass or establish resolved findings.

`GET /api/security-advisories/:reportId/:index` looks up the exact CVE IDs in one saved Nessus finding against the [NVD CVE API](https://nvd.nist.gov/developers/vulnerabilities). It requires a signed-in user session and returns bounded NVD CVSS and CISA KEV references, a lookup status and fetch time. The call is on demand and sends only the retained CVE IDs to NVD. External lookup failures return `unavailable` or `rate_limited`; they never alter the saved report or its threshold decision.

The advisory endpoint charges only outbound requests against its rolling 30-second limits. Each workspace can use up to half the process limit. A local `rate_limited` result includes `retryAfterSeconds` and does not block a different workspace from requesting the same reference.

The Security page compares complete reports with matching names, formats and workspace-specific `coverageKey` values. Each retained finding needs a unique `fingerprint`. A missing key, ambiguous match or truncated report leaves changes unclassified. The browser builds comparisons and evidence exports locally.

### Native network scans and schedules

These routes are available on self-hosted appliances. Reads require workspace access and API key `read` scope. Launching a scan or changing a schedule requires `runs:execute`, `quality:manage` and API key `admin` scope. Administrators configure exact targets with `QUALITY_LAB_NETWORK_TARGETS`; callers select only a target ID and cannot submit a host or port list. See [Native network scans](quality-lab#native-network-scans) and [Recurring network scans](security-scan-schedules).

| Endpoint | Behavior |
| --- | --- |
| `GET /api/quality/security-scans/capabilities` | Return `{ enabled, targets }` with each approved target's ID, name, host and ports. |
| `GET /api/quality/security-scans` | Return the 50 most recent scan jobs in this workspace. |
| `POST /api/quality/security-scans` | Send `{"targetId":"staging","authorized":true}`. Returns the queued scan with `201`. |
| `GET /api/quality/security-scans/:id` | Return one scan with port observations, TLS status and findings when available. |
| `POST /api/quality/security-scans/:id/cancel` | Send the scan's current `version` to cancel a queued or running scan. |
| `GET /api/quality/security-schedules` | Return up to 200 recurring scan schedules. |
| `POST /api/quality/security-schedules` | Send `{"targetId":"staging","intervalHours":24,"authorized":true}` and optional `name`. |
| `PATCH /api/quality/security-schedules/:id` | Send the current `version` plus a changed field. Resuming or changing a target requires `authorized:true`. |

Network scan jobs expose `queued`, `running`, `completed`, `failed` or `canceled` status. A completed job links to its redacted Security report through `reportId`. Its private detail includes the approved IP addresses and observed ports. The report's threshold is frozen when the scan completes. Native reports do not carry a commit SHA for release evidence.
The report uses a stable alias for its name so an administrator's target display name cannot reveal an IP address through the redacted report endpoint. Scan history retains the configured display name for workspace members.

### Assign a finding

Use the zero-based `index` in the selected summary's `findings` array. Pick a current member ID from `GET /api/quality/assignees`. Writes require `defects:manage` and `write` scope.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/security-defects/:reportId` | Returns `defects` with `id`, `index`, `version`, `status` and `assigneeId` for each linked finding. |
| `POST /api/security-defects/:reportId` | Send `{"index":0,"assigneeId":"member_id"}`. A new workspace defect returns `201`. An existing one returns `200` and keeps its assignment and status. |
| `PATCH /api/security-defects/:reportId/:index` | Send `{"version":1,"status":"in_progress","assigneeId":"member_id"}`. Valid states are `open`, `in_progress` and `resolved`. On `409`, reload the defect and review the intervening edit. |

Matching report names, formats and fingerprints reuse the same defect in a workspace. Older findings without a fingerprint use the report ID and index. Defect changes stay in TestImprint and leave the original threshold decision intact.

### Preview and request guidance

These endpoints require a browser session. Cloud writes require an `Origin` matching the configured app URL.

1. `GET /api/security-guidance/:reportId/:index` returns local guidance without contacting an AI provider. The preview includes the report `version`, `evidence`, `local` text, `destination` and Cloud `pilot` status. A null destination means only local guidance is available.
2. On Cloud, the owner can use `PUT /api/security-guidance/consent` with `{"workspaceId":"workspace_id","enabled":true}` to opt in, or `false` to withdraw. This requires `workspace:manage` and a primary sign-in session. SSO sessions cannot change this setting. Pilot availability and usage limits still apply.
3. With `runs:review` and explicit approval for this request, send `POST /api/security-guidance/:reportId/:index` with `workspaceId`, `consent: true`, the preview's `version` and the exact `provider` and `model` from `destination`. The only finding data shared are format, severity and category. The response contains `reason`, `action` and `verification`. Refresh the preview after a change conflict (`409`). Cloud returns `429` when the request rate or monthly limit is reached.

### Require a passing report for a release

`GET /api/releases` includes `securityCommitSha` and `securityReportId` on each release. `GET /api/releases/:id` and a successful `PATCH` also return `securityGate` and `readiness`. Gate changes and approval require a user session with both `planning:write` and `quality:manage`. These requirements also apply when reopening a locked release.

Send `securityGate` separately from other release changes in `PATCH /api/releases/:id`. Use the ID returned by the report import. Include the reviewed release’s `updatedAt` as `expectedUpdatedAt` on edits and approvals to reject stale requests with `409`.

```json
{"securityGate":{"commitSha":"abcdef1","reportId":"report_id"}}
```

The report must belong to the workspace and match the full submitted commit value after case normalization (7–64 hexadecimal characters). Prefix matches fail with `400`. Set `reportId` to `null` to require evidence while waiting for CI. Send `{"securityGate":null}` to disable the requirement on an editable release.

When enabled, `securityGate` includes the commit, report ID, status and a report summary when available. A `passed` gate satisfies the requirement. The states `missing`, `mismatch`, `invalid`, `reported` and `failed` block approval. Later imports and threshold changes leave pinned evidence unchanged. Review and pin the replacement explicitly.

`readiness.ready` also requires at least one selected case, current passing evidence for every case in non-archived plans and passing coverage for each active requirement. Approve with a separate `{"status":"released"}` patch. A concurrent release edit or unmet requirement returns `409`. The audit log records gate changes as `release.security.changed` and gated approvals as `release.security.approved`.

## Platform Workbench and operational engines

All endpoints below are scoped to the authenticated workspace. Safe reads require
`read`. Platform operations, recovery, secret rotation and backups require `operations:manage` and `admin` API scope. Browser cloud and data connection setup require `quality:manage` and `admin` scope. Execution endpoints use
`run`; definition/report creation uses `write`. Server-side credentials and frozen
cloud targets are never returned. The OpenAPI specification includes bounded
input schemas, discriminated job kinds, capability receipts and binary responses.

| Area | Endpoints | Behavior |
| --- | --- | --- |
| Workbench | `GET /api/platform-workbench/health`, `GET /search?q=...`, `POST /recover` | Live health, workspace command/record/docs search, explicit expired-claim reconciliation. Recovery never approves failed evidence. |
| BrowserStack browsers | `GET /api/browser-cloud`, `POST /providers`, `PATCH /providers/:id`, `POST /providers/:id/verify`, `POST /targets`, `PATCH /targets/:id`, `DELETE /records/:id` | Encrypted credentials, real account verification, versioned browser/OS targets and guarded archive. |
| BrowserStack Local and evidence | `POST /api/browser-cloud/providers/:id/local/verify`, `POST /providers/:id/local/:localId/disconnect`, `POST /runs/:id/sync`, `GET /runs/:id/artifacts/:kind` | Operator-started tunnels are verified explicitly; artifacts use authenticated routes and are withheld after sensitive input. Video limit 40 MiB; text limit 4 MiB. |
| Data assertions and protocols | `GET /api/data-streams`, `POST /connections`, `POST /connections/:id/probe`, `POST /checks`, `POST /jobs`, `GET /jobs/:id`, `POST /jobs/:id/cancel` | Real SQLite/PostgreSQL reads, WebSocket/SSE/gRPC/GraphQL subscription observations, leased jobs, cancellation and bounded evidence. |
| Quality engines | `GET /api/quality-lab`, `POST /pairwise`, `POST /coverage/import`, `POST /mutations/import`, `POST /security/import`, `POST /jobs`, `GET /jobs/:id`, `POST /jobs/:id/cancel` | Real observed gates; unavailable engines fail explicitly. Upgrade/ZAP/external mutation jobs require both `runs:execute` and `quality:manage` in addition to run scope. |
| Pest mutation reporter | `GET /api/quality-lab/mutations/pest-reporter` | Bounded PHP source text; authenticated download. |
| Operations | `/api/platform-ops` | Git definition manifests/drafts, durable integration outbox and replay, runner fleet planning, key rotation, backups/drills, regional journey SLOs and maintenance. See [Platform operations](./platform-ops.md) for complete endpoint list and adapter configuration. |

`GET /api/quality-lab` returns separate `capabilities.zap` and `capabilities.zapActive` receipts, each with `configured` and `engine`. A configured receipt is not proof that the installed scanner is available. The shipped appliance does not bundle ZAP; operators must install and verify it in the job execution environment. The `zap` job requires a `zap-baseline.py` command; existing custom commands must be migrated. Both ZAP job commands must invoke their matching script directly, or after a Python or Node interpreter; shell and Docker wrappers are rejected. Command validation does not attest binary provenance.

On a self-hosted installation, `POST /api/quality-lab/jobs` accepts an active web scan as `{"name":"Staging web scan","kind":"zap-active","input":{"targetUrl":"https://staging.example.test/","maximumRisk":1,"authorized":true,"activeAuthorized":true}}`. The caller needs `runs:execute`, `quality:manage`, and run API scope. An administrator must configure `QUALITY_LAB_ZAP_ACTIVE_COMMAND` and allow that exact origin in `QUALITY_LAB_ZAP_ACTIVE_ALLOWED_ORIGINS`. The target must be its credential-free HTTP(S) root URL, without a subpath, query or fragment: the scan covers the whole origin. Each acknowledgement must be literal `true`; extra input fields are rejected. Hosted installations do not expose this job.

The operator must run ZAP against a dedicated staging system, scope its context, and restrict scanner network egress to the approved target outside TestImprint. Active payloads may submit forms or change data. The command is stopped after five minutes; the job lease is five and a half minutes. A fresh valid report is required. A zero-alert traditional ZAP JSON report has a failed, inconclusive gate because target request coverage is unverified. Active rules may find XSS and SQL injection in reachable inputs, but a passing gate does not prove complete coverage. See [ZAP web application scans](quality-lab.md#zap-web-application-scans) for setup and limits.

`RunDispatch.browserCloudTargetId` selects a verified cloud browser target.
Suite execution profiles support `browserCloudTargetIds` for a matrix. The returned
`browserCloudResult` describes safe session, provider outcome and authenticated
artifact references; `browserCloudTarget` remains encrypted server-only state.
Automation target `appium-ts` generates native Appium TypeScript projects, and
report import accepts framework `appium`. Editable exports retain source and bundle
provenance through the existing generation contract.
