# Managed test data and authentication

**Test data & selection** manages data factories, exclusive test accounts, encrypted browser sessions, and the cleanup ledger. Static JSON/CSV datasets still define matrix input rows; managed factories create fresh values and resources for each execution.

## Data factories

A factory defines generated variables plus API setup/cleanup actions. Supported generators are `uuid`, `email`, `sequence` (a unique run reference with an optional prefix), and `literal`. Mark a literal or generated value `secret:true` when it must be redacted from evidence. Credentials and all frozen factory requests are encrypted with `ENVIRONMENT_SECRET_KEY`. Sensitive request headers, query values, and JSON fields must reference account, secret-factory, or environment variables rather than embed literal credentials.

```json
{
  "name": "Checkout customers",
  "definition": {
    "variables": {
      "CUSTOMER_ID": { "kind": "uuid" },
      "CUSTOMER_EMAIL": { "kind": "email", "prefix": "checkout", "domain": "example.test" }
    },
    "setupActions": [{
      "method": "POST",
      "url": "https://staging.example.com/test/customers",
      "headers": { "Authorization": "Bearer {{TEST_API_TOKEN}}", "Idempotency-Key": "{{RUN_UNIQUE}}" },
      "body": "{\"id\":\"{{CUSTOMER_ID}}\",\"email\":\"{{CUSTOMER_EMAIL}}\"}",
      "assertions": { "status": 201 }
    }],
    "cleanupActions": [{
      "method": "DELETE",
      "url": "https://staging.example.com/test/customers/{{CUSTOMER_ID}}",
      "headers": { "Authorization": "Bearer {{TEST_API_TOKEN}}" },
      "assertions": { "status": [204, 404] }
    }]
  }
}
```

Actions use the existing API request-step format, including assertions and response captures. Variables are available to browser, API, and mobile steps. `RUN_ID` identifies the execution; `RUN_UNIQUE` is generated once for its durable data lease. Environment variables load first, then scalar dataset/caller parameters, then reserved run identifiers. Factories and pooled accounts cannot overwrite an existing variable name. Combined variables are limited to 200 names and the encrypted runtime context to 2MB.

Setup actions are journaled before execution and acknowledged after each result. A request with an uncertain outcome is never automatically replayed. Use a generated ID in both setup and cleanup so cleanup still knows what to remove if a worker disappears before a response capture is saved. Use an idempotency header only when the target API actually honors it.

Factory configuration is frozen when the queue reserves execution resources. Re-reading the same active data lease returns its original generated values and actions; it does not create another resource set. Retries have their own run IDs and fresh data leases.

## Exclusive test accounts

Create an account pool with reset API actions, then add named accounts and encrypted variable maps such as `{"USERNAME":"test-customer","PASSWORD":"..."}`. Credentials are never returned by account lists. Each account has one run owner; all requested pools must have a clean account or the run waits without taking a worker slot. Unrelated queue work can proceed.

Accounts move through `ready`, `leased`, and `reset_pending`. Reset actions run during cleanup on success, assertion failure, cancellation, and recoverable worker loss. The account becomes `ready` only after reset is confirmed. An account with no configured reset action remains `reset_pending` after use until an administrator resets it externally and clicks **Confirm manual reset**. A dirty or expired account is never silently leased to another run.

## Reusable browser authentication

Session profiles accept a Playwright storage-state object with `cookies` and `origins`/`localStorage`; paths to files are not accepted. State is limited to 1MB, encrypted on the server, and delivered only to the authorized execution worker. Public APIs show profile names and allowed origins, not cookies or storage values.

Declare exact allowed HTTP(S) origins, such as `https://staging.example.com`. Every stored origin and cookie domain must fit that allowlist, and the run target must use one of the allowed origins. Stored state is not proof that a login is still valid; include an authenticated-page assertion in the flow. Use browser/PW-compatible targets for reusable browser state; native Appium apps do not use Playwright cookies/local storage.

## Dispatch

The flow and suite run forms include **Managed test data & authentication**. Programmatic dispatch preserves the reserved namespace:

```json
{
  "targetUrl": "https://staging.example.com",
  "parameters": {
    "TENANT": "preview-42",
    "__testimprint": {
      "managedData": {
        "factoryIds": ["factory-id"],
        "accountPoolIds": ["pool-id"],
        "sessionProfileId": "profile-id"
      }
    }
  }
}
```

For a suite matrix, place `parameters` inside `executionConfig` (or save them in the suite profile). Selectors, input values, and API requests can reference generated or account variables through `{{NAME}}`. Keep credentials in account pools or environment secrets rather than ordinary dispatch parameters.

## Cleanup and recovery

The database stores an encrypted context and a per-action setup/cleanup ledger. Run data/account leases last 90 seconds and renew with worker activity. Cleanup workers use separate fenced claims; stale owners cannot acknowledge actions or release someone else's accounts.

Normal execution uses a separate bounded cleanup signal so a failed or cancelled test still attempts cleanup. Expired workers finalize without replaying setup and queue durable cleanup. Central cleanup uses the public-target API boundary. Private cleanup waits for its original enrolled connector, which can access the private target. Cleanup errors keep accounts unavailable.

An interrupted/failed cleanup action with `POST` or `PATCH` is not automatically replayed unless it includes an explicit idempotency header. It becomes **failed** for inspection. Safe HTTP methods (`GET`, `HEAD`, `PUT`, `DELETE`, `OPTIONS`) and requests with an idempotency header can retry with backoff, up to five claims. After inspecting uncertain effects, an administrator can choose **Retry cleanup**; that is explicit authorization to rerun unfinished cleanup actions. Already successful actions remain skipped.

The cleanup ledger shows the originating run, completed actions, attempts, next retry, and redacted errors. Flow deletion is blocked while any run still has unreleased managed data, preserving the cleanup record. Keep `ENVIRONMENT_SECRET_KEY` with backups; losing it makes encrypted credentials and cleanup contexts unreadable.

## API

Reads require `read`. Configuration and manual cleanup/reset operations require an owner/admin role and the `admin` API key scope.

| Endpoint | Purpose |
| --- | --- |
| `GET/POST /api/data-lifecycle/factories` | List/create encrypted factory definitions |
| `PATCH/DELETE /api/data-lifecycle/factories/:id` | Replace/pause or remove a factory |
| `GET/POST /api/data-lifecycle/pools` | List/create account pools |
| `PATCH/DELETE /api/data-lifecycle/pools/:id` | Configure reset actions or remove an unleased pool |
| `POST /api/data-lifecycle/accounts` | Store `{poolId,name,variables,enabled?}` encrypted |
| `DELETE /api/data-lifecycle/accounts/:id` | Remove an unleased account |
| `POST /api/data-lifecycle/accounts/:id/confirm-reset` | Confirm a manual reset when no cleanup owner remains |
| `GET/POST /api/data-lifecycle/sessions` | List metadata/create encrypted storage state |
| `PATCH/DELETE /api/data-lifecycle/sessions/:id` | Replace or remove a session profile |
| `GET /api/data-lifecycle/leases` | Latest 100 redacted cleanup ledger records |
| `POST /api/data-lifecycle/leases/:id/retry-cleanup` | Explicitly retry unfinished cleanup after inspection |

Connector endpoints require the enrolled bearer token and are scoped to its workspace/location: `POST /api/connectors/data-lifecycle/jobs/:runId/action`, `POST /jobs/:runId/cleanup`, `POST /cleanup/claim`, and `POST /cleanup/:id/complete`. Job data and task claims contain decrypted secrets only for the trusted worker. Do not log those payloads.
