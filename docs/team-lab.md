# Team and field testing

Open **Testing Lab → Team & field testing**. Team Lab uses the active workspace’s roles and API key scopes. Viewers can read private discussions, results, and exports. Editors can discuss, branch flows, create manual phone sessions, and run exploratory charters. An owner or administrator independently approves a validated flow branch and seals release evidence packs. Validation requires the `run` API key scope; reviews and pack creation require `admin`; ordinary mutations require `write`.

## Evidence discussions

Start a thread on a run, a frozen step/snapshot artifact, failure cluster, release, case, or flow draft. The server checks the referenced workspace and run/step/artifact relationship. Comments are append-only and can reply to another comment in the same thread. Select workspace members to @mention them in the discussion; mentions are stored locally and do not send email or chat messages. Resolve the thread when the decision is recorded; reopen it before adding replies. State changes require the current `version` and reject concurrent changes with HTTP 409.

Discussion text masks known environment secrets, and run discussions also mask that run’s frozen environment and managed-data secrets. Do not paste new credentials into comments. Evidence links stay behind workspace authentication.

## Reviewable flow branches

Create a named branch from a published flow. Edit the proposed definition JSON, compare it with the captured base, and save. Definitions and composition references are validated, scoped to the workspace, and encrypted inside the draft record. Secret fields are masked in review responses. Use environment or managed-data variables for credentials rather than replacing masked text with literal secrets.

Run a validation against an explicit web target or environment. The server queues an ordinary run with the proposed expanded steps, frozen fixtures, network mocks, quality policy, and environment snapshot. It does not attach live case definitions to draft runs. The validation run can use a configured private browser runner; native validation is available through the API’s mobile device fields. Advanced runner blocks and request sequences require a supported cloud browser target and fail before dispatch on unsupported targets.

An independent owner/administrator, other than the creator and latest editor, can request changes or approve only a finalized, nonquarantined canonical pass. Saving a change clears the previous approval and validation binding. Publishing checks the current draft version, approval, canonical verdict, base flow revision, and expanded dependency/fragment/fixture hash. Concurrent publishing or live/composition changes return 409; the live flow is never silently overwritten. Publishing creates a normal flow revision. Published branches are immutable.

## iPhone companion

Create a phone session from a case with manual steps. Set **TestImprint URL reachable from phone** to the app’s LAN or staging origin, such as `http://192.168.1.20:5173`, and choose a separate web target reachable from the phone. The TestImprint origin defaults to the browser’s current origin; replace a `localhost`/loopback address before scanning on another device. Keep both devices on a network that can reach these addresses, and start the app’s development server with LAN listening enabled when needed. Origin overrides accept only HTTP(S), a host and optional port; credentials, paths, queries and fragments are rejected. The server does not fetch the supplied origin. API callers may omit `appOrigin` to use `PUBLIC_APP_URL` or the request origin.

Choose a 5–60 minute link lifetime. Scan the locally generated QR code with Camera, or open the one-time link in Safari. `localhost` on the phone refers to the phone; use a LAN address or staging deployment for an app on your computer. The server does not create a tunnel or expose local applications to the internet.

The signed capability grants only that frozen case’s instructions, target, step recording, image uploads, and completion. Keep it private. It does not grant workspace browsing, environment credentials, artifact download access, or native automation. The creator or administrator can revoke it immediately; removing the creator’s editing access also ends its authority. Expired/revoked capabilities return 410, forged tokens return 404, and stale writes return 409. A completed session cannot change. Credential-bearing target query/fragment parameters are rejected.

Open the target in a separate Safari tab, follow every guided step, mark pass/fail/blocked/skipped, and add a reason for outcomes other than pass. Completion records a manual result against the frozen case revision. The API may bind a session to `planCaseId`; completion then checks that the editable plan, case hash, and case update timestamp still match. A concurrent plan edit returns 409 without partial results. Existing release logic still evaluates automated evidence canonically.

Image evidence is an explicit upload, limited to PNG/JPEG, **8MB per image, 40MB and 40 images per field session**. Remove credentials and personal data before uploading; images are not automatically redacted. Evidence is immutable, checksummed, private, and retained for 90 days. Capability holders can upload and see filenames but cannot download screenshots. Workspace members download via `/api/team-lab/evidence/:eventId`; foreign workspaces cannot read them.

## Exploratory charters

Define a mission, areas, risks, optional web target, assigned workspace testers, and a 5–240 minute timebox. The owner, assigned testers, or an administrator starts and records the charter. Add append-only observations, image evidence, and findings with reproduction steps, expected behavior, and actual behavior. New observations stop when the timebox expires; completion can still record its summary.

Promote a finding to a draft manual case or a **local defect draft**. Promotion is transactional and idempotent, including competing requests. Case promotion creates a versioned case. Defect promotion stores reproduction and evidence references inside the workspace. ClickUp tasks and Jira, Linear, or GitHub issues stay unchanged. Review a local draft before explicitly using a tracker integration.

## Immutable release packs

An owner/administrator can seal a released or archived release. The snapshot records shared canonical readiness, requirement coverage, frozen case revisions/hashes and manual steps/results, logical run verdicts and retry attempts, device cohorts, and artifact IDs/checksums/retention dates. It includes private run and manual-evidence references. It omits environment snapshots, runner/session tokens, raw screenshots, and public share links.

Download HTML or PDF. HTML is frozen at creation; the first PDF render is cached with atomic ownership so subsequent downloads return identical bytes. Later case edits, runs, or retention changes do not alter either export. Artifact bytes retain their separate retention policy and authentication requirements; a pack does not extend retention or make evidence public. HTML uses a restrictive CSP and escaped text; PDF rendering blocks network requests. PDF export requires the installed Playwright Chromium browser. Two first-time renders can run concurrently; additional requests return 429 and may be retried. A pack’s data budget is 12MB; larger releases should be split across plans/releases or use HTML if the PDF reaches the limit.

## API outline

All endpoints are under `/api/team-lab`. Authenticated collections are `threads`, `drafts`, `companions`, `charters`, `packs`, and read-only `defect-drafts`. `GET /options` supplies scoped choices and the caller’s role. Collection/detail reads return `{records}` and `{record, events}` respectively; writes return `{record}` or `{event}`. Every state-changing update includes its current `version`.

- Discussions: `POST /threads`, `POST /threads/:id/comments`, `PATCH /threads/:id/state`.
- Drafts: `POST /drafts`, `PATCH /drafts/:id`, and `POST /drafts/:id/{validate,review,publish}`. Validation accepts target/environment, browser, location, device profile, and optional `mobileDeviceId`, `mode`, `appBuildId`.
- Phone sessions: `POST /companions` returns a one-time `{url,qrDataUrl,record}`; `POST /companions/:id/revoke` revokes it. Signed capability endpoints are `GET /companion/:token`, `POST /companion/:token/{steps,evidence,complete}`. They require no session cookie.
- Charters: `POST /charters`, then `POST /charters/:id/{start,notes,findings,evidence,promote,complete}`. Promotion takes `findingId` and `type: "case" | "defect"`.
- Packs: `POST /packs` with `releaseId`; `GET /packs/:id/export?format=html|pdf` downloads the sealed export.

Run `node --import tsx test/team-lab.mjs` against its automatically created disposable database. After a frontend build, `node --import tsx test/team-lab-ui.mjs` exercises the real companion page, private evidence, and HTML/PDF exports with an isolated server and browser. Neither test touches the local project database or contacts an external provider.
