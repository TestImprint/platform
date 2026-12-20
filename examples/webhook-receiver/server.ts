/**
 * TestImprint webhook receiver — verifies signatures, narrows events by type,
 * and pulls the full run detail via the SDK on failures so the operator
 * gets actionable context without an extra dashboard click.
 *
 * Required env vars:
 *   TESTIMPRINT_API_KEY            Bearer token for fetching run details (qvk_...)
 *   TESTIMPRINT_WEBHOOK_SECRET     The integration secret (qvi_...) shown ONCE
 *                               when the integration was created.
 *
 * Optional:
 *   TESTIMPRINT_API_URL            Defaults to http://localhost:3001
 *   PORT                        Defaults to 4000
 *
 * Run with:
 *   npm install
 *   TESTIMPRINT_API_KEY=qvk_... TESTIMPRINT_WEBHOOK_SECRET=qvi_... npm start
 *
 * Then point a TestImprint integration at http://your-host:4000/webhook.
 */

import express from "express";
import { TestImprintClient } from "@testimprint/sdk";
import {
  parseWebhookEvent,
  WebhookSignatureError,
} from "@testimprint/sdk/webhooks";

const PORT = Number(process.env.PORT) || 4000;
const SECRET = process.env.TESTIMPRINT_WEBHOOK_SECRET;
if (!SECRET) {
  console.error("Missing TESTIMPRINT_WEBHOOK_SECRET. Get this from the integration's create response.");
  process.exit(1);
}

const client = new TestImprintClient({
  apiKey: process.env.TESTIMPRINT_API_KEY,
});

const app = express();

/**
 * IMPORTANT: capture the raw body BEFORE JSON parsing. The HMAC signature is
 * over the exact bytes TestImprint sent; if Express's json() middleware
 * stringifies + reparses, whitespace differences will break verification.
 */
app.post(
  "/webhook",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    const signature = req.header("x-testimprint-signature");
    const deliveryId = req.header("x-testimprint-delivery");

    if (!signature) {
      return res.status(400).json({ error: "Missing X-TestImprint-Signature header" });
    }

    let event;
    try {
      event = parseWebhookEvent({
        rawBody: req.body, // Buffer, exactly as sent
        signature,
        secret: SECRET,
      });
    } catch (err) {
      if (err instanceof WebhookSignatureError) {
        return res.status(401).json({ error: "Invalid signature" });
      }
      return res.status(400).json({ error: "Could not parse body as JSON" });
    }

    console.log(`\n→ ${event.event} · delivery=${deliveryId}`);

    // Discriminated union — TypeScript narrows event.data based on event.event.
    switch (event.event) {
      case "run.completed":
        console.log(
          `  ${event.data.flow.name}: ${event.data.run.status}` +
            (event.data.run.duration ? ` (${event.data.run.duration}ms)` : ""),
        );
        break;

      case "run.failed":
        console.log(
          `  ❌ ${event.data.flow.name} failed against ${event.data.run.environment}`,
        );
        if (event.data.failedStep) {
          console.log(
            `     step #${event.data.failedStep.stepIndex} ` +
              `${event.data.failedStep.action} ${event.data.failedStep.selector}`,
          );
          if (event.data.failedStep.errorMessage) {
            console.log(`     error: ${event.data.failedStep.errorMessage.slice(0, 140)}`);
          }
        }
        // Pull the full run via the SDK for richer triage context.
        // This is where the SDK shines: handler stays tiny, types stay tight.
        try {
          const detail = await client.runs.get(event.data.run.id);
          console.log(`     ${detail.stepResults?.length ?? 0} step results captured`);
          // In a real integration, post this to Slack / PagerDuty / your bug tracker:
          // await postToSlack(formatFailureMessage(detail));
        } catch (err) {
          console.warn(`     (could not fetch run detail: ${err instanceof Error ? err.message : err})`);
        }
        break;

      case "heal.suggested":
        console.log(
          `  💡 ${event.data.flowName}: ${event.data.originalSelector} → ${event.data.suggestedSelector} ` +
            `(confidence ${(event.data.confidence * 100).toFixed(0)}%)`,
        );
        break;

      case "heal.approved":
        console.log(`  ✅ Heal approved for ${event.data.flowName}`);
        break;

      case "schedule.fired":
        console.log(
          `  ⏰ Schedule "${event.data.scheduleName ?? event.data.scheduleId}" fired ` +
            `(${event.data.runIds.length} runs dispatched against ${event.data.environment})`,
        );
        break;
    }

    // Always 204 once we've accepted the event. Returning 200/204 quickly
    // matters because TestImprint's delivery has a 5-second timeout.
    res.status(204).end();
  },
);

app.get("/health", (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`Webhook receiver listening on http://localhost:${PORT}/webhook`);
  console.log(`(Health: http://localhost:${PORT}/health)`);
});
