import { postJsonSafely } from "./outbound-http";
import { notificationLabel, targetOrigin } from "./events/redact";

// Direct schedule and runner callbacks bypass the integration outbox.
// Construct their payloads explicitly so new run fields stay private by default.
function callbackBody(payload: Record<string, unknown>) {
  const { event, suiteId, scheduleId, timestamp } = payload;
  const label = (value: unknown) => typeof value === "string" ? notificationLabel(value) : undefined;
  const suiteName = label(payload.suiteName);
  if (event === "suite.run.dispatch_failed") {
    return { event, suiteId, scheduleId, timestamp, suiteName, message: "Suite dispatch failed" };
  }
  const common = {
    event, suiteId, triggerSource: payload.triggerSource, browser: label(payload.browser),
    environment: label(payload.environment), targetUrl: targetOrigin(String(payload.targetUrl)),
  };
  if (event === "run.completed") {
    const { runId, flowId, suiteScheduleId, status, duration, finishedAt } = payload;
    return { ...common, runId, flowId, suiteScheduleId, status, duration, finishedAt };
  }
  if (event === "suite.run.started" && Array.isArray(payload.runs)) {
    const { runCount, executionMode, privateLocationId } = payload;
    const runs = payload.runs.map(({ id, flowId, matrixKey }) => ({ id, flowId, matrixKey: label(matrixKey) }));
    return { ...common, scheduleId, timestamp, suiteName, runCount, runs, executionMode, privateLocationId };
  }
  throw new Error("Unknown direct webhook event");
}

export async function postWebhookJson(
  webhookUrl: string,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    const res = await postJsonSafely(webhookUrl, JSON.stringify(callbackBody(payload)));
    if (!res.ok) {
      console.warn(
        `[webhook] ${res.status} while posting to the configured endpoint`,
      );
    }
  } catch {
    console.error("[webhook] delivery failed");
  }
}
