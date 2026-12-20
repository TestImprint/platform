import { createHmac, randomBytes } from "crypto";
import { Resend } from "resend";
import { prisma } from "../db";
import { postJsonSafely } from "../outbound-http";
import {
  formatPayload,
  formatEmail,
  formatGitHubCheckRun,
  PAGERDUTY_ENDPOINT,
} from "./formatters";
import { safeJson } from "../quality-intelligence";
import type { QualityVerdict } from "../quality-verdict";
import { getQualityVerdict } from "../quality-verdict";
import { githubRequest } from "../github-app";
import { enqueueIntegration, drainIntegrationOutbox } from "../platform-outbox";

/**
 * Outbound webhook emitter.
 *
 * For each event, looks up enabled integrations subscribed to it (per-user),
 * fires non-blocking POSTs with HMAC signatures, and writes a delivery log row.
 *
 * Durable: encrypted outbox, leased attempts, backoff, and dead-letter replay. Failed deliveries
 * surface in the per-integration delivery log so users can investigate.
 */

export const EVENT_NAMES = [
  "run.completed",
  "run.failed",
  "heal.suggested",
  "heal.approved",
  "schedule.fired",
] as const;

export type EventName = (typeof EVENT_NAMES)[number];

export type EventPayload =
  | {
      event: "run.completed" | "run.failed";
      data: {
        run: {
          id: string;
          status: string;
          targetUrl: string;
          environment: string;
          browser: string;
          duration: number | null;
          createdAt: string;
          finishedAt: string | null;
          branch?: string | null;
          visualReviewStatus?: string;
          quarantined?: boolean;
          metrics?: Record<string, unknown>;
          accessibility?: Record<string, unknown>;
          failureCluster?: { id: string; title: string; category: string } | null;
          qualityVerdict?: QualityVerdict;
        };
        flow: { id: string; name: string; source: string };
        suite: { id: string; name: string } | null;
        failedStep?: {
          stepIndex: number;
          action: string;
          selector: string;
          errorMessage: string | null;
        } | null;
        // CI metadata, populated when the run was launched from a GitHub
        // Action so the GitHub-typed integration can post a Check Run
        // back against the right commit.
        ci?: {
          commitSha: string;
          repoSlug: string; // "owner/name"
        } | null;
      };
    }
  | {
      event: "heal.suggested" | "heal.approved";
      data: {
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
    }
  | {
      event: "schedule.fired";
      data: {
        scheduleId: string;
        scheduleName: string | null;
        suiteId: string;
        suiteName: string;
        targetUrl: string;
        environment: string;
        browser: string;
        runIds: string[];
      };
    };

const REQUEST_TIMEOUT_MS = 5000;
const DELIVERY_LOG_LIMIT = 100;

export function generateSecret(): string {
  return `qvi_${randomBytes(24).toString("hex")}`;
}

export function signPayload(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/**
 * Emit an event to all enabled integrations in this workspace that subscribe to it.
 *
 * Returns a Promise that resolves when all deliveries complete (or fail). Long-
 * running server callers can discard the Promise to fire-and-forget; detached
 * child processes (e.g. `execute.ts`) should await before exiting, otherwise
 * the deliveries never finish.
 */
export function emit(workspaceId: string, payload: EventPayload): Promise<void> {
  return deliverToSubscribers(workspaceId, payload).catch((err) => {
    console.error("[events] delivery error:", err);
  });
}

async function deliverToSubscribers(workspaceId: string, payload: EventPayload) {
  const [integrations, policies] = await Promise.all([
    prisma.integration.findMany({ where: { workspaceId, enabled: true } }),
    prisma.notificationPolicy.findMany({ where: { workspaceId, enabled: true } }),
  ]);

  const matchingPolicies = policies.filter((policy) => {
    const eventNames = safeJson<string[]>(policy.eventNames, []);
    if (eventNames.length > 0 && !eventNames.includes(payload.event)) return false;
    if (payload.event === "run.completed" || payload.event === "run.failed") {
      const statuses = safeJson<string[]>(policy.statuses, []);
      const environments = safeJson<string[]>(policy.environments, []);
      const branches = safeJson<string[]>(policy.branches, []);
      if (statuses.length > 0 && !statuses.includes(payload.data.run.status)) return false;
      if (environments.length > 0 && !environments.includes(payload.data.run.environment)) return false;
      if (branches.length > 0 && !branches.includes(payload.data.run.branch ?? "")) return false;
    }
    const severityRank = payload.event === "run.failed"
      ? 3
      : payload.event === "heal.suggested"
        ? 2
        : 1;
    const minimumRank = { low: 0, normal: 1, high: 2, critical: 3 }[
      policy.minimumSeverity as "low" | "normal" | "high" | "critical"
    ] ?? 1;
    return severityRank >= minimumRank;
  });

  await Promise.all(
    integrations
      .filter((integration) => {
        try {
          const subscribed = JSON.parse(integration.events) as string[];
          return Array.isArray(subscribed) && subscribed.includes(payload.event);
        } catch {
          return false;
        }
      })
      .filter((integration) => {
        if (policies.length === 0) return true;
        return matchingPolicies.some((policy) => {
          const ids = safeJson<string[]>(policy.integrationIds, []);
          return ids.length === 0 || ids.includes(integration.id);
        });
      })
      .map((integration) => enqueueIntegration(workspaceId, integration.id, payload)),
  );
  await drainIntegrationOutbox();
}

// Lazy-init Resend client so the server boots even when RESEND_API_KEY is missing
let resendClient: Resend | null = null;
function getResend(): Resend | null {
  if (!process.env.RESEND_API_KEY) return null;
  if (!resendClient) resendClient = new Resend(process.env.RESEND_API_KEY);
  return resendClient;
}

async function deliverEmail(
  integration: { id: string; type: string; url: string; secret: string },
  payload: EventPayload,
): Promise<{ ok: boolean; statusCode: number | null; responseBody: string | null; error: string | null }> {
  const resend = getResend();
  if (!resend) {
    return {
      ok: false,
      statusCode: null,
      responseBody: null,
      error:
        "Email service not configured - set RESEND_API_KEY in the server environment to enable email integrations.",
    };
  }

  const dashboardOrigin = process.env.PUBLIC_APP_URL ?? "http://localhost:5173";
  const fromAddress =
    process.env.EMAIL_FROM ?? "TestImprint <onboarding@resend.dev>";
  const { subject, html, text } = formatEmail(payload, dashboardOrigin);

  try {
    const result = await resend.emails.send({
      from: fromAddress,
      to: integration.url,
      subject,
      html,
      text,
    });
    if (result.error) {
      return {
        ok: false,
        statusCode: null,
        responseBody: null,
        error: result.error.message ?? String(result.error),
      };
    }
    return {
      ok: true,
      statusCode: 200,
      responseBody: result.data?.id ? `email-id: ${result.data.id}` : null,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: null,
      responseBody: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Post a GitHub Check Run for a finished TestImprint run.
 *
 * Skipped (returns ok=true with a `skipped: true` note) when the run has no
 * CI metadata or the integration has no repo configured — there's nothing
 * to attach a Check to. We mark these as ok so they don't fill the delivery
 * log with red rows; the operator sees the skip reason in `responseBody`.
 */
async function deliverGitHub(
  integration: { id: string; type: string; url: string; defaultRepo?: string | null },
  payload: EventPayload,
): Promise<{ ok: boolean; statusCode: number | null; responseBody: string | null; error: string | null }> {
  const dashboardOrigin = process.env.PUBLIC_APP_URL ?? "http://localhost:5173";
  const formatted = formatGitHubCheckRun(payload, dashboardOrigin);
  if (!formatted) {
    // run.failed re-fires the same data as run.completed, so we let the
    // run.completed delivery be authoritative and silently skip the duplicate.
    return {
      ok: true,
      statusCode: null,
      responseBody: `skipped: ${payload.event} not eligible for GitHub Check`,
      error: null,
    };
  }

  // Repo precedence: per-run ci.repoSlug, else integration default.
  const repoSlug = formatted.repoSlug || integration.defaultRepo || "";
  if (!repoSlug || !/^[^/\s]+\/[^/\s]+$/.test(repoSlug)) {
    return {
      ok: false,
      statusCode: null,
      responseBody: null,
      error: `Missing or invalid repo (expected "owner/name", got "${repoSlug}")`,
    };
  }

  try {
    if (payload.event !== "run.completed") throw new Error("Invalid Check event");
    const rootRunId = payload.data.run.qualityVerdict?.rootRunId ?? payload.data.run.id;
    const root = await prisma.run.findUnique({ where: { id: rootRunId }, select: { parameters: true, workspaceId: true } });
    if (!root) throw new Error("Check run no longer exists");
    const parameters = safeJson<Record<string, unknown>>(root.parameters, {});
    const saved = parameters.__githubChecks && typeof parameters.__githubChecks === "object"
      ? parameters.__githubChecks as Record<string, number> : {};
    const path = `/repos/${repoSlug.split("/").map(encodeURIComponent).join("/")}/check-runs`;
    let checkId = saved[integration.id];
    const patchBody = { ...formatted.body };
    delete patchBody.head_sha;
    if (Number.isSafeInteger(checkId) && checkId > 0) {
      await githubRequest(`${path}/${checkId}`, integration.url, "PATCH", patchBody);
    } else {
      const created = await githubRequest<{ id: number }>(path, integration.url, "POST", formatted.body);
      checkId = created.id;
      if (!Number.isSafeInteger(checkId) || checkId <= 0) throw new Error("GitHub did not return a Check ID");
      await prisma.$transaction(async (tx) => {
        const current = await tx.run.findUnique({ where: { id: rootRunId }, select: { parameters: true } });
        if (!current) return;
        const values = safeJson<Record<string, unknown>>(current.parameters, {});
        const checks = values.__githubChecks && typeof values.__githubChecks === "object" ? values.__githubChecks : {};
        await tx.run.update({ where: { id: rootRunId }, data: { parameters: JSON.stringify({ ...values, __githubChecks: { ...checks, [integration.id]: checkId } }) } });
      });
    }
    // A retry may finish while the Check is being created; refresh before returning.
    const latest = await getQualityVerdict(root.workspaceId, rootRunId);
    if (latest && JSON.stringify(latest) !== JSON.stringify(payload.data.run.qualityVerdict)) {
      const refreshed = formatGitHubCheckRun({ ...payload, data: { ...payload.data, run: { ...payload.data.run, qualityVerdict: latest } } }, dashboardOrigin);
      if (refreshed) {
        const update = { ...refreshed.body };
        delete update.head_sha;
        await githubRequest(`${path}/${checkId}`, integration.url, "PATCH", update);
      }
    }
    return { ok: true, statusCode: 200, responseBody: JSON.stringify({ checkRunId: checkId }), error: null };
  } catch (err) {
    return {
      ok: false,
      statusCode: null,
      responseBody: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function deliver(
  integration: {
    id: string;
    type: string;
    url: string;
    secret: string;
    defaultRepo?: string | null;
  },
  payload: EventPayload,
  stableDeliveryId?: string,
): Promise<{ ok: boolean; statusCode: number | null; error: string | null; durationMs: number }> {
  const start = Date.now();

  // GitHub Check Run posts to api.github.com with a Bearer PAT.
  // Per-run ci.repoSlug overrides the integration's defaultRepo when provided.
  if (integration.type === "github") {
    const result = await deliverGitHub(integration, payload);
    const durationMs = Date.now() - start;
    await Promise.all([
      prisma.integrationDelivery
        .create({
          data: {
            integrationId: integration.id,
            event: payload.event,
            statusCode: result.statusCode,
            responseBody: result.responseBody,
            errorMessage: result.error,
            durationMs,
          },
        })
        .catch(() => {}),
      prisma.integration
        .update({
          where: { id: integration.id },
          data: {
            lastDeliveryAt: new Date(),
            lastDeliveryStatus: result.ok ? "ok" : "failed",
          },
        })
        .catch(() => {}),
      pruneOldDeliveries(integration.id).catch(() => {}),
    ]);
    return {
      ok: result.ok,
      statusCode: result.statusCode,
      error: result.error,
      durationMs,
    };
  }

  // Email is delivered via Resend's SDK, not HTTP POST - handle separately
  if (integration.type === "email") {
    const result = await deliverEmail(integration, payload);
    const durationMs = Date.now() - start;
    await Promise.all([
      prisma.integrationDelivery
        .create({
          data: {
            integrationId: integration.id,
            event: payload.event,
            statusCode: result.statusCode,
            responseBody: result.responseBody,
            errorMessage: result.error,
            durationMs,
          },
        })
        .catch(() => {}),
      prisma.integration
        .update({
          where: { id: integration.id },
          data: {
            lastDeliveryAt: new Date(),
            lastDeliveryStatus: result.ok ? "ok" : "failed",
          },
        })
        .catch(() => {}),
      pruneOldDeliveries(integration.id).catch(() => {}),
    ]);
    return {
      ok: result.ok,
      statusCode: result.statusCode,
      error: result.error,
      durationMs,
    };
  }

  const deliveryId = stableDeliveryId || `dlv_${randomBytes(12).toString("hex")}`;
  const formatted = formatPayload(integration.type, payload);

  // PagerDuty uses a fixed endpoint and injects routing_key from integration.url
  const isPagerDuty = integration.type === "pagerduty";
  const targetUrl = isPagerDuty ? PAGERDUTY_ENDPOINT : integration.url;
  const finalPayload = isPagerDuty
    ? { ...formatted, routing_key: integration.url }
    : { deliveryId, timestamp: new Date().toISOString(), ...formatted };
  const body = JSON.stringify(finalPayload);

  // HMAC signature is meaningful for `generic` receivers verifying authenticity.
  // Slack/Discord/PagerDuty don't verify it; we still send it for consistency on the generic path.
  const signature = signPayload(integration.secret, body);

  let statusCode: number | null = null;
  let responseBody: string | null = null;
  let error: string | null = null;

  try {
    const res = await postJsonSafely(targetUrl, body, {
      timeoutMs: REQUEST_TIMEOUT_MS,
      headers: {
        "X-TestImprint-Event": payload.event,
        "X-TestImprint-Delivery": deliveryId,
        "Idempotency-Key": deliveryId,
        "X-TestImprint-Signature": signature,
        "User-Agent": "testimprint-webhooks/1.0",
      },
    });
    statusCode = res.status;
    responseBody = res.body;
    if (!res.ok) error = `HTTP ${res.status}`;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const durationMs = Date.now() - start;
  const ok = error === null;

  // Write delivery log + update integration in parallel; ignore failures
  await Promise.all([
    prisma.integrationDelivery
      .create({
        data: {
          integrationId: integration.id,
          event: payload.event,
          statusCode,
          responseBody,
          errorMessage: error,
          durationMs,
        },
      })
      .catch(() => {}),
    prisma.integration
      .update({
        where: { id: integration.id },
        data: {
          lastDeliveryAt: new Date(),
          lastDeliveryStatus: ok ? "ok" : "failed",
        },
      })
      .catch(() => {}),
    pruneOldDeliveries(integration.id).catch(() => {}),
  ]);

  return { ok, statusCode, error, durationMs };
}

/**
 * Keep only the most recent DELIVERY_LOG_LIMIT rows per integration.
 * Cheap to do inline - typical workspaces won't accumulate enough rows
 * for this to matter, but it caps unbounded growth.
 */
async function pruneOldDeliveries(integrationId: string): Promise<void> {
  const count = await prisma.integrationDelivery.count({ where: { integrationId } });
  if (count <= DELIVERY_LOG_LIMIT) return;
  const toDelete = await prisma.integrationDelivery.findMany({
    where: { integrationId },
    orderBy: { createdAt: "desc" },
    skip: DELIVERY_LOG_LIMIT,
    select: { id: true },
  });
  if (toDelete.length === 0) return;
  await prisma.integrationDelivery.deleteMany({
    where: { id: { in: toDelete.map((d) => d.id) } },
  });
}
