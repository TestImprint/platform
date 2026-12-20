# Services laboratory

Open **Testing Lab → Services** to test incoming messages, disposable environments, API contracts, controlled traffic and deployed Storybook components. Configuration and results belong to the active workspace. Viewers can inspect metadata/results, editors can execute checks and publish contract versions, and owners/admins configure adapters, workloads and component projects. Component baseline approval requires an owner/admin.

## Incoming messages and TOTP

Create a named inbox with a lifetime and optional run ID. A run-bound inbox can only be consumed by that run. The receiver key is returned once at creation or rotation; public metadata never returns it again. Incoming message contents, receiver keys and TOTP seeds are encrypted with `ENVIRONMENT_SECRET_KEY`.

**Deliver a local test message** exercises the inbox immediately. Email and SMS delivery require your own provider or forwarding adapter; TestImprint does not allocate telephone numbers, operate an SMTP server, or claim that a provider is connected. The adapter normalizes its received message into this envelope:

```json
{
  "channel": "email",
  "from": "test@example.test",
  "to": "signup@example.test",
  "subject": "Verify your account",
  "text": "Your verification code is 123456",
  "payload": { "order": { "id": "order-42" } }
}
```

POST the exact JSON bytes to `/api/testing-services/receive/INBOX_ID` with:

- `X-TestImprint-Timestamp`: Unix milliseconds or seconds, within five minutes.
- `X-TestImprint-Delivery`: a stable provider delivery ID, up to 150 letters, digits, dots, dashes or underscores.
- `X-TestImprint-Signature`: `sha256=` followed by the hex HMAC-SHA256 of `timestamp + "." + deliveryId + "." + rawBody`, using the receiver key.

The receiver does not use a dashboard login. Invalid signatures and stale timestamps fail. Repeated IDs with identical content return `duplicate:true`; the same ID with changed content returns a conflict. Envelopes are limited to 64KB. The inbox's lifetime also limits message retention; health recovery deletes expired encrypted message rows.

**Wait, match and extract** polls for up to 30 seconds. It can match a channel and literal content, acknowledge receipt, extract a six-digit OTP, extract the first HTTP(S) link without fetching it, or extract a JSON field from `payload`. Extracted values are returned only to an authorized executor with `Cache-Control: no-store`; they are not saved as result evidence. The UI clears displayed secrets after one minute. The metadata list omits message contents.

Runtime waits pass the actual run ID and ignore deliveries received before that run was created. The newest matching delivery wins. Match a unique generated recipient or reference using the step's `contains` field; it interpolates run variables, so concurrent runs sharing a forwarding adapter do not select one another's messages.

An optional Base32 TOTP seed generates six-digit SHA-1 codes with 30-second periods. Use test account seeds you control. Flow steps **inboxWait** and **inboxTotp** capture values into transient variables and redact them from subsequent diagnostics; private/native execution requires the supported runner capabilities described in the flow editor.

## Disposable preview environments

Configure HTTP provision and cleanup adapters, an optional seed adapter, a relative readiness path and a ready lifetime. The UI supports POST adapters; the API additionally accepts PUT and DELETE. Headers and body templates are encrypted. Adapter bodies can use:

| Variable | Meaning |
| --- | --- |
| `PREVIEW_ID` | Stable unique TestImprint instance ID, available before provision |
| `PREVIEW_URL` | URL returned by successful provision |
| `RESOURCE_ID` | Adapter resource ID, or `PREVIEW_ID` when omitted |
| Additional variables | Configured variables and values returned by provision |

For example, provision and cleanup can both receive `{"id":"{{PREVIEW_ID}}"}`. Every adapter call receives a stable `Idempotency-Key: PREVIEW_ID:PHASE`. Your adapter must actually honor that key and reconcile by `PREVIEW_ID`; sending the header cannot make an arbitrary external API idempotent.

Provision must return JSON such as:

```json
{
  "url": "https://preview-42.example.test/",
  "resourceId": "preview-42",
  "variables": { "TENANT_ID": "tenant-42" }
}
```

Returned URLs cannot contain credentials, query parameters or fragments. Returned variables cannot overwrite reserved identifiers. Readiness polls the returned origin up to five times before seed runs. Once ready, open the URL or use it as the ad-hoc target of a flow/suite. The saved journal records each phase. Provisioning does not create cloud infrastructure by itself: the configured adapter performs that work.

The ready lifetime schedules cleanup. An uncertain/failed provision also schedules cleanup and is never provisioned again automatically. Expired provision/cleanup ownership is reconciled through cleanup by `PREVIEW_ID`, so adapters must find partially created resources even if no resource ID was recorded. Cleanup accepts a successful response, 404 or 410. Failures remain visible and retry with backoff, up to five automatic attempts; **Retry cleanup** explicitly authorizes another attempt. The environment is never marked cleaned before its cleanup response succeeds.

## Versioned API contracts

Publish an OpenAPI 3.x JSON document with a provider service, consumer and immutable version label. Documents are limited to 256KB and 100 operations; remote references are rejected. Publishing the same service/consumer/version twice returns a conflict.

Compare versions to identify removed operations/statuses/properties, new required request fields/parameters, weakened required response fields and enum changes. Constraint/composition/authentication changes that are not proven compatible require review. This is conservative compatibility analysis, not a complete proof for every OpenAPI or JSON Schema feature.

Provider verification executes up to 30 operations against the supplied base URL. Required path/query/header parameters use supplied variables or examples. JSON request bodies need examples. Write operations are blocked unless explicitly authorized. Each actual response status selects its corresponding response schema; unsupported/recursive schemas and incomplete verification fail. Runtime response bodies and credentials are not copied into gate reports.

The latest preceding version is the default compatibility baseline. The saved result includes per-operation status/assertions and `result.gate:{status,passed,reasons}`. Breaking or uncertain compatibility, failed provider checks, missing variables and unauthorized writes prevent a pass. Use the job status/gate in CI; an interrupted check has no passing outcome.

## Controlled load, spike and soak testing

Save a request, traffic profile and budgets, then run it. Requests use the laboratory's pinned-address, bounded HTTP transport. Profiles are:

- **Ramp and hold**: increase active workers during the first quarter, then hold.
- **Low / spike / recovery**: one active worker, a middle-half spike, then one worker.
- **Constant soak**: hold the configured worker count.

Bounds are one hour, 5,000 requests, ten simultaneous requests, 25 request starts per second and a five-second request timeout. Execution ends at the first duration/request cap. These are single-host controlled workloads, not a distributed load-generation service. Two service jobs may run concurrently per workspace. Start only against systems you operate or are authorized to test.

Results include completed/passed/failed counts, actual duration/throughput, p50/p90/p95/p99 latency, status counts, bounded error samples and traffic buckets. The p95/error budgets determine the result; zero completed requests cannot pass. Cancel interrupts outstanding requests. A 45-second database lease renews every ten seconds. A server restart or lost lease records an interrupted outcome after expiry; traffic is never replayed automatically.

## Storybook component checks

Save a deployed Storybook base URL and discover `index.json`. Both modern `entries` and older `stories` indexes are recognized; documentation entries are excluded. Discovery is bounded to 500 stories. Select up to ten stories for an isolated browser run.

Configure an exact viewport, optional read-only asset origins, typed click/fill/check interactions, visible/text assertions, WCAG A/AA accessibility and a visual-difference tolerance. Every story gets a fresh browser context. The runner loads `iframe.html?id=...&viewMode=story`, performs the configured interactions and assertions, scans accessibility and retains a PNG. Configured fill values are encrypted, redacted from diagnostics/text captures and input fields are masked in screenshots. Do not put credentials in a selector or story name.

Every network request is intercepted and fetched through pinned, validated HTTP connections. Service workers and WebSockets are blocked. Only GET/HEAD requests to the Storybook origin and explicit asset origins are allowed; disallowed requests fail the story. This read-only boundary means component examples that require live mutation APIs should use a dedicated read-only fixture or suitable static test state. Responses/assets and execution duration are bounded.

The first functional/accessibility pass remains **pending review**. An owner/admin reviews its private screenshot and chooses **Approve component baseline**. Future runs compare actual PNG pixels against the explicitly approved project/story/viewport baseline and retain a diff for regressions. Approval checks the baseline version to prevent overwriting another review. A functional or required accessibility failure cannot be approved away. Approved baseline images are retained; ordinary result artifacts expire after seven days.

Configured interactions are real browser actions. The runner does not infer completion of a Storybook `play` function or claim parity with Storybook's full test-runner integration. Interrupted browser work fails closed and is not replayed.

## HTTP and secret boundary

Outbound targets default to public HTTP(S) addresses. All DNS answers are validated, each socket is pinned to a checked address, and cross-origin redirects are rejected. Mutating preview adapters cannot redirect. Credentials belong in encrypted headers rather than URL userinfo/query parameters. Requests, responses, assets, job concurrency and deadlines are bounded.

`ALLOW_PRIVATE_TESTING_SERVICES=1` explicitly allows private targets for a trusted local testing deployment. Leave it unset for public-only execution. It does not make a remote cloud server able to reach your laptop, and it is not a substitute for a private connector. The isolated regressions enable it only for their disposable loopback services.

## API

All ordinary endpoints below are under `/api/testing-services` and require workspace authentication.

| Endpoint | Purpose |
| --- | --- |
| `GET /` | Bounded resource/result overview |
| `POST /inboxes` | Create encrypted inbox and return receiver key once |
| `POST /inboxes/:id/rotate`, `/close` | Rotate receiver key or close inbox |
| `GET/POST /inboxes/:id/messages` | Read delivery metadata / inject a local test envelope |
| `POST /inboxes/:id/wait`, `/totp` | Transient authorized extraction or TOTP |
| `POST /previews` | Configure provision/readiness/seed/cleanup |
| `POST /previews/:id/provision`, `/cleanup` | Start provision / explicitly reconcile cleanup |
| `POST /contracts` | Publish immutable contract version |
| `POST /contracts/:id/compare`, `/verify` | Compare compatibility / verify actual provider |
| `POST /loads`, `POST /loads/:id/run` | Configure and execute a bounded workload |
| `POST /components` | Configure component checks |
| `POST /components/:id/discover`, `/run` | Discover deployed stories / execute selected IDs |
| `GET /jobs/:id`, `POST /jobs/:id/cancel` | Poll or cancel execution |
| `POST /jobs/:id/approve-baseline` | Approve `{storyId,expectedBaselineVersion}` from retained evidence |
| `GET /jobs/:id/artifacts/:artifactId` | Workspace-scoped private PNG/diff |
| `GET /records/:id/events` | Retained execution/review events |

`POST /api/testing-services/receive/:inboxId` is separately authenticated by its HMAC envelope. It never accepts an unsigned delivery as a provider message.

References: [Storybook remote index testing](https://storybook.js.org/docs/writing-tests/integrations/test-runner), [Playwright network interception](https://playwright.dev/docs/network), [Hono request bodies](https://hono.dev/docs/api/request), [Prisma optimistic concurrency](https://www.prisma.io/docs/orm/v6/prisma-client/queries/transactions#optimistic-concurrency-control), [TOTP specification](https://www.rfc-editor.org/rfc/rfc6238).
