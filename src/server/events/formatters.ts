import type { EventPayload } from "./emitter";

/**
 * Per-integration-type payload formatters.
 *
 * - `generic` keeps TestImprint's native shape; receivers get the full event +
 *   data object plus a deliveryId/timestamp envelope.
 * - `slack` produces an incoming-webhook payload (text + blocks).
 * - `discord` produces a webhook payload (content + embeds).
 * - `pagerduty` produces an Events API v2 payload (event_action: trigger).
 * - `github` is handled directly in deliver() because it needs custom
 *   URL + Authorization header — see `formatGitHubCheckRun()` below.
 */

export function formatPayload(type: string, payload: EventPayload): Record<string, unknown> {
  switch (type) {
    case "slack":
      return formatSlack(payload);
    case "discord":
      return formatDiscord(payload);
    case "pagerduty":
      return formatPagerDuty(payload);
    case "generic":
    default:
      return { event: payload.event, data: payload.data };
  }
}

/**
 * Build a GitHub Check Run create payload for a finished run.
 *
 * Returns null when the event isn't run.completed or when the payload has no
 * CI metadata — those cases shouldn't post a check at all (the integration
 * delivery layer treats null as a no-op).
 *
 * Reference: https://docs.github.com/rest/checks/runs#create-a-check-run
 */
export function formatGitHubCheckRun(
  payload: EventPayload,
  dashboardOrigin: string,
): { repoSlug: string; commitSha: string; body: Record<string, unknown> } | null {
  if (payload.event !== "run.completed") return null;
  const { run, flow, failedStep, ci } = payload.data;
  if (!ci) return null;

  const verdict = run.qualityVerdict;
  // Older event producers may omit a verdict; never publish an unverified green check.
  const passed = verdict?.status === "passed";
  const pending = !verdict?.terminal;
  const conclusion = passed ? "success" : "failure";

  const detailsUrl = `${dashboardOrigin.replace(/\/$/, "")}/dashboard/runs/${run.id}`;
  const durationStr =
    run.duration != null ? `${(run.duration / 1000).toFixed(1)}s` : "—";

  const summaryLines: string[] = [
    `**Status:** ${run.status}`,
    `**Quality gate:** ${verdict?.status ?? "pending"}`,
    ...(verdict?.reasons.length ? [`**Gate reasons:** ${verdict.reasons.join(", ")}`] : []),
    `**Environment:** ${run.environment}`,
    `**Browser:** ${run.browser}`,
    `**Duration:** ${durationStr}`,
    `**Target:** ${run.targetUrl}`,
  ];
  const metrics = run.metrics ?? {};
  const accessibility = run.accessibility ?? {};
  if (metrics.budgetPassed === false) summaryLines.push("**Performance budget:** failed");
  if (typeof accessibility.violationCount === "number") {
    summaryLines.push(`**Accessibility violations:** ${accessibility.violationCount}`);
  }
  if (run.visualReviewStatus === "pending") summaryLines.push("**Visual review:** pending");
  if (run.quarantined) summaryLines.push("**Flake policy:** quarantined");
  if (run.failureCluster) {
    summaryLines.push(`**Failure cluster:** ${run.failureCluster.title} (${run.failureCluster.category})`);
  }
  if (failedStep) {
    summaryLines.push(
      "",
      `### Failure`,
      `Step ${failedStep.stepIndex + 1} (\`${failedStep.action}\`) on \`${failedStep.selector}\``,
    );
    if (failedStep.errorMessage) {
      summaryLines.push("", "```", truncate(failedStep.errorMessage, 500), "```");
    }
  }
  summaryLines.push("", `[View full run on TestImprint →](${detailsUrl})`);

  return {
    repoSlug: ci.repoSlug,
    commitSha: ci.commitSha,
    body: {
      name: `TestImprint: ${flow.name}`,
      head_sha: ci.commitSha,
      status: pending ? "in_progress" : "completed",
      ...(pending ? {} : { conclusion }),
      details_url: detailsUrl,
      external_id: verdict?.rootRunId ?? run.id,
      started_at: run.createdAt,
      ...(pending ? {} : { completed_at: run.finishedAt ?? new Date().toISOString() }),
      output: {
        title: passed
          ? `Passed: ${flow.name}`
          : `${pending ? "Pending" : "Failed"}: ${flow.name}`,
        summary: summaryLines.join("\n"),
      },
    },
  };
}

/* ── helpers ─────────────────────────────────────────────────────────────── */

function summarize(payload: EventPayload): { title: string; body: string; severity: "ok" | "warning" | "error" } {
  switch (payload.event) {
    case "run.completed": {
      const r = payload.data.run;
      const passed = r.status === "passed";
      return {
        title: passed
          ? `✅ Run passed: ${payload.data.flow.name}`
          : `❌ Run ${r.status}: ${payload.data.flow.name}`,
        body: `${r.environment} · ${r.browser} · ${
          r.duration != null ? (r.duration / 1000).toFixed(1) + "s" : " - "
        }\n${r.targetUrl}`,
        severity: passed ? "ok" : "error",
      };
    }
    case "run.failed": {
      const r = payload.data.run;
      const fs = payload.data.failedStep;
      return {
        title: `❌ Run failed: ${payload.data.flow.name}`,
        body: fs
          ? `Failed at step ${fs.stepIndex + 1} (${fs.action})\nSelector: ${fs.selector}\n${
              fs.errorMessage ? `Error: ${truncate(fs.errorMessage, 200)}` : ""
            }`
          : `${r.environment} · ${r.targetUrl}`,
        severity: "error",
      };
    }
    case "heal.suggested": {
      const d = payload.data;
      return {
        title: `💡 Heal suggestion for ${d.flowName}`,
        body: `Step ${d.stepIndex + 1} · ${Math.round(d.confidence * 100)}% confidence\nFrom: ${d.originalSelector}\nTo: ${d.suggestedSelector}`,
        severity: "warning",
      };
    }
    case "heal.approved": {
      const d = payload.data;
      return {
        title: `✓ Heal approved for ${d.flowName}`,
        body: `Step ${d.stepIndex + 1}: ${d.originalSelector} → ${d.suggestedSelector}`,
        severity: "ok",
      };
    }
    case "schedule.fired": {
      const d = payload.data;
      return {
        title: `⏱ Schedule fired: ${d.scheduleName ?? d.suiteName}`,
        body: `Suite "${d.suiteName}" launched ${d.runIds.length} run${d.runIds.length === 1 ? "" : "s"}\n${d.environment} · ${d.targetUrl}`,
        severity: "ok",
      };
    }
  }
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + "…";
}

/* ── Slack ───────────────────────────────────────────────────────────────── */

function formatSlack(payload: EventPayload): Record<string, unknown> {
  const { title, body } = summarize(payload);
  return {
    text: title,
    blocks: [
      { type: "header", text: { type: "plain_text", text: title } },
      { type: "section", text: { type: "mrkdwn", text: "```\n" + body + "\n```" } },
      {
        type: "context",
        elements: [
          { type: "mrkdwn", text: `*Event:* \`${payload.event}\`` },
        ],
      },
    ],
  };
}

/* ── Discord ─────────────────────────────────────────────────────────────── */

function formatDiscord(payload: EventPayload): Record<string, unknown> {
  const { title, body, severity } = summarize(payload);
  const color =
    severity === "ok" ? 0x10b981 : severity === "warning" ? 0xf59e0b : 0xef4444;
  return {
    content: title,
    embeds: [
      {
        title,
        description: "```\n" + body + "\n```",
        color,
        footer: { text: `TestImprint · ${payload.event}` },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

/* ── Email (HTML + text) ─────────────────────────────────────────────────── */
// Returns the shape the emitter passes to Resend's `emails.send()`.
// Subject mirrors the Slack/Discord title; html is a self-contained inlined
// template that renders cleanly in Gmail / Outlook / Apple Mail; text is a
// plain-text fallback for clients that strip HTML.

export function formatEmail(payload: EventPayload, dashboardOrigin: string): {
  subject: string;
  html: string;
  text: string;
} {
  const { title, body, severity } = summarize(payload);
  const accent = severity === "ok" ? "#10b981" : severity === "warning" ? "#f59e0b" : "#ef4444";
  const cta = ctaForEvent(payload, dashboardOrigin);

  const safeBody = escapeHtml(body);
  const safeTitle = escapeHtml(title);
  const ctaHtml = cta
    ? `<p style="margin:24px 0 0;"><a href="${escapeAttr(cta.url)}" style="display:inline-block;background:#06b6d4;color:#0f172a;font-weight:700;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:14px;">${escapeHtml(cta.label)}</a></p>`
    : "";
  const evidenceHtml = "evidence" in payload.data || payload.event.startsWith("heal.")
    ? ""
    : ""; // placeholder if we want analysis embedding later

  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 6px 24px rgba(15,23,42,0.06);">
          <tr>
            <td style="background:#0f172a;padding:18px 28px;">
              <span style="display:inline-block;vertical-align:middle;width:28px;height:28px;line-height:28px;text-align:center;background:linear-gradient(135deg,#06b6d4,#3b82f6);color:#fff;font-weight:900;border-radius:7px;">TI</span>
              <span style="display:inline-block;vertical-align:middle;color:#ffffff;font-size:15px;font-weight:700;letter-spacing:0.2px;margin-left:10px;">TestImprint</span>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <p style="margin:0 0 6px;font-size:11px;color:${accent};font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">${escapeHtml(payload.event)}</p>
              <h1 style="margin:0 0 16px;font-size:20px;color:#0f172a;line-height:1.3;">${safeTitle}</h1>
              <pre style="margin:0;padding:16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-family:'SF Mono','Monaco','Cascadia Code',monospace;font-size:12px;color:#334155;white-space:pre-wrap;word-break:break-word;line-height:1.5;">${safeBody}</pre>
              ${evidenceHtml}
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;border-top:1px solid #e2e8f0;background:#f8fafc;">
              <p style="margin:0;font-size:11px;color:#64748b;line-height:1.5;">
                You received this because an integration in your TestImprint workspace is subscribed to <code style="font-family:'SF Mono','Monaco',monospace;font-size:11px;background:#e2e8f0;padding:1px 5px;border-radius:3px;">${escapeHtml(payload.event)}</code>.
                Manage notifications in <a href="${escapeAttr(dashboardOrigin)}/dashboard/settings" style="color:#0891b2;text-decoration:none;">Settings → Integrations</a>.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    title,
    "",
    body,
    "",
    cta ? `${cta.label}: ${cta.url}` : "",
    "",
    " - ",
    `Event: ${payload.event}`,
    `Manage notifications: ${dashboardOrigin}/dashboard/settings`,
  ]
    .filter(Boolean)
    .join("\n");

  return { subject: title, html, text };
}

function ctaForEvent(payload: EventPayload, origin: string): { label: string; url: string } | null {
  switch (payload.event) {
    case "run.completed":
    case "run.failed":
      return { label: "View run", url: `${origin}/dashboard/runs/${payload.data.run.id}` };
    case "heal.suggested":
    case "heal.approved":
      return { label: "Open Healing queue", url: `${origin}/dashboard/healing` };
    case "schedule.fired":
      return { label: "Open Schedules", url: `${origin}/dashboard/schedules` };
    default:
      return null;
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(s: string): string {
  // Same as escapeHtml - separate name for clarity at call sites
  return escapeHtml(s);
}

/* ── PagerDuty Events v2 ─────────────────────────────────────────────────── */
// For PagerDuty integrations, the user pastes their integration key in the
// `url` field. The emitter recognises type === "pagerduty" and routes the POST
// to https://events.pagerduty.com/v2/enqueue, injecting the key as routing_key.

export const PAGERDUTY_ENDPOINT = "https://events.pagerduty.com/v2/enqueue";

function formatPagerDuty(payload: EventPayload): Record<string, unknown> {
  const { title, body, severity } = summarize(payload);
  const sevMap: Record<string, string> = { ok: "info", warning: "warning", error: "error" };

  // routing_key is injected by the emitter using integration.url
  return {
    event_action: severity === "error" ? "trigger" : "resolve",
    payload: {
      summary: title,
      severity: sevMap[severity] ?? "info",
      source: "testimprint",
      custom_details: {
        body,
        event: payload.event,
        ...payload.data,
      },
    },
  };
}
