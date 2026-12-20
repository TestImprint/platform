# Event catalog

Every webhook integration subscribes to one or more events. This page documents the full catalog with the payload schema for each.

You can fetch the live event names programmatically: `GET /api/integrations/events` returns `{events: [...]}`.

## Payload envelope

Generic webhooks (and any custom integration logic) receive a JSON body with this shape:

```jsonc
{
  "deliveryId": "dlv_a1b2c3...",      // unique per delivery
  "timestamp": "2026-04-28T15:00:00Z",
  "event": "run.completed",
  "data": { /* event-specific, see below */ }
}
```

Slack, Discord, and PagerDuty integrations get format-specific payloads (Block Kit, embeds, PagerDuty Events API v2 payloads) - see [Integrations](integrations) for those.

## Headers

Every delivery includes:

| Header                      | Purpose                                            |
|-----------------------------|----------------------------------------------------|
| `X-TestImprint-Event`          | Event name, e.g. `run.completed`                   |
| `X-TestImprint-Delivery`       | Unique delivery id (`dlv_...`)                     |
| `X-TestImprint-Signature`      | HMAC-SHA256 signature, format `sha256=<hex>`       |
| `User-Agent`                | `testimprint-webhooks/1.0`                            |
| `Content-Type`              | `application/json`                                 |

The signature is computed over the raw request body using the integration's secret. See [Integrations → verifying signatures](integrations#verifying-signatures).

## Events

### `run.completed`

Fires once for **every** terminal run, regardless of outcome. Use this if you want a single firehose of all run results.

```jsonc
{
  "event": "run.completed",
  "data": {
    "run": {
      "id": "cmoiq...",
      "status": "passed" | "failed" | "error",
      "targetUrl": "https://staging.example.com",
      "environment": "staging",
      "browser": "chromium",
      "duration": 4321,
      "createdAt": "2026-04-28T15:00:00Z",
      "finishedAt": "2026-04-28T15:00:04Z"
    },
    "flow": {
      "id": "flow_...",
      "name": "Login flow",
      "source": "web"
    },
    "suite": {
      "id": "suite_...",
      "name": "Smoke tests"
    } | null,
    "failedStep": {
      "stepIndex": 2,
      "action": "click",
      "selector": "button#submit",
      "errorMessage": "Timeout 5000ms..."
    } | null
  }
}
```

`failedStep` is only populated when the run is failed/errored.

### `run.failed`

Fires *in addition* to `run.completed` when the run's terminal status is `failed` or `error`. Subscribe to just `run.failed` if you only want to be alerted on bad outcomes - that's the default for PagerDuty integrations.

Same payload shape as `run.completed`.

### `heal.suggested`

Fires when a step fails during a run and TestImprint produces an AI-suggested replacement selector - regardless of whether the heal was applied during the run.

```jsonc
{
  "event": "heal.suggested",
  "data": {
    "healId": "heal_...",
    "runId": "run_...",
    "flowId": "flow_...",
    "flowName": "Login flow",
    "stepIndex": 2,
    "originalSelector": "button#submit",
    "suggestedSelector": "[data-testid='submit-btn']",
    "confidence": 0.92,
    "status": "pending"
  }
}
```

Use this for "PR notifications" - a Slack channel where teammates can review heal suggestions and click into them. The dashboard's healing queue shows the same pending suggestions.

### `heal.approved`

Fires when a workspace member approves a heal suggestion. The flow has been updated to use the new selector.

Same payload shape as `heal.suggested`, with `status: "approved"`.

Useful as an audit trail - write to a log channel so anyone can see who approved which selector change.

### `schedule.fired`

Fires whenever a [schedule](suites#schedules) dispatches its suite.

```jsonc
{
  "event": "schedule.fired",
  "data": {
    "scheduleId": "sched_...",
    "scheduleName": "Hourly smoke" | null,
    "suiteId": "suite_...",
    "suiteName": "Smoke tests",
    "targetUrl": "https://staging.example.com",
    "environment": "staging",
    "browser": "chromium",
    "runIds": ["run_a", "run_b", "run_c"]
  }
}
```

This fires *before* the runs themselves complete. Use it for "scheduled run started" notifications or for triggering downstream jobs that depend on this batch.

## Delivery semantics

- **At-most-once** - each event fires one delivery per integration. There is no automatic retry. If the receiving endpoint is down, the delivery is logged with an error and the event is not retried.
- **Best-effort ordering** - events are dispatched in roughly the order they happen, but no strict ordering guarantee is given (especially across integrations or across processes).
- **5 second timeout** - if your endpoint takes longer than 5s, the delivery is marked failed (the event still happened in TestImprint, the notification just didn't land).
- **No queue durability** - deliveries are attempted immediately when the event happens. If your TestImprint server restarts mid-delivery, that delivery is dropped.

For mission-critical alerting (PagerDuty), use the dedicated PagerDuty integration type which handles `event_action` (trigger/resolve) automatically.

## Inspecting deliveries

For every integration, `GET /api/integrations/:id/deliveries?limit=N` returns the most recent N deliveries (max 100, capped to 100 rows per integration in storage). Each row includes:

- `event`, `statusCode`, `responseBody` (truncated), `errorMessage`, `durationMs`, `createdAt`

This is the canonical place to debug "why didn't my webhook fire?" - failed deliveries show the full HTTP response.

## See also

- [Integrations](integrations) - how to set up each integration type
- [API reference](api-reference) - full schemas
- [Security](security) - HMAC signature verification
