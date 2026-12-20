import type { EventPayload } from "./emitter";

const hidden = "[REDACTED]";

// Notification titles are user-provided. Hide the whole label on a credential
// marker so that quoted values and spaces cannot leave a partial secret behind.
export function notificationLabel(value: string): string {
  return /(?:password|passwd|api[_-]?key|authorization|cookie|secret|token|credential|session(?:[_-]?(?:id|key))?)["']?\s*[:=]|\b(?:bearer|basic)\s+\S+|\bqv[ki]_|https?:\/\//i.test(value)
    ? hidden : value;
}

export function targetOrigin(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch { /* Invalid and templated targets stay in the dashboard. */ }
  return hidden;
}

// Cluster titles can be copied verbatim from the first failed step.
export function failureSummary(category: string) {
  const known = ["selector_decay", "real_regression", "flake", "environment", "data", "execution"];
  return known.includes(category)
    ? { category, title: "Test failure · " + category.replaceAll("_", " ") }
    : { category: "unknown", title: "Test failure" };
}

function summary(report: Record<string, unknown> | undefined, names: string[]) {
  if (!report) return undefined;
  return Object.fromEntries(names.flatMap(name => {
    const value = report[name];
    return typeof value === "boolean" || Number.isFinite(value) || value === null ? [[name, value]] : [];
  }));
}

// Project only notification fields. Selectors, raw errors and nested browser
// evidence can contain arbitrary user input even when no secret name is present.
export function notificationEvent(payload: EventPayload): EventPayload {
  switch (payload.event) {
    case "heal.approved":
    case "heal.suggested": {
      const { healId, runId, flowId, flowName, stepIndex, confidence, status } = payload.data;
      return { event: payload.event, data: {
        healId, runId, flowId, flowName: notificationLabel(flowName), stepIndex, confidence, status,
        originalSelector: hidden, suggestedSelector: hidden,
      } };
    }
    case "schedule.fired": {
      const { scheduleId, scheduleName, suiteId, suiteName, targetUrl, environment, browser, runIds } = payload.data;
      return { event: payload.event, data: {
        scheduleId, scheduleName: scheduleName && notificationLabel(scheduleName), suiteId, suiteName: notificationLabel(suiteName),
        targetUrl: targetOrigin(targetUrl), environment: notificationLabel(environment), browser, runIds,
      } };
    }
    case "run.completed":
    case "run.failed": {
      const { run, flow, suite, failedStep, ci } = payload.data;
      const { id, status, browser, duration, createdAt, finishedAt, visualReviewStatus, quarantined, qualityVerdict, failureCluster } = run;
      return { event: payload.event, data: {
        run: {
          id, status, browser, duration, createdAt, finishedAt, visualReviewStatus, quarantined, qualityVerdict,
          targetUrl: targetOrigin(run.targetUrl), environment: notificationLabel(run.environment),
          branch: run.branch && notificationLabel(run.branch),
          failureCluster: failureCluster && {
            id: failureCluster.id, ...failureSummary(failureCluster.category),
          },
          metrics: summary(run.metrics, ["required", "budgetPassed", "ttfb", "domContentLoaded", "loadTime", "fcp", "lcp", "cls", "totalBytes", "resourceCount"]),
          accessibility: summary(run.accessibility, ["required", "violationCount", "passes", "incomplete"]),
        },
        flow: { id: flow.id, name: notificationLabel(flow.name), source: flow.source },
        suite: suite && { id: suite.id, name: notificationLabel(suite.name) },
        ci: ci && { commitSha: ci.commitSha, repoSlug: ci.repoSlug },
        failedStep: failedStep && {
          stepIndex: failedStep.stepIndex, action: failedStep.action,
          selector: hidden, errorMessage: failedStep.errorMessage && hidden,
        },
      } };
    }
    default: throw new Error("Unknown notification event");
  }
}
