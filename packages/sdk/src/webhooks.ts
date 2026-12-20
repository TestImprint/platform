/**
 * Webhook signature verification and typed event parsing.
 *
 * TestImprint signs every generic webhook delivery with HMAC-SHA256 over the
 * raw body using the integration's secret. Use {@link verifyWebhookSignature}
 * to authenticate the request, then {@link parseWebhookEvent} to get a typed
 * payload.
 *
 * @example
 * ```ts
 * import { parseWebhookEvent } from "@testimprint/sdk/webhooks";
 *
 * app.post("/testimprint-hooks", express.raw({ type: "application/json" }), (req, res) => {
 *   try {
 *     const event = parseWebhookEvent({
 *       rawBody: req.body, // Buffer or string — the EXACT bytes sent
 *       signature: req.header("x-testimprint-signature") || "",
 *       secret: process.env.TESTIMPRINT_WEBHOOK_SECRET!,
 *     });
 *     if (event.event === "run.failed") {
 *       await pageOnCall(event.data.run.id, event.data.failedStep);
 *     }
 *     res.sendStatus(204);
 *   } catch (err) {
 *     res.sendStatus(401);
 *   }
 * });
 * ```
 */

import { createHmac, timingSafeEqual } from "node:crypto";

/* ── Event payload types ──────────────────────────────────────────────── */

export type WebhookEventName =
  | "run.completed"
  | "run.failed"
  | "heal.suggested"
  | "heal.approved"
  | "schedule.fired";

export type RunEventData = {
  run: {
    id: string;
    status: "passed" | "failed" | "error";
    targetUrl: string;
    environment: string;
    browser: string;
    duration: number | null;
    createdAt: string;
    finishedAt: string | null;
  };
  flow: { id: string; name: string; source: string };
  suite: { id: string; name: string } | null;
  failedStep: {
    stepIndex: number;
    action: string;
    selector: string;
    errorMessage: string | null;
  } | null;
};

export type HealEventData = {
  healId: string;
  runId: string;
  flowId: string;
  flowName: string;
  stepIndex: number;
  originalSelector: string;
  suggestedSelector: string;
  confidence: number;
  status: string;
};

export type ScheduleEventData = {
  scheduleId: string;
  scheduleName: string | null;
  suiteId: string;
  suiteName: string;
  targetUrl: string;
  environment: string;
  browser: string;
  runIds: string[];
};

export type WebhookEvent =
  | { deliveryId: string; timestamp: string; event: "run.completed"; data: RunEventData }
  | { deliveryId: string; timestamp: string; event: "run.failed"; data: RunEventData }
  | { deliveryId: string; timestamp: string; event: "heal.suggested"; data: HealEventData }
  | { deliveryId: string; timestamp: string; event: "heal.approved"; data: HealEventData }
  | { deliveryId: string; timestamp: string; event: "schedule.fired"; data: ScheduleEventData };

/* ── Verification ─────────────────────────────────────────────────────── */

export class WebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookSignatureError";
  }
}

function toBuffer(input: string | Buffer | Uint8Array): Buffer {
  if (typeof input === "string") return Buffer.from(input, "utf8");
  if (input instanceof Buffer) return input;
  return Buffer.from(input);
}

/**
 * Verify a TestImprint webhook signature. Constant-time comparison; safe
 * against timing attacks. Returns `true` on match, `false` on mismatch.
 *
 * `signature` should be the full header value, e.g. `sha256=<hex>`.
 */
export function verifyWebhookSignature(opts: {
  rawBody: string | Buffer | Uint8Array;
  signature: string;
  secret: string;
}): boolean {
  if (!opts.signature?.startsWith("sha256=")) return false;
  const expected =
    "sha256=" +
    createHmac("sha256", opts.secret).update(toBuffer(opts.rawBody)).digest("hex");
  if (opts.signature.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(opts.signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

/**
 * Verify the signature AND parse the body. Throws {@link WebhookSignatureError}
 * if the signature is invalid; throws on JSON parse error otherwise. Returns
 * a discriminated-union event you can switch on.
 */
export function parseWebhookEvent(opts: {
  rawBody: string | Buffer | Uint8Array;
  signature: string;
  secret: string;
}): WebhookEvent {
  if (!verifyWebhookSignature(opts)) {
    throw new WebhookSignatureError("Webhook signature verification failed");
  }
  const text = typeof opts.rawBody === "string" ? opts.rawBody : toBuffer(opts.rawBody).toString("utf8");
  return JSON.parse(text) as WebhookEvent;
}
