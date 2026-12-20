# TestImprint Webhook Receiver (example)

A small Express server that uses [`@testimprint/sdk`](../../packages/sdk) to:

1. Verify HMAC-SHA256 signatures on every delivery (constant-time comparison).
2. Parse the body into a TypeScript discriminated union — `event.event` narrows `event.data` automatically.
3. For `run.failed` events, fetch the full run detail via the SDK so the handler has rich context for downstream alerting.

## What it shows

- The exact raw-body handling Express needs to keep HMAC verification working (`express.raw({ type: "application/json" })`).
- Type-safe routing via `switch (event.event)` — TypeScript narrows `event.data` to `RunEventData`, `HealEventData`, or `ScheduleEventData` automatically.
- The SDK as the natural escape hatch: when the webhook payload doesn't have everything you need, one typed call (`client.runs.get(id)`) gives you the full picture.

## Run it

```bash
cd examples/webhook-receiver
npm install
TESTIMPRINT_API_KEY=qvk_...           \
TESTIMPRINT_WEBHOOK_SECRET=qvi_...    \
npm start
```

Then in the TestImprint dashboard create a Generic webhook integration pointing at:

```
http://your-host:4000/webhook
```

(Use a tunnel like `ngrok http 4000` if your dashboard is hosted and your laptop isn't reachable.)

The integration secret (`qvi_...`) is shown ONLY when you create the integration — paste it into `TESTIMPRINT_WEBHOOK_SECRET` immediately.

## Test without the dashboard

Use the SDK + Node's crypto to fake a delivery and confirm verification works:

```bash
node -e '
import("@testimprint/sdk/webhooks").then(({ verifyWebhookSignature }) => {
  import("node:crypto").then(({ createHmac }) => {
    const body = JSON.stringify({ deliveryId: "dlv_x", timestamp: new Date().toISOString(), event: "run.completed", data: {} });
    const sig = "sha256=" + createHmac("sha256", "your-secret").update(body).digest("hex");
    console.log("ok:", verifyWebhookSignature({ rawBody: body, signature: sig, secret: "your-secret" }));
  });
});
'
```

## Output

When deliveries arrive you'll see:

```text
→ run.completed · delivery=dlv_a1b2c3
  Login flow: passed (4321ms)

→ run.failed · delivery=dlv_d4e5f6
  ❌ Checkout flow failed against staging
     step #2 click button[type='submit']
     error: Timeout 5000ms exceeded waiting for selector "button[type='submit']"
     12 step results captured

→ heal.suggested · delivery=dlv_g7h8i9
  💡 Checkout flow: button[type='submit'] → [data-testid='submit-btn'] (confidence 92%)
```

## What to extend

Replace the `console.log` branches with calls into your stack:

- `run.failed` → page on-call via PagerDuty Events API
- `heal.suggested` → post to a Slack channel for review
- `schedule.fired` → kick off a downstream synthetic monitor
