# Integrations

## Workspace AI providers

1. Select the intended workspace. Open **Settings → AI providers** with **Manage integrations** permission. Owners and admins have this permission by default.
2. Choose **Anthropic**, **OpenAI**, **OpenRouter** or **DeepSeek**. Paste a key from that provider into **API key**. The **API Keys** tab creates keys for the TestImprint API itself.
3. Use the suggested model ID or enter one your provider account can use. OpenRouter expects a publisher and model, such as `openai/gpt-4o-mini`. Choose a model that supports structured responses and tool calls for browser generation.
4. Optionally select **Test connection**. This sends a small sample prompt without workspace content and may incur a charge. It checks the model's structured response. Individual features such as browser tool calls may have additional requirements.
5. Leave automatic analysis off for manual requests only, or enable **Allow automatic failure analysis and selector healing during runs**. Select **Save and activate**.

The active provider serves AI case generation, refinement, duplicate detection, flow generation and coaching, assertion and selector suggestions, and failure analysis. Relevant prompts, page content, steps or results may be sent to the selected provider. Use test data suitable for that provider and review its retention and billing policies. If you use OpenRouter, its routing can involve another model provider.

Each workspace can save a separate encrypted key and model per provider. Saving a provider switches future requests without restarting TestImprint. Saved keys stay hidden. Leave the key blank to reuse it for the same provider, or paste a replacement to rotate it. **Remove key** deletes the stored value and turns off AI if the provider was active. Revoke the old key in the provider account as needed.

**Turn off workspace AI** keeps the saved keys and blocks new AI requests. **Use server defaults** restores operator configuration, including its automatic behavior. A provider error never switches a configured workspace to a different vendor.

## Notifications

### What leaves the workspace

Starting with 0.2.4, notification targets include only the HTTP or HTTPS origin, such as `https://shop.example`. Direct run and schedule callbacks follow the same rule. Selectors and raw failure messages are redacted in integration events. Performance and accessibility reports include summary values. Open the run in TestImprint for detailed evidence.

If a receiver previously used a URL path or a failure message for routing, switch it to stable run, flow or suite IDs. These restrictions also apply to older events when the outbox retries them. Keep secrets out of test names, branch names and other labels. Filtering catches recognizable credential patterns only.

### Choosing a destination

Integrations are how TestImprint notifies the outside world when things happen - runs complete, runs fail, heals get suggested, schedules fire. Each integration subscribes to a set of events and posts a payload to a configured destination when those events occur.

The following destinations are supported: `slack`, `discord`, `pagerduty`, `email`, `github` (posts Check Runs on commits — see the dedicated [GitHub Checks](github-checks) guide), and `generic` (HMAC-signed webhook).

## Common settings

Every integration has:

- **Name** - a label, e.g. "Engineering Slack"
- **Type** - one of the five above
- **URL** - webhook URL, PagerDuty routing key, or email address
- **Events** - which events to fire on
- **Enabled** - toggle off without deleting

When created, the integration also gets a **secret** (`qvi_...`) for HMAC signing - see [Generic webhooks](#generic-webhooks).

The list of supported events is at `GET /api/integrations/events` - see [Events](events) for the catalog.

## Slack

Get a Slack incoming-webhook URL from the Slack app you want to post to (Apps → Incoming Webhooks → Add to channel). Paste it into the integration URL field.

Posts arrive as a Block Kit message with:

- A status header (`✅ Run passed`, `❌ Run failed`, etc.) using channel-appropriate colors
- The flow name and target environment
- A direct link to the run in TestImprint
- For failures, the step number and action when available

Slack doesn't verify the HMAC signature - TestImprint still sends one for consistency, but Slack just ignores it.

## Discord

Get a Discord webhook URL from the channel settings (Edit Channel → Integrations → Webhooks → New webhook). Paste it into the integration URL field.

Posts arrive as a Discord embed with similar structure to the Slack message - title, fields, and a link to the run.

## PagerDuty

Get an Events API v2 routing key from your PagerDuty service (Service → Integrations → Add integration → Events API v2). Paste the routing key (not a URL) into the URL field.

TestImprint posts to PagerDuty's fixed `/v2/enqueue` endpoint with:

- `event_action: trigger` for `run.failed` events
- `event_action: resolve` for subsequent `run.completed` events on the same flow (so an incident auto-resolves when the next run passes)

This works as a true alerting integration - page on failure, auto-resolve on next pass.

## Email

Set the integration URL to an email address. Email integrations require `RESEND_API_KEY` set on the server (TestImprint uses Resend for delivery).

You'll receive nicely-formatted HTML emails on subscribed events. Set `EMAIL_FROM` (e.g. `TestImprint <noreply@yourdomain.com>`) on the server to control the sender. The default works for development with Resend's `onboarding@resend.dev` sender.

## Generic webhooks

The most flexible integration: HMAC-signed POST to any HTTPS URL of your choice.

Each delivery includes:

- `Content-Type: application/json`
- `X-TestImprint-Event: run.completed` (or whatever event)
- `X-TestImprint-Delivery: dlv_...` (unique delivery id)
- `X-TestImprint-Signature: sha256=...` (HMAC-SHA256 over the raw body, hex-encoded)
- `User-Agent: testimprint-webhooks/1.0`

The body is JSON with shape `{deliveryId, timestamp, event, data}`. See [Events](events) for the per-event `data` schema.

### Verifying signatures

In your receiver, recompute the HMAC and compare in constant time:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(req, secret) {
  const sig = req.headers["x-testimprint-signature"];
  if (!sig?.startsWith("sha256=")) return false;
  const expected = "sha256=" + createHmac("sha256", secret)
    .update(req.rawBody)
    .digest("hex");
  // both must be the same length for timingSafeEqual
  if (sig.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}
```

The secret is the one shown when the integration was created - you can rotate it by recreating the integration.

### Test deliveries

Click **Send test** on any integration to fire a synthetic `run.completed` payload. The test uses fixture data so receivers see realistic shape without affecting your real run history.

Test deliveries appear in the **Deliveries** log alongside real ones, with a `200`/`failed` status, the response body (truncated to 500 chars), and any error message.

## Delivery log and retries

Every delivery (real or test) writes a row to `IntegrationDelivery` with:

- `event`
- `statusCode` (HTTP response code)
- `responseBody` (first 500 chars)
- `errorMessage` (if any)
- `durationMs`
- `createdAt`

The integration row also tracks `lastDeliveryAt` and `lastDeliveryStatus` (`ok` / `failed`) for at-a-glance status.

Workspace integrations use an encrypted outbox. After eight unsuccessful attempts, the outbox marks the event as dead. Check the delivery log, correct the destination and replay the event. Direct run and schedule callbacks are separate, single-attempt deliveries.

The delivery log is capped at 100 rows per integration and pruned automatically.

## Email-specific gotcha

Email integrations expect a plain email address (e.g. `oncall@example.com`), not a URL. The validator catches this on create and update - you'll get an error if the URL field doesn't look like an email.

## API

- `GET /api/integrations`, `POST /api/integrations` (returns secret once)
- `PATCH /api/integrations/:id`, `DELETE /api/integrations/:id`
- `POST /api/integrations/:id/test` - send synthetic ping
- `GET /api/integrations/:id/deliveries?limit=N` - recent deliveries
- `GET /api/integrations/events` - event catalog

See [API reference](api-reference) for full schemas.
